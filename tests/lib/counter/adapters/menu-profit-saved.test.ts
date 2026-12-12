/*
 * Menu profit's saved load (`loadMenuProfit` in `adapters/menu-profit.ts`).
 *
 * The money properties: a saved answer prints exactly what the unsaved one
 * did (Dates revived, a zero food cost still `-0`, every section equal), a hit
 * runs neither wrapped load, and a saved answer is never handed to a reader
 * the wrapped loads would have refused.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

const store = new Map<string, string>()
const ttls = new Map<string, number>()
let redisOn = true
const incr = (k: string) => {
  const n = Number(store.has(k) ? JSON.parse(store.get(k)!) : 0) + 1
  store.set(k, JSON.stringify(n))
  return n
}
const fakeRedis = {
  // JSON in, JSON out — what Upstash does to a value.
  async get(k: string) {
    return store.has(k) ? JSON.parse(store.get(k)!) : null
  },
  async mget(...keys: string[]) {
    return keys.map((k) => (store.has(k) ? JSON.parse(store.get(k)!) : null))
  },
  async incr(k: string) {
    return incr(k)
  },
  pipeline() {
    const ops: Array<() => void> = []
    const p = {
      set(k: string, v: unknown, opts?: { ex?: number }) {
        ops.push(() => {
          store.set(k, JSON.stringify(v))
          if (opts?.ex) ttls.set(k, opts.ex)
        })
        return p
      },
      incr(k: string) {
        ops.push(() => incr(k))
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

let session: { user: { accountId: string; role: string } } | null = null
vi.mock("@/lib/auth-scope", () => ({ getSession: vi.fn(async () => session) }))
vi.mock("@/lib/auth", () => ({
  hasOwnerAccess: (role: string | null | undefined) => role === "OWNER" || role === "DEVELOPER",
}))
vi.mock("@/lib/account-stores", () => ({
  getScopedStores: vi.fn(async (_a: string, id: string | null) =>
    id === null ? [{ id: "holly" }, { id: "glen" }] : id === "closed" ? [] : [{ id }],
  ),
}))

const ROWS = [
  {
    itemName: "Slider",
    category: "Burgers",
    recipeId: "r1",
    soldQty: 120,
    revenue: 1200.1,
    cogs: 300.07,
    unitPrice: 10.000833333333333,
    unitCost: 2.5005833333333334,
    unitMargin: 7.50025,
    totalContribution: 900.03,
    marginPct: 74.99666694442129,
    quadrant: "STAR" as const,
    elasticity: -1.3,
    elasticityConfidence: "high" as const,
  },
  {
    itemName: "Fries",
    category: "Sides",
    recipeId: "r2",
    soldQty: 300,
    revenue: 900,
    cogs: 450,
    unitPrice: 3,
    unitCost: 1.5,
    unitMargin: 1.5,
    totalContribution: 450,
    marginPct: 50,
    quadrant: "PLOWHORSE" as const,
    elasticity: null,
    elasticityConfidence: null,
  },
  {
    itemName: "Shake",
    category: "Drinks",
    recipeId: null,
    soldQty: 6,
    revenue: 0,
    cogs: 0,
    unitPrice: 0,
    unitCost: 0,
    unitMargin: 0,
    totalContribution: 0,
    marginPct: null,
    quadrant: "DOG" as const,
    elasticity: -0.4,
    elasticityConfidence: "low" as const,
  },
]

const meData = () => ({
  storeId: null,
  storeName: "All stores",
  windowStart: new Date("2026-09-01T00:00:00Z"),
  windowEnd: new Date("2026-09-30T00:00:00Z"),
  medianVelocity: 120,
  medianUnitMargin: 1.5,
  rows: ROWS.map((r) => ({ ...r })),
  counts: { STAR: 1, PLOWHORSE: 1, PUZZLE: 0, DOG: 1 },
  totalContribution: 1350.03,
  coverage: {
    costedRevenue: 2100.1,
    unmappedRevenue: 62.25,
    missingCostRevenue: 428.5,
    partialCostRevenue: 210.33,
    coveragePct: 81.05,
  },
  menu: {
    cost: 750.07,
    revenue: 2100.1,
    collected: 2050.4,
    discount: 49.7,
    marginPct: 63.418,
    foodCostPct: 36.582,
    items: 2,
  },
})

let cogsRow: number[] = []
vi.mock("@/app/actions/forecasts/menu-engineering-actions", () => ({
  getMenuEngineering: vi.fn(async () => ({ ok: true, data: meData() })),
}))
vi.mock("@/app/actions/store/pnl-actions", () => ({
  getSalesAndCogsRow: vi.fn(async () => ({ totalSales: 3456.78, cogsRow })),
}))

import { getMenuEngineering } from "@/app/actions/forecasts/menu-engineering-actions"
import { getSalesAndCogsRow } from "@/app/actions/store/pnl-actions"
import {
  loadMenuProfit,
  menuProfitScope,
  menuProfitSpan,
  MENU_PROFIT_LOAD,
  MENU_PROFIT_SHAPE,
  getMenuProfitSectionPromises,
  getMenuProfitSections,
} from "@/lib/counter/adapters/menu-profit"
import { bumpClosedGeneration, bumpDays, CLOSED_RANGE_TTL } from "@/lib/cache/closed-range"
import { SAVED_OPEN_TTL } from "@/lib/counter/adapters/saved-range-read"

const OWNER = { user: { accountId: "acct_1", role: "OWNER" } }
const range = { start: new Date(2026, 8, 1), end: new Date(2026, 8, 30) }
const input = { range, storeId: null, accountId: "acct_1", storeIds: ["glen", "holly"] }

/** Saved loads only: the version counters live in the same fake. */
const savedKeys = () => [...store.keys()].filter((k) => k.startsWith("counter:menuprofit:"))

