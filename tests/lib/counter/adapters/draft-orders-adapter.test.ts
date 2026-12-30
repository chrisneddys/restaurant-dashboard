// Order next — the adapter around `draftLine`.
//
// 1. `loadStoreDraft` is exported, and the inventory context it loads filters
//    by `storeId` alone. So it checks the store against the account itself,
//    first, and reads nothing for a store that is not ours.
// 2. "Skip this week's count" is read from the store, the draft starts from
//    the counts before the last 7 days, and it says so (`skip`,
//    `countsBefore`, each item's `countedAt`) so the shelf views read the same
//    counts.
// 3. The Order tab drafts only the store it shows; the other stores' figures
//    are the switcher's.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

type Where = Record<string, unknown>
type Call = { model: string; method: string; args: { where?: Where } }

const h = vi.hoisted(() => {
  const calls: Call[] = []
  const answers = new Map<string, (args: Call["args"]) => unknown>()
  const model = (name: string) =>
    new Proxy({}, {
      get: (_t, method: string) => async (args: Call["args"]) => {
        calls.push({ model: name, method, args })
        const answer = answers.get(`${name}.${method}`)
        if (answer) return answer(args)
        return method === "findMany" ? [] : null
      },
    })
  const prisma = new Proxy({}, { get: (_t, name: string) => model(name) })
  return { calls, answers, prisma, loadContext: vi.fn(), onHand: vi.fn(), rate: vi.fn(), latestVendors: vi.fn(async () => []) }
})

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }))
vi.mock("@/lib/inventory/store-inventory-context", () => ({
  loadStoreInventoryContext: h.loadContext,
  loadStoreRows: vi.fn(async () => ({ mappings: [], countLines: [], deliveryLines: [], adjustments: [] })),
  runningOnHandFromContext: h.onHand,
  dailyDepletionRateFromContext: h.rate,
}))
vi.mock("@/lib/inventory/latest-vendors", () => ({ loadLatestVendors: h.latestVendors }))
vi.mock("@/lib/inventory/forecast-depletion", () => ({
  computeForecastShapedDepletion: vi.fn(async () => new Map()),
  readForecastRows: vi.fn(async () => []),
}))

import { loadStoreDraft } from "@/lib/counter/adapters/draft-orders"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { anchorLineWhere } from "@/lib/inventory/anchor-line"

const DAY_MS = 86_400_000
// A fixed clock, and one that crosses the 2026-11-01 end of daylight time: nine
// Los Angeles calendar days are not nine 24-hour steps across that night.
// 10:00 PST on Nov 6.
const NOW = new Date("2026-11-06T18:00:00Z")
const NEWEST = new Date(NOW.getTime() - 2 * DAY_MS)
// 11:00 PDT on Oct 28: nine Los Angeles calendar days before NOW.
const BEFORE = new Date("2026-10-28T18:00:00Z")

type Base = Map<string, { qtyInRecipeUnit: number; countedAt: Date }>

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  h.calls.length = 0
  h.answers.clear()
  vi.clearAllMocks()
  h.answers.set("store.findMany", (args) => (args.where?.accountId === "acct_ours" ? [
    { id: "store_a", name: "Glendale", draftSkipCount: false },
    { id: "store_b", name: "Van Nuys", draftSkipCount: false },
  ] : []))
  h.answers.set("canonicalIngredient.findMany", () => [
    { id: "ci_fries", name: "fries", recipeUnit: "lb", costPerRecipeUnit: 1, caseUnit: "case", recipeUnitsPerCase: 30, innerPackUnit: null, innerPacksPerCase: null },
    { id: "ci_bags", name: "bags", recipeUnit: "each", costPerRecipeUnit: null, caseUnit: null, recipeUnitsPerCase: null, innerPackUnit: null, innerPacksPerCase: null },
  ])
  // The live context: both items on the newest count.
  h.loadContext.mockResolvedValue({
    sales: [],
    lastCountByIngredient: new Map([["ci_fries", { qtyInRecipeUnit: 60, countedAt: NEWEST }], ["ci_bags", { qtyInRecipeUnit: 500, countedAt: NEWEST }]]) as Base,
  })
  // Fries sells 10 lb a day; nothing uses bags. On hand is whatever count the context was given.
  h.rate.mockImplementation((_ctx: unknown, ing: { id: string }) => ({ ratePerDay: ing.id === "ci_fries" ? 10 : 0 }))
  h.onHand.mockImplementation((ctx: { lastCountByIngredient: Base }, ing: { id: string }) => {
    const base = ctx.lastCountByIngredient.get(ing.id)
    return { baseAt: base?.countedAt ?? null, baseQty: base?.qtyInRecipeUnit ?? 0, onHand: base?.qtyInRecipeUnit ?? 0, partial: false }
  })
})

