/*
 * The Operations hub, Product usage and Packaging, saved in Redis.
 *
 * For each page, on the rich fixtures in `./fixtures/ops-pages.ts`:
 * - a hit renders exactly what the miss rendered, which is exactly what the
 *   page renders with no Redis at all, and runs no query;
 * - every saved payload is what a JSON trip gives back;
 * - the key carries the account, the store set and the range;
 * - the writes that move what the payload read load it again, and the
 *   writes that do not, do not.
 *
 * None of the three pages has anything the owner edits on it, so there is no
 * owner-edit read to keep live.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const redisStore = new Map<string, string>()
const ttls = new Map<string, number>()
let redisOn = true
const fakeRedis = {
  async get(k: string) {
    return redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : null
  },
  async mget(...keys: string[]) {
    return keys.map((k) => (redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : null))
  },
  async incr(k: string) {
    const n = Number(redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : 0) + 1
    redisStore.set(k, JSON.stringify(n))
    return n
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
        ops.push(() => {
          const n = Number(redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : 0) + 1
          redisStore.set(k, JSON.stringify(n))
        })
        return p
      },
      expire() {
        return p
      },
      sadd() {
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
vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoice: { count: vi.fn(), aggregate: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    canonicalIngredient: { findFirst: vi.fn(), findMany: vi.fn() },
    recipe: { count: vi.fn(), findFirst: vi.fn() },
    stockCount: { groupBy: vi.fn() },
    stockCountLine: { count: vi.fn() },
    otterOrder: { groupBy: vi.fn(), findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn(), getAccountStoreRows: vi.fn() }))
vi.mock("@/lib/recipe-cost", () => ({ batchRecipeCosts: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { getAccountStoreRows, getScopedStores } from "@/lib/account-stores"
import { batchRecipeCosts } from "@/lib/recipe-cost"
import {
  bumpClosedGeneration,
  bumpDays,
  bumpInventoryGeneration,
  CLOSED_RANGE_TTL,
} from "@/lib/cache/closed-range"
import { SAVED_OPEN_TTL } from "@/lib/counter/adapters/saved-range-read"
import { getOperationsSections, OPERATIONS_HUB_SHAPE } from "@/lib/counter/adapters/operations"
import { getProductUsageSections, USAGE_SHAPE } from "@/lib/counter/adapters/product-usage"
import { getPackagingSections, PACKAGING_SHAPE } from "@/lib/counter/adapters/packaging"
import { installOperations, installPackaging, installUsage } from "./fixtures/ops-pages"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asMock = (f: unknown) => f as ReturnType<typeof vi.fn<(...a: any[]) => any>>

/** Every query the three pages can run, counted. */
const QUERY_FNS = () => [
  prisma.invoice.count,
  prisma.invoice.aggregate,
  prisma.invoice.findFirst,
  prisma.invoice.findMany,
  prisma.canonicalIngredient.findFirst,
  prisma.canonicalIngredient.findMany,
  prisma.recipe.count,
  prisma.recipe.findFirst,
  prisma.stockCount.groupBy,
  prisma.stockCountLine.count,
  prisma.otterOrder.groupBy,
  prisma.otterOrder.findMany,
  prisma.invoiceLineItem.findMany,
  prisma.$queryRaw,
  batchRecipeCosts,
]
const queries = () => QUERY_FNS().reduce((n, f) => n + asMock(f).mock.calls.length, 0)
const resetCalls = () => QUERY_FNS().forEach((f) => asMock(f).mockClear())

const json = <T,>(v: T): T => JSON.parse(JSON.stringify(v))

// A past week (Aug 2026) and a range that includes today.
const PAST = { start: new Date(2026, 7, 18), end: new Date(2026, 7, 24) }
const OPEN = (() => {
  const now = new Date()
  const start = new Date(now)
  start.setDate(start.getDate() - 6)
  return { start, end: now }
})()

const savedKeys = (prefix: string) => [...redisStore.keys()].filter((k) => k.includes(prefix))