beforeEach(() => {
  store.clear()
  ttls.clear()
  redisOn = true
  session = OWNER
  cogsRow = [-100.25, -0.1, -200.2]
  vi.mocked(getMenuEngineering).mockClear()
  vi.mocked(getSalesAndCogsRow).mockClear()
})

describe("menu profit · saved load", () => {
  it("calls the two loads with the arguments the adapter always passed", async () => {
    await loadMenuProfit({ ...input, storeId: "holly", storeIds: ["holly"] })
    expect(getMenuEngineering).toHaveBeenCalledWith({
      storeId: "holly",
      lookbackDays: 29,
      asOf: range.end,
      // The page prints no elasticity, so it does not read the fits.
      withElasticity: false,
    })
    expect(getSalesAndCogsRow).toHaveBeenCalledWith({
      startDate: new Date(Date.UTC(2026, 8, 1)),
      endDate: new Date(Date.UTC(2026, 8, 30, 23, 59, 59)),
      storeId: "holly",
    })
  })

  it("a hit equals the miss and runs no load", async () => {
    const miss = await loadMenuProfit(input)
    expect(savedKeys()).toHaveLength(1)
    const hit = await loadMenuProfit(input)
    expect(getMenuEngineering).toHaveBeenCalledTimes(1)
    expect(getSalesAndCogsRow).toHaveBeenCalledTimes(1)
    expect(hit).toEqual(miss)
    expect(hit.me.windowStart).toBeInstanceOf(Date)
    expect(hit.me.windowEnd.toISOString()).toBe("2026-09-30T00:00:00.000Z")
    // The same arithmetic as before: -(0 + -100.25 + -0.1 + -200.2).
    expect(hit.foodCost).toBe(-cogsRow.reduce((t, v) => t + v, 0))
  })

  it("a zero food cost is still -0 after the round trip, as the page always had it", async () => {
    cogsRow = [-0, -0]
    const unsaved = -cogsRow.reduce((t, v) => t + v, 0)
    const miss = await loadMenuProfit(input)
    const hit = await loadMenuProfit(input)
    expect(Object.is(miss.foodCost, unsaved)).toBe(true)
    expect(Object.is(hit.foodCost, unsaved)).toBe(true)
  })

  it("figures equal the wrapped loads' own; elasticity is not saved", async () => {
    const got = await loadMenuProfit(input)
    const want = meData()
    expect(got.me).toEqual({
      ...want,
      rows: want.rows.map((r) => ({ ...r, elasticity: null, elasticityConfidence: null })),
    })
    expect(got.totalSales).toBe(3456.78)
  })

  it("every section is identical saved, unsaved and without Redis", async () => {
    redisOn = false
    const noRedis = await getMenuProfitSections({ range, storeId: null, accountId: "acct_1" })
    redisOn = true
    const miss = await getMenuProfitSections({ range, storeId: null, accountId: "acct_1" })
    const hit = await getMenuProfitSections({ range, storeId: null, accountId: "acct_1" })
    expect(getMenuEngineering).toHaveBeenCalledTimes(2)
    expect(miss.headline.status).toBe("ready")
    expect(miss).toEqual(noRedis)
    expect(hit).toEqual(miss)
  })

  it("no elasticity reaches any section, so dropping it moves nothing on the page", async () => {
    const sections = await getMenuProfitSections({ range, storeId: null, accountId: "acct_1" })
    expect(JSON.stringify(sections)).not.toMatch(/elastic/i)
  })

  it("a closed store reads as empty and loads nothing, as before", async () => {
    const s = await getMenuProfitSectionPromises({ range, storeId: "closed", accountId: "acct_1" }).headline
    expect(s.status).toBe("empty")
    expect(getMenuEngineering).not.toHaveBeenCalled()
  })
})

