// Monitoring › Ingredient audit, ML and Forecasts: what is saved, what is read
// once, and what stays live.
//
// - The audit's catalogue facts (canonicals, unmatched lines, lines by match
//   source) are saved under the global generation; a hit is the miss after a
//   real JSON round trip and runs none of those reads; a bump reloads; the key
//   carries the account. The match-decision reads are never saved.
// - ML and the Forecasts tab read their stores through the request's one
//   `Store` read, and ML reads the newest successful run off the runs list
//   when it is there.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    store: { findMany: vi.fn() },
    ingredientMatchDecision: { findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    mlTrainingRun: { findMany: vi.fn(), findFirst: vi.fn() },
    jobRun: { findFirst: vi.fn(async () => null) },
  },
}))

/** Upstash's client JSON-encodes on SET and decodes on GET; so does this. */
const store = new Map<string, string>()
let redisOn = false
const fakeRedis = {
  async get(k: string) {
    return store.has(k) ? JSON.parse(store.get(k)!) : null
  },
  async incr(k: string) {
    const n = Number(store.has(k) ? JSON.parse(store.get(k)!) : 0) + 1
    store.set(k, JSON.stringify(n))
    return n
  },
  pipeline() {
    const ops: Array<() => void> = []
    const p = {
      set(k: string, v: unknown) {
        ops.push(() => store.set(k, JSON.stringify(v)))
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
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => (redisOn ? fakeRedis : null) }))
vi.mock("@/lib/monitoring/cache-stats", () => ({
  bumpHit: () => {},
  bumpMiss: () => {},
  bumpWrite: () => {},
  bumpBust: () => {},
  bumpFailure: () => {},
  prefixOf: (k: string) => k.split(":")[0],
}))
vi.mock("@/lib/monitoring/errors", () => ({ recordError: async () => {} }))

import { prisma } from "@/lib/prisma"
import { getAuditSections } from "@/lib/counter/adapters/monitoring-ingredients"
import { getMlSections } from "@/lib/counter/adapters/monitoring-ml"
import { getMonitoringPlainSections } from "@/lib/counter/adapters/monitoring-plain"
import { bumpClosedGeneration } from "@/lib/cache/closed-range"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const NOW = new Date("2026-12-10T20:00:00Z")
const d = (s: string) => new Date(s)

function sqlOf(args: unknown[]): string {
  const [strings] = args
  return Array.isArray(strings) ? strings.join("?") : String(strings)
}
const rawCallsMentioning = (needle: string) =>
  asMock(prisma.$queryRaw).mock.calls.filter((c: unknown[]) => sqlOf(c).includes(needle))

let decisionCounts = [
  { status: "SHADOW", n: BigInt(21), undone: BigInt(1) },
  { status: "APPLIED", n: BigInt(4), undone: BigInt(2) },
]
let catalogueSpend = 41038.25

beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
  redisOn = false
  decisionCounts = [
    { status: "SHADOW", n: BigInt(21), undone: BigInt(1) },
    { status: "APPLIED", n: BigInt(4), undone: BigInt(2) },
  ]
  catalogueSpend = 41038.25
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)

  asMock(prisma.store.findMany).mockResolvedValue([
    { id: "s1", name: "Alpha", isActive: true, accountId: "acct_a" },
    { id: "s2", name: "Beta", isActive: false, accountId: "acct_a" },
  ])
  asMock(prisma.ingredientMatchDecision.findMany).mockResolvedValue([
    { createdAt: d("2026-12-01T00:00:00Z"), layer: "auto-vector", status: "SHADOW", confidence: 0.91, vendorName: "Sysco", productName: "ROLL POTATO", linkedLineItemCount: 4, undoneAt: null, canonicalIngredient: { name: "Potato roll" } },
  ])
  asMock(prisma.invoiceLineItem.findMany).mockResolvedValue([
    { sku: "123", productName: "CAN LINER", extendedPrice: 40.1, invoice: { vendorName: "Sysco" } },
    { sku: null, productName: "Fuel Surcharge", extendedPrice: 12.3, invoice: { vendorName: null } },
    { sku: "123", productName: "CAN LINER 2", extendedPrice: 0.1 + 0.2, invoice: { vendorName: "Sysco" } },
  ])
  asMock(prisma.mlTrainingRun.findMany).mockResolvedValue([])
  asMock(prisma.mlTrainingRun.findFirst).mockResolvedValue(null)
  asMock(prisma.$queryRaw).mockImplementation(async (strings: TemplateStringsArray) => {
    const sql = strings.join("?")
    if (sql.includes('"IngredientMatchDecision"')) return decisionCounts
    if (sql.includes('FROM "CanonicalIngredient"'))
      return [
        { name: "Potato roll", skus: BigInt(3), recipes: BigInt(2), spellings: BigInt(21), lines: BigInt(300), spend: catalogueSpend },
        { name: "Fuel surcharge", skus: BigInt(1), recipes: BigInt(0), spellings: BigInt(7), lines: BigInt(154), spend: 1389.4 },
        { name: "Onion", skus: BigInt(1), recipes: BigInt(0), spellings: BigInt(2), lines: BigInt(10), spend: null },
      ]
    if (sql.includes("matchSource"))
      return [
        { source: "exact", lines: BigInt(2000), spend: 100000.5 },
        { source: "(unmatched)", lines: BigInt(24), spend: 825 },
      ]
    return []
  })
})
afterEach(() => {
  vi.useRealTimers()
})

const catalogueReads = () =>
  rawCallsMentioning('FROM "CanonicalIngredient"').length +
  rawCallsMentioning("matchSource").length +
  asMock(prisma.invoiceLineItem.findMany).mock.calls.length