beforeEach(() => {
  vi.clearAllMocks()
  redisStore.clear()
  ttls.clear()
  redisOn = true
  asMock(getScopedStores).mockImplementation(async (_acct: string, storeId: string | null) =>
    storeId
      ? [{ id: storeId, name: "Hollywood" }]
      : [
          { id: "holly", name: "Hollywood" },
          { id: "glen", name: "Glendale" },
        ],
  )
})

/** Every section rendered, so a hit that equals a miss is not two failures. */
const allReady = (sections: object) =>
  expect(Object.values(sections as Record<string, { status: string }>).map((s) => s.status).every((st) => st === "ready")).toBe(true)

/* ── Operations hub ────────────────────────────────────────────────────── */

describe("Operations hub, saved", () => {
  beforeEach(() => installOperations(prisma))
  const load = (over: Partial<{ storeId: string | null; accountId: string; range: typeof PAST }> = {}) =>
    getOperationsSections({
      storeId: null,
      accountId: "acct_1",
      range: PAST,
      today: new Date(2026, 7, 24),
      ...over,
    })

  it("a hit renders exactly the miss, which renders exactly the page with no Redis, and runs no query", async () => {
    redisOn = false
    const bare = json(await load())
    allReady(bare)
    redisOn = true
    const miss = json(await load())
    expect(miss).toEqual(bare)
    expect(savedKeys(`counter:opshub:v${OPERATIONS_HUB_SHAPE}:`)).toHaveLength(1)
    resetCalls()
    const hit = json(await load())
    expect(queries()).toBe(0)
    expect(hit).toEqual(bare)
  })

  it("reads the vendor spellings with one DISTINCT, scoped like the other invoice reads", async () => {
    redisOn = false
    await load({ storeId: "holly" })
    const call = asMock(prisma.$queryRaw).mock.calls.find((c) => (c[0] as string[]).join("?").includes("DISTINCT"))!
    expect((call[0] as string[]).join("?")).toContain('FROM "Invoice" i')
    expect(call.slice(1)).toContain("acct_1")
    expect(JSON.stringify(call.slice(1))).toContain("holly")
    expect(prisma.invoice.findMany).not.toHaveBeenCalled()
  })

  it("the payload is what a JSON trip gives back", async () => {
    await load()
    for (const k of savedKeys("counter:opshub:")) {
      const v = redisStore.get(k)!
      expect(JSON.stringify(json(JSON.parse(v)))).toBe(v)
    }
  })

  it("another account, another store or another range is another key", async () => {
    await load()
    await load({ accountId: "acct_2" })
    await load({ storeId: "holly" })
    await load({ range: { start: new Date(2026, 7, 11), end: new Date(2026, 7, 17) } })
    const keys = savedKeys("counter:opshub:")
    expect(keys).toHaveLength(4)
    expect(keys.filter((k) => k.includes("acct_2"))).toHaveLength(1)
    expect(keys.filter((k) => k.includes("stores=[glen,holly]"))).toHaveLength(3)
    expect(keys.filter((k) => k.includes("stores=[holly]"))).toHaveLength(1)
    expect(keys.filter((k) => k.includes("2026-08-11"))).toHaveLength(1)
  })

  it("an invoice, recipe or catalogue write (the generation) loads again", async () => {
    await load()
    resetCalls()
    await bumpClosedGeneration()
    await load()
    expect(queries()).toBeGreaterThan(0)
  })

  it("a stock count write (the inventory counter) loads again", async () => {
    await load()
    resetCalls()
    await bumpInventoryGeneration()
    await load()
    expect(prisma.stockCount.groupBy).toHaveBeenCalledTimes(1)
  })

  it("a past range is kept six hours, one that includes today ten minutes", async () => {
    await load()
    await load({ range: OPEN })
    const [past, open] = [savedKeys("2026-08-18"), savedKeys("counter:opshub:").filter((k) => !k.includes("2026-08-18"))]
    expect(ttls.get(past[0])).toBe(CLOSED_RANGE_TTL)
    expect(ttls.get(open[0])).toBe(SAVED_OPEN_TTL)
  })
})