describe("loadStoreDraft · the account boundary", () => {
  it("reads nothing for a store that is not in the account", async () => {
    await expect(loadStoreDraft("acct_ours", "store_theirs", 4)).rejects.toThrow("not in your account")
    // The one query sent is the check itself: the account's stores, by account.
    expect(h.calls.map((c) => `${c.model}.${c.method}`)).toEqual(["store.findMany"])
    expect(h.calls[0].args.where).toEqual({ accountId: "acct_ours" })
    expect(h.loadContext).not.toHaveBeenCalled()
  })

  it("carries the account on every query for a store that is", async () => {
    await loadStoreDraft("acct_ours", "store_a", 4)
    const scoped = (c: Call) => {
      const w = c.args.where ?? {}
      const viaInvoice = (w.invoice as { store?: { accountId?: string } } | undefined)?.store
      const viaStore = w.store as { accountId?: string } | undefined
      return w.accountId === "acct_ours" || viaInvoice?.accountId === "acct_ours" || viaStore?.accountId === "acct_ours"
    }
    expect(h.calls.filter((c) => !scoped(c)).map((c) => `${c.model}.${c.method}`)).toEqual([])
    expect(h.loadContext).toHaveBeenCalledWith(expect.objectContaining({ storeId: "store_a", accountId: "acct_ours" }))
    // The vendor read is raw SQL in its own module; it takes the account too.
    expect(h.latestVendors).toHaveBeenCalledWith("acct_ours", "store_a")
  })
})

describe("loadStoreDraft · items with no vendor", () => {
  it("files a below-zero one under the same card as the others, so the order has one no-vendor card", async () => {
    h.rate.mockImplementation(() => ({ ratePerDay: 100 }))
    h.onHand.mockImplementation((_ctx: unknown, ing: { id: string }) => ({ baseAt: NEWEST, baseQty: 60, onHand: ing.id === "ci_bags" ? -5 : 60, partial: false }))
    const d = await loadStoreDraft("acct_ours", "store_a", 4)
    expect(d.vendors).toHaveLength(1)
    expect(d.outRows.map((o) => [o.vendor, o.vendorKey])).toEqual([[d.vendors[0].vendor, normalizeVendorName(d.vendors[0].vendor)]])
  })
})

