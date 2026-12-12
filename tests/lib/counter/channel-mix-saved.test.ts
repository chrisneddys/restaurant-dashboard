// The channel-mix summary read, saved under the range's version
// (`savedRangeRead`): a hit equals the miss after a real JSON round trip and
// runs no query; the key carries account, store set and range; a generation
// bump (any unscoped write to OtterDailySummary) reloads; a range that
// includes today is saved too, on the 10-minute backstop.

import { describe, it, expect, vi, beforeEach } from "vitest"

const redisStore = new Map<string, string>()
const ttls = new Map<string, number>()
const read = (k: string) => (redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : null)
const incr = (k: string) => {
  const n = Number(read(k) ?? 0) + 1
  redisStore.set(k, JSON.stringify(n))
  return n
}
const fakeRedis = {
  async get(k: string) {
    return read(k)
  },
  async mget(...keys: string[]) {
    return keys.map(read)
  },
  async incr(k: string) {
    return incr(k)
  },
  pipeline() {
    const ops: Array<() => void> = []
    const p = {
      set(k: string, v: unknown, opts?: { ex?: number }) {
        ops.push(() => {
          redisStore.set(k, JSON.stringify(v))
          if (opts?.ex) ttls.set(k, opts.ex)
        })
        return p
      },
      incr(k: string) {
        ops.push(() => incr(k))
        return p
      },
      sadd() {
        return p
      },
      expire() {
        return p
      },
      async exec() {
        ops.forEach((f) => f())
        return []
      },
    }
    return p
  },
}
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => fakeRedis }))
vi.mock("@/lib/monitoring/cache-stats", () => ({
  bumpHit: () => {},
  bumpMiss: () => {},
  bumpWrite: () => {},
  bumpBust: () => {},
  bumpFailure: () => {},
  prefixOf: (k: string) => k.split(":")[0],
}))
vi.mock("@/lib/monitoring/errors", () => ({ recordError: async () => {} }))

const STORES: Record<string, Array<Record<string, unknown>>> = {
  acct_A: [
    { id: "s1", name: "Hollywood", isActive: true, uberCommissionRate: 0.21, doordashCommissionRate: 0.25 },
    { id: "s2", name: "Van Nuys", isActive: true, uberCommissionRate: 0.2, doordashCommissionRate: 0.22 },
  ],
  acct_B: [{ id: "s9", name: "Other", isActive: true, uberCommissionRate: 0.3, doordashCommissionRate: 0.3 }],
}

// Summary rows as Postgres hands them back: strings, doubles, integers.
const ROWS = [
  { storeId: "s1", day: "2026-08-20", platform: "css-pos", fpGrossSales: 1234.5678, fpOrderCount: 41, tpGrossSales: 0, tpOrderCount: 0, fpDiscounts: -12.34, tpDiscounts: 0, fpServiceCharges: 3.1, tpServiceCharges: 0, fpTaxCollected: 99.99, tpTaxCollected: 0, tpRefundsAdjustments: 0 },
  { storeId: "s1", day: "2026-08-20", platform: "doordash", fpGrossSales: 0, fpOrderCount: 0, tpGrossSales: 987.6543210123, tpOrderCount: 30, fpDiscounts: 0, tpDiscounts: -45.1, fpServiceCharges: 0, tpServiceCharges: 1.5, fpTaxCollected: 0, tpTaxCollected: 80.2, tpRefundsAdjustments: -7.77 },
  { storeId: "s2", day: "2026-08-21", platform: "ubereats", fpGrossSales: 0, fpOrderCount: 0, tpGrossSales: 0.1 + 0.2, tpOrderCount: 1, fpDiscounts: 0, tpDiscounts: 0, fpServiceCharges: 0, tpServiceCharges: 0, fpTaxCollected: 0, tpTaxCollected: 0, tpRefundsAdjustments: 0 },
  { storeId: "s2", day: "2026-08-21", platform: "chownow", fpGrossSales: 5, fpOrderCount: 1, tpGrossSales: 0, tpOrderCount: 0, fpDiscounts: 0, tpDiscounts: 0, fpServiceCharges: 0, tpServiceCharges: 0, fpTaxCollected: 0, tpTaxCollected: 0, tpRefundsAdjustments: 0 },
]