/* ── Product usage ─────────────────────────────────────────────────────── */

describe("Product usage, saved", () => {
  beforeEach(() => installUsage(prisma, batchRecipeCosts))
  const load = (over: Partial<{ storeId: string | null; accountId: string; range: typeof PAST }> = {}) =>
    getProductUsageSections({ storeId: null, accountId: "acct_1", range: PAST, ...over })

  it("a hit renders exactly the miss, which renders exactly the page with no Redis, and runs no query", async () => {
    redisOn = false
    const bare = json(await load())
    allReady(bare)
    redisOn = true
    const miss = json(await load())
    expect(miss).toEqual(bare)
    expect(savedKeys(`counter:usage:v${USAGE_SHAPE}:figures:`)).toHaveLength(1)
    expect(savedKeys(`counter:usage:v${USAGE_SHAPE}:logged:`)).toHaveLength(1)
    resetCalls()
    const hit = json(await load())
    expect(queries()).toBe(0)
    expect(hit).toEqual(bare)
  })

  it("names a purchased-only row from a lookup that does not wait on the recipe walk", async () => {
    redisOn = false
    let releaseWalk!: () => void
    asMock(batchRecipeCosts).mockImplementation(
      () => new Promise((resolve) => (releaseWalk = () => resolve(new Map()))),
    )
    const sections = load()
    // Let the purchase read settle; the walk is still pending.
    for (let i = 0; i < 10 && asMock(prisma.canonicalIngredient.findMany).mock.calls.length === 0; i++) {
      await new Promise((r) => setTimeout(r, 0))
    }
    expect(prisma.canonicalIngredient.findMany).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.canonicalIngredient.findMany).mock.calls[0][0].where.accountId).toBe("acct_1")
    releaseWalk()
    const v = await (await sections).variance
    const titles = v.status === "ready" ? v.data.rows.map((r) => r.cells.ingredient) : []
    expect(titles.find((t) => /^cup 16oz paper$/i.test(String(t)))).toBeDefined()
    expect(titles.find((t) => /^unknown$/i.test(String(t)))).toBeDefined()
  })

  it("every payload is what a JSON trip gives back", async () => {
    await load()
    for (const k of savedKeys("counter:usage:")) {
      const v = redisStore.get(k)!
      expect(JSON.stringify(json(JSON.parse(v)))).toBe(v)
    }
  })

  it("another account, another store or another range is another key", async () => {
    await load()
    await load({ accountId: "acct_2" })
    await load({ storeId: "holly" })
    await load({ range: { start: new Date(2026, 7, 11), end: new Date(2026, 7, 17) } })
    const figures = savedKeys(`counter:usage:v${USAGE_SHAPE}:figures:`)
    expect(figures).toHaveLength(4)
    expect(figures.filter((k) => k.includes("acct_2"))).toHaveLength(1)
    expect(figures.filter((k) => k.includes("stores=[glen,holly]"))).toHaveLength(3)
    expect(figures.filter((k) => k.includes("2026-08-11"))).toHaveLength(1)
    expect(savedKeys(`counter:usage:v${USAGE_SHAPE}:logged:`)).toHaveLength(4)
  })

  it("a write to a figure model reloads both halves", async () => {
    await load()
    resetCalls()
    await bumpClosedGeneration()
    await load()
    expect(batchRecipeCosts).toHaveBeenCalledTimes(1)
    const raw = asMock(prisma.$queryRaw).mock.calls.map((c) => (c[0] as string[]).join("?"))
    expect(raw.some((t) => t.includes('"InventoryAdjustment"'))).toBe(true)
  })

  it("a COGS sweep of a day in the range reloads the figures; a day outside does not", async () => {
    await load()
    resetCalls()
    await bumpDays(["2026-08-30"])
    await load()
    expect(batchRecipeCosts).not.toHaveBeenCalled()
    await bumpDays(["2026-08-20"])
    await load()
    expect(batchRecipeCosts).toHaveBeenCalledTimes(1)
  })

  it("a waste entry (the inventory counter) reloads the logged half only", async () => {
    await load()
    resetCalls()
    await bumpInventoryGeneration()
    await load()
    expect(batchRecipeCosts).not.toHaveBeenCalled()
    const raw = asMock(prisma.$queryRaw).mock.calls.map((c) => (c[0] as string[]).join("?"))
    expect(raw).toHaveLength(1)
    expect(raw[0]).toContain('"InventoryAdjustment"')
  })
})