describe("loadStoreDraft · said in the owner's units", () => {
  it("orders a drink kept in ml by the case of bottles, and by the bottle with no case size", async () => {
    const coke = (recipeUnitsPerCase: number | null) =>
      h.answers.set("canonicalIngredient.findMany", () => [
        { id: "ci_coke", name: "Coke Mexican", recipeUnit: "ml", costPerRecipeUnit: 0.003, caseUnit: "CS", recipeUnitsPerCase, innerPackUnit: null, innerPacksPerCase: null },
      ])
    h.loadContext.mockResolvedValue({ sales: [], lastCountByIngredient: new Map([["ci_coke", { qtyInRecipeUnit: 1000, countedAt: NEWEST }]]) as Base })
    h.rate.mockImplementation(() => ({ ratePerDay: 5000 }))
    coke(12000)
    const byCase = (await loadStoreDraft("acct_ours", "store_a", 4)).vendors[0].rows[0]
    expect(byCase).toMatchObject({ onHand: "2 bottles", perDay: "10 bottles", caseNote: "1 case = 24 bottles", unit: "bottles", eachDollars: 36 })
    expect(byCase.orderQty).toBe(byCase.cases! * 24)
    coke(null)
    const loose = (await loadStoreDraft("acct_ours", "store_a", 7)).vendors[0].rows[0]
    expect(loose.eachDollars).toBeCloseTo(1.5)
    expect(loose.order).toBe(`${loose.orderQty} bottles`)
    expect(Number.isInteger(loose.orderQty)).toBe(true)
    expect(loose.dollars).toBeCloseTo(loose.orderQty * 1.5)
  })
})

describe("loadStoreDraft · the case comes from Items & sizes", () => {
  type Ing = { name: string; unit: string; cost: number; caseUnit: string | null; stored: number | null; layers: unknown[] | null; aDay: number }
  const only = async (i: Ing) => {
    h.answers.set("canonicalIngredient.findMany", () => [
      { id: "ci_x", name: i.name, recipeUnit: i.unit, costPerRecipeUnit: i.cost, caseUnit: i.caseUnit, recipeUnitsPerCase: i.stored, innerPackUnit: null, innerPacksPerCase: null },
    ])
    h.answers.set("countItem.findMany", () => (i.layers ? [{ canonicalIngredientId: "ci_x", layers: i.layers, active: true }] : []))
    h.loadContext.mockResolvedValue({ sales: [], lastCountByIngredient: new Map([["ci_x", { qtyInRecipeUnit: 0, countedAt: NEWEST }]]) as Base })
    h.rate.mockImplementation(() => ({ ratePerDay: i.aDay }))
    // 3 days to arrive, 4 to last, 1.5 buffer: 8.5 days of use, from an empty shelf.
    return (await loadStoreDraft("acct_ours", "store_a", 4)).vendors[0].rows[0]
  }

  it("cheese: cases of 960 slices, not the stored 32 to a pound", async () => {
    const r = await only({
      name: "american cheese yellow 160", unit: "each", cost: 0.12, caseUnit: "LB", stored: 32, aDay: 200,
      layers: [{ label: "Cases", qty: 6, of: "Sleeves", per: 960 }, { label: "Sleeves", qty: 160, of: "each", per: 160 }],
    })
    // 1,700 slices is 2 cases of 960; it was 54 lb.
    expect(r).toMatchObject({ cases: 2, order: "2 cases", buy: { one: "case", noun: "cases" }, orderQty: 12, unit: "sleeves", caseNote: "1 case = 6 sleeves" })
    expect(r.eachDollars).toBeCloseTo(115.2)
    expect(r.dollars).toBeCloseTo(230.4)
  })

  it("beef: cases of 80.4 lb, not the stored 70.98", async () => {
    const r = await only({
      name: "ground beef fine grnd 73/27 creekstone", unit: "lb", cost: 4, caseUnit: "CS", stored: 70.98, aDay: 50,
      layers: [{ label: "Cases", qty: 80.4, of: "lb", per: 80.4 }, { label: "Loose (lb)", qty: 1, of: "lb", per: 1 }],
    })
    // 425 lb: 6 cases of 80.4 (5.3), 6 of 70.98 too (5.99), and each case brings 80.4 lb.
    expect(r).toMatchObject({ cases: 6, order: "6 cases", unit: "lb", caseNote: "1 case = 80.4 lb" })
    expect(r.orderQty).toBeCloseTo(482.4)
    expect(r.eachDollars).toBeCloseTo(321.6)
    expect(r.dollars).toBeCloseTo(6 * 321.6)
  })

  it("pickles, billed EA: by the bucket", async () => {
    const r = await only({
      name: "pickle chips sandwich", unit: "oz", cost: 0.1, caseUnit: "EA", stored: 400, aDay: 60,
      layers: [{ label: "Buckets", qty: 400, of: "oz", per: 400 }],
    })
    expect(r).toMatchObject({ cases: 2, order: "2 buckets", buy: { one: "bucket", noun: "buckets" }, unit: "buckets", orderQty: 2, caseNote: null })
    expect(r.eachDollars).toBeCloseTo(40)
  })

  it("an item with no box on the list keeps the stored size, its code said as a word", async () => {
    const boxed = { name: "napkins", unit: "each", cost: 0.01, stored: 500, aDay: 160, layers: null }
    expect(await only({ ...boxed, caseUnit: "BX" })).toMatchObject({ cases: 3, order: "3 boxes", buy: { one: "box", noun: "boxes" }, caseNote: "1 box = 500 napkins" })
    expect(await only({ ...boxed, caseUnit: "PK" })).toMatchObject({ order: "3 packs", eachDollars: 5 })
  })
})