describe("ingredient audit · saved catalogue facts", () => {
  it("a hit equals the miss after a real JSON round trip and runs no catalogue read", async () => {
    const plain = await getAuditSections({ accountId: "acct_a" })
    redisOn = true
    vi.clearAllMocks()
    const miss = await getAuditSections({ accountId: "acct_a" })
    expect(catalogueReads()).toBe(3)
    vi.clearAllMocks()
    const hit = await getAuditSections({ accountId: "acct_a" })
    expect(catalogueReads()).toBe(0)
    expect(miss).toEqual(plain)
    expect(hit).toEqual(miss)
  })

  it("keys the save on the account", async () => {
    redisOn = true
    await getAuditSections({ accountId: "acct_a" })
    const keys = [...store.keys()].filter((k) => k.includes("monitoring-ingredient-audit"))
    expect(keys).toHaveLength(1)
    expect(keys[0]).toContain(":acct_a:")
    vi.clearAllMocks()
    await getAuditSections({ accountId: "acct_b" })
    // Another account is a miss, not acct_a's payload.
    expect(catalogueReads()).toBe(3)
  })

  it("a generation bump reloads", async () => {
    redisOn = true
    const before = await getAuditSections({ accountId: "acct_a" })
    catalogueSpend = 50000
    await bumpClosedGeneration()
    vi.clearAllMocks()
    const after = await getAuditSections({ accountId: "acct_a" })
    expect(catalogueReads()).toBe(3)
    expect(after).not.toEqual(before)
  })

  it("the match-decision reads stay live on a hit", async () => {
    redisOn = true
    await getAuditSections({ accountId: "acct_a" })
    decisionCounts = [{ status: "APPLIED", n: BigInt(9), undone: BigInt(5) }]
    vi.clearAllMocks()
    const hit = await getAuditSections({ accountId: "acct_a" })
    expect(asMock(prisma.ingredientMatchDecision.findMany)).toHaveBeenCalledTimes(1)
    expect(rawCallsMentioning('"IngredientMatchDecision"')).toHaveLength(1)
    expect(hit.headline.status).toBe("ready")
    expect(JSON.stringify(hit.headline)).toMatch(/9 matches were applied automatically and 5 /)
  })

  it("adds the undone count up over the status groups", async () => {
    const s = await getAuditSections({ accountId: "acct_a" })
    // 1 + 2 undone across SHADOW and APPLIED.
    expect(JSON.stringify(s.headline)).toMatch(/4 matches were applied automatically and 3 /)
  })
})

describe("ML · reads", () => {
  it("reads the stores once, every store, filtered by the account", async () => {
    await getMlSections({ accountId: "acct_a" })
    expect(asMock(prisma.store.findMany)).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.store.findMany).mock.calls[0][0].where).toEqual({ accountId: "acct_a" })
  })

  it("starts the global reads without waiting for the stores", async () => {
    let release!: (v: unknown) => void
    asMock(prisma.store.findMany).mockReturnValue(new Promise((r) => (release = r)))
    const p = getMlSections({ accountId: "acct_a" })
    await Promise.resolve()
    expect(rawCallsMentioning('"OperatorGateDailyVerdict"')).toHaveLength(2)
    expect(rawCallsMentioning('"ExternalSignalSyncRun"')).toHaveLength(1)
    expect(rawCallsMentioning('"MlForecastEvaluation"')).toHaveLength(0)
    release([{ id: "s1" }])
    await p
  })

  it("reads the newest success off the runs list when it is there", async () => {
    asMock(prisma.mlTrainingRun.findMany).mockResolvedValue([
      { startedAt: d("2026-12-10T10:00:00Z"), target: "REVENUE", modelVersion: "v9", status: "FAILED", sampleSize: 1 },
      { startedAt: d("2026-12-09T10:00:00Z"), target: "REVENUE", modelVersion: "v8", status: "SUCCEEDED", sampleSize: 1 },
    ])
    const s = await getMlSections({ accountId: "acct_a" })
    expect(asMock(prisma.mlTrainingRun.findFirst)).not.toHaveBeenCalled()
    expect(s.headline.status).toBe("ready")
  })

  it("asks for it on its own only when the list holds no success", async () => {
    asMock(prisma.mlTrainingRun.findMany).mockResolvedValue([
      { startedAt: d("2026-12-10T10:00:00Z"), target: "REVENUE", modelVersion: "v9", status: "FAILED", sampleSize: 1 },
    ])
    asMock(prisma.mlTrainingRun.findFirst).mockResolvedValue({ startedAt: d("2026-12-01T10:00:00Z") })
    await getMlSections({ accountId: "acct_a" })
    expect(asMock(prisma.mlTrainingRun.findFirst)).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.mlTrainingRun.findFirst).mock.calls[0][0].where).toEqual({
      status: "SUCCEEDED",
      scope: { in: ["s1", "s2"] },
    })
  })

  it("saves nothing to Redis", async () => {
    redisOn = true
    await getMlSections({ accountId: "acct_a" })
    expect([...store.keys()].filter((k) => !k.startsWith("cache:closed-gen"))).toEqual([])
  })
})

describe("monitoring · forecasts tab", () => {
  it("lists every store on the account by name, from the one store read", async () => {
    const s = await getMonitoringPlainSections({ accountId: "acct_a", now: NOW })
    expect(s.forecasts.status).toBe("ready")
    expect(asMock(prisma.store.findMany)).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.store.findMany).mock.calls[0][0]).toMatchObject({
      where: { accountId: "acct_a" },
      orderBy: { name: "asc" },
    })
  })
})