describe("menu profit · who may read a saved load", () => {
  it("no session is refused before Redis is read, with the message the page met", async () => {
    await loadMenuProfit(input)
    session = null
    await expect(loadMenuProfit(input)).rejects.toThrow("menu engineering unavailable")
  })

  it("a non-owner is refused even when the owner's answer is saved", async () => {
    await loadMenuProfit(input)
    session = { user: { accountId: "acct_1", role: "MANAGER" } }
    await expect(loadMenuProfit(input)).rejects.toThrow("P&L is restricted to owners")
    expect(getMenuEngineering).toHaveBeenCalledTimes(1)
  })

  it("a session on another account is answered unsaved and saves nothing", async () => {
    session = { user: { accountId: "acct_2", role: "OWNER" } }
    await loadMenuProfit(input)
    expect(savedKeys()).toHaveLength(0)
  })

  it("a failed load is not saved", async () => {
    vi.mocked(getSalesAndCogsRow).mockResolvedValueOnce({ error: "Unauthorized" })
    await expect(loadMenuProfit(input)).rejects.toThrow("Unauthorized")
    expect(savedKeys()).toHaveLength(0)
  })
})

describe("menu profit · key and version", () => {
  it("the key carries the shape, account, store set and range, then the version", async () => {
    expect(MENU_PROFIT_SHAPE).toBe(2)
    expect(MENU_PROFIT_LOAD).toBe("menuprofit:v2")
    await loadMenuProfit(input)
    const [k] = savedKeys()
    expect(k.startsWith("counter:menuprofit:v2:")).toBe(true)
    expect(k).toContain("a=acct_1")
    expect(k).toContain("ids=[glen,holly]")
    expect(k).toMatch(/:0\.[0-9a-z]+$/)

    const scope = JSON.stringify(menuProfitScope(input))
    expect(JSON.stringify(menuProfitScope({ ...input, storeIds: ["holly", "glen"] }))).toBe(scope)
    expect(JSON.stringify(menuProfitScope({ ...input, storeIds: ["holly"] }))).not.toBe(scope)
    expect(JSON.stringify(menuProfitScope({ ...input, accountId: "acct_2" }))).not.toBe(scope)
    expect(JSON.stringify(menuProfitScope({ ...input, storeId: "holly" }))).not.toBe(scope)
    expect(
      JSON.stringify(menuProfitScope({ ...input, range: { start: new Date(2026, 8, 2), end: range.end } })),
    ).not.toBe(scope)
  })

  it("the version covers every day either half reads", () => {
    const span = menuProfitSpan(input)
    expect(span.from.toISOString().slice(0, 10)).toBe("2026-09-01")
    expect(span.to.toISOString().slice(0, 10)).toBe("2026-09-30")
  })

  it("a past range is kept CLOSED_RANGE_TTL; a write to a figure model loads it again", async () => {
    await loadMenuProfit(input)
    expect(ttls.get(savedKeys()[0])).toBe(CLOSED_RANGE_TTL)
    await bumpClosedGeneration()
    await loadMenuProfit(input)
    expect(getMenuEngineering).toHaveBeenCalledTimes(2)
    expect(savedKeys()).toHaveLength(2)
  })

  it("a scoped sync's day inside the range loads again; a day outside it does not", async () => {
    await loadMenuProfit(input)
    await bumpDays(["2026-10-05"])
    await loadMenuProfit(input)
    expect(getMenuEngineering).toHaveBeenCalledTimes(1)
    await bumpDays(["2026-09-15"])
    await loadMenuProfit(input)
    expect(getMenuEngineering).toHaveBeenCalledTimes(2)
  })

  it("a range through today is kept ten minutes and retired by a write, not a clock", async () => {
    const now = new Date()
    const open = { ...input, range: { start: new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6), end: now } }
    await loadMenuProfit(open)
    await loadMenuProfit(open)
    expect(getMenuEngineering).toHaveBeenCalledTimes(1)
    expect(ttls.get(savedKeys()[0])).toBe(SAVED_OPEN_TTL)
    await bumpClosedGeneration()
    await loadMenuProfit(open)
    expect(getMenuEngineering).toHaveBeenCalledTimes(2)
  })

  it("the refusals run before the version or the saved load is read", async () => {
    await loadMenuProfit(input)
    const mget = vi.spyOn(fakeRedis, "mget")
    const get = vi.spyOn(fakeRedis, "get")
    session = { user: { accountId: "acct_1", role: "MANAGER" } }
    await expect(loadMenuProfit(input)).rejects.toThrow("P&L is restricted to owners")
    session = null
    await expect(loadMenuProfit(input)).rejects.toThrow("menu engineering unavailable")
    expect(mget).not.toHaveBeenCalled()
    expect(get).not.toHaveBeenCalled()
    mget.mockRestore()
    get.mockRestore()
  })
})