describe("loadStoreDraft · what the shelf views read", () => {
  it("says which count each item starts from, whether or not anything uses it", async () => {
    const d = await loadStoreDraft("acct_ours", "store_a", 4)
    expect(d.skip).toBe(false)
    expect(d.countsBefore).toBeNull()
    expect(d.reads.get("ci_fries")).toEqual({ onHand: 60, countedAt: NEWEST, vendor: null, perDay: null })
    // Nothing on the menu uses bags: no stock row, but its on hand is still read.
    expect(d.reads.get("ci_bags")).toEqual({ onHand: 500, countedAt: NEWEST, vendor: null, perDay: null })
    expect(d.stock.map((r) => r.id)).toEqual(["ci_fries"])
  })

  it("starts from the counts before the last 7 days when the store skips this week's count", async () => {
    h.answers.set("store.findMany", () => [{ id: "store_a", name: "Glendale", draftSkipCount: true }])
    h.answers.set("stockCountLine.findMany", () => [
      { canonicalIngredientId: "ci_fries", qtyInRecipeUnit: 90, stockCount: { countedAt: BEFORE } },
    ])
    const d = await loadStoreDraft("acct_ours", "store_a", 4)
    expect(d.skip).toBe(true)
    // The cutoff the shelf views are handed is the one the query used.
    const older = h.calls.find((c) => c.model === "stockCountLine")!
    const stockCount = older.args.where?.stockCount as { store: { accountId: string }; countedAt: { lt: Date }; status: string }
    expect(older.args.where).toMatchObject(anchorLineWhere)
    expect(stockCount).toMatchObject({ storeId: "store_a", store: { accountId: "acct_ours" }, status: "COMPLETED" })
    expect(stockCount.countedAt.lt).toBe(d.countsBefore)
    expect(Date.now() - d.countsBefore!.getTime()).toBeGreaterThanOrEqual(7 * DAY_MS)
    // Fries rolls forward from the older 90, and says so; bags has no count from before, so it reads nothing.
    expect(d.reads.get("ci_fries")).toEqual({ onHand: 90, countedAt: BEFORE, vendor: null, perDay: null })
    expect(d.reads.get("ci_bags")).toEqual({ onHand: null, countedAt: null, vendor: null, perDay: null })
    expect(d.stock[0].counted).toBe("Inventory done 9 days ago")
    expect(d.stock[0].stale).toBe(true)
  })

  it("works the order out again for a longer cover, from the same reading", async () => {
    const short = await loadStoreDraft("acct_ours", "store_a", 4)
    const long = await loadStoreDraft("acct_ours", "store_a", 14)
    expect(long.reads.get("ci_fries")).toEqual(short.reads.get("ci_fries"))
    const cases = (d: typeof short) => Number(d.vendors.flatMap((v) => v.rows).find((r) => r.id === "ci_fries")?.order.split(" ")[0] ?? 0)
    expect(cases(long)).toBeGreaterThan(cases(short))
  })
})