const queryRaw = vi.fn(async () => ROWS.map((r) => ({ ...r })))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: (...a: unknown[]) => (queryRaw as (...a: unknown[]) => unknown)(...a),
    store: {
      findMany: vi.fn(async ({ where }: { where: { accountId: string } }) => STORES[where.accountId] ?? []),
    },
  },
}))
vi.mock("@/lib/counter/commission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/counter/commission")>()),
  loadOrderFeeGroups: vi.fn(async () => [
    { storeId: "s1", day: "2026-08-20", platform: "doordash", mode: "delivery", recorded: true, orders: 30, fee: 210.5, ticket: 900 },
  ]),
}))

import { bumpClosedGeneration } from "@/lib/cache/closed-range"
import { loadChannelMix, loadChannelMixByStore } from "@/lib/counter/channel-mix"
import { SAVED_OPEN_TTL } from "@/lib/counter/adapters/saved-range-read"

const PAST = { start: new Date(2026, 7, 18), end: new Date(2026, 7, 24) }
const keys = () => [...redisStore.keys()].filter((k) => k.includes(":chanrows:"))

beforeEach(() => {
  redisStore.clear()
  ttls.clear()
  queryRaw.mockClear()
})

describe("channel-mix summary read, saved", () => {
  it("a hit equals the miss after a JSON round trip and runs no query", async () => {
    const miss = await loadChannelMix({ range: PAST, storeId: null, accountId: "acct_A" })
    const missByStore = await loadChannelMixByStore({ range: PAST, storeId: null, accountId: "acct_A" })
    expect(queryRaw).toHaveBeenCalledTimes(1) // the second loader already hit
    queryRaw.mockClear()
    const hit = await loadChannelMix({ range: PAST, storeId: null, accountId: "acct_A" })
    const hitByStore = await loadChannelMixByStore({ range: PAST, storeId: null, accountId: "acct_A" })
    expect(queryRaw).not.toHaveBeenCalled()
    expect(JSON.stringify(hit)).toBe(JSON.stringify(miss))
    expect(hit).toEqual(miss)
    expect([...hitByStore]).toEqual([...missByStore])
    expect(miss.length).toBeGreaterThan(0)
    // The stored rows are the query's rows exactly.
    expect(read(keys()[0])).toEqual(ROWS)
  })

  it("the key carries account, store set and range", async () => {
    await loadChannelMix({ range: PAST, storeId: null, accountId: "acct_A" })
    await loadChannelMix({ range: PAST, storeId: "s1", accountId: "acct_A" })
    await loadChannelMix({ range: PAST, storeId: null, accountId: "acct_B" })
    await loadChannelMix({ range: { start: PAST.start, end: new Date(2026, 7, 23) }, storeId: null, accountId: "acct_A" })
    expect(queryRaw).toHaveBeenCalledTimes(4)
    const ks = keys()
    expect(ks).toHaveLength(4)
    expect(ks.some((k) => k.includes("acct_A") && k.includes('ids=[s1,s2]'))).toBe(true)
    expect(ks.some((k) => k.includes("acct_A") && k.includes('ids=[s1]'))).toBe(true)
    expect(ks.some((k) => k.includes("acct_B") && k.includes('ids=[s9]'))).toBe(true)
    expect(ks.some((k) => k.includes("2026-08-23T23:59:59"))).toBe(true)
  })

  it("a generation bump (an unscoped write to OtterDailySummary) reloads", async () => {
    await loadChannelMix({ range: PAST, storeId: null, accountId: "acct_A" })
    await bumpClosedGeneration()
    await loadChannelMix({ range: PAST, storeId: null, accountId: "acct_A" })
    expect(queryRaw).toHaveBeenCalledTimes(2)
  })

  it("a range that includes today is saved on the 10-minute backstop", async () => {
    const now = new Date()
    const open = { start: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 2), end: new Date(now.getFullYear(), now.getMonth(), now.getDate()) }
    await loadChannelMix({ range: open, storeId: null, accountId: "acct_A" })
    await loadChannelMix({ range: open, storeId: null, accountId: "acct_A" })
    expect(queryRaw).toHaveBeenCalledTimes(1)
    expect(ttls.get(keys()[0])).toBe(SAVED_OPEN_TTL)
  })

  it("a store not on the account runs no query and saves nothing", async () => {
    expect(await loadChannelMix({ range: PAST, storeId: "s9", accountId: "acct_A" })).toEqual([])
    expect(queryRaw).not.toHaveBeenCalled()
    expect(keys()).toHaveLength(0)
  })
})