/* ── Packaging ─────────────────────────────────────────────────────────── */

describe("Packaging, saved", () => {
  beforeEach(() => installPackaging(prisma, getAccountStoreRows))
  const load = (over: Partial<{ storeId: string | null; accountId: string; range: typeof PAST }> = {}) =>
    getPackagingSections({ storeId: null, accountId: "acct_1", range: PAST, ...over })

  it("a hit renders exactly the miss, which renders exactly the page with no Redis, and runs no query", async () => {
    redisOn = false
    const bare = json(await load())
    allReady(bare)
    redisOn = true
    const miss = json(await load())
    expect(miss).toEqual(bare)
    expect(savedKeys(`counter:packaging:v${PACKAGING_SHAPE}:`)).toHaveLength(1)
    resetCalls()
    const hit = json(await load())
    expect(queries()).toBe(0)
    expect(hit).toEqual(bare)
  })

  it("does not read the example orders the page never prints", async () => {
    redisOn = false
    await load()
    expect(prisma.otterOrder.findMany).not.toHaveBeenCalled()
    expect(prisma.otterOrder.groupBy).toHaveBeenCalledTimes(1)
  })

  it("the payload is what a JSON trip gives back", async () => {
    await load()
    for (const k of savedKeys("counter:packaging:")) {
      const v = redisStore.get(k)!
      expect(JSON.stringify(json(JSON.parse(v)))).toBe(v)
    }
  })

  it("another account, another store or another range is another key", async () => {
    await load()
    await load({ accountId: "acct_2" })
    await load({ storeId: "s1" })
    await load({ range: { start: new Date(2026, 7, 11), end: new Date(2026, 7, 17) } })
    const keys = savedKeys("counter:packaging:")
    expect(keys).toHaveLength(4)
    expect(keys.filter((k) => k.includes("acct_2"))).toHaveLength(1)
    expect(keys.filter((k) => k.includes("stores=[s1,s2]"))).toHaveLength(3)
    expect(keys.filter((k) => k.includes("stores=[s1]|"))).toHaveLength(1)
    expect(keys.filter((k) => k.includes("2026-08-11"))).toHaveLength(1)
  })

  it("an invoice write (the generation) loads again", async () => {
    await load()
    resetCalls()
    await bumpClosedGeneration()
    await load()
    expect(prisma.invoiceLineItem.findMany).toHaveBeenCalledTimes(1)
  })

  it("an hourly sync or COGS sweep of a day in the range loads again; a day outside does not", async () => {
    await load()
    resetCalls()
    await bumpDays(["2026-08-25"])
    await load()
    expect(queries()).toBe(0)
    await bumpDays(["2026-08-24"])
    await load()
    expect(prisma.otterOrder.groupBy).toHaveBeenCalledTimes(1)
  })

  it("a stock count write (the inventory counter) does not reload it", async () => {
    await load()
    resetCalls()
    await bumpInventoryGeneration()
    await load()
    expect(queries()).toBe(0)
  })

  it("no model (no store of this account picked) is saved as empty and reads as empty", async () => {
    const s = await load({ storeId: "not-ours" })
    expect(s.headline.status).toBe("empty")
    resetCalls()
    const again = await load({ storeId: "not-ours" })
    expect(again.headline.status).toBe("empty")
    expect(queries()).toBe(0)
  })
})
