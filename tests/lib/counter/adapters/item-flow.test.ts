// Item flow between two inventories — what `loadItemFlows` reads.
//
// 1. Tenancy: every read carries the account.
// 2. One window, one read per source, however many items.
// 3. Came in is Bought vs sold's figure for the same two inventories.
// 4. Sold sees add-ons the way Bought vs sold does: Add Tomato, halal.
// 5. Shelves from the two counts' whole lines; logged and trim per item.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    countItem: { findMany: vi.fn() },
    stockCount: { findMany: vi.fn() },
    stockCountLine: { findMany: vi.fn() },
    inventoryAdjustment: { findMany: vi.fn() },
    stockTransfer: { findMany: vi.fn() },
    canonicalIngredient: { findMany: vi.fn() },
    recipe: { findMany: vi.fn() },
    otterItemMapping: { findMany: vi.fn() },
    otterSubItemMapping: { findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    otterOrder: { groupBy: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))

import { prisma } from "@/lib/prisma"
import { loadItemFlows, movesIn } from "@/lib/counter/adapters/item-flow"
import { loadBoughtVsSold, viewOf } from "@/lib/counter/adapters/bought-vs-sold"
import { anchorLineWhere } from "@/lib/inventory/anchor-line"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const ACCOUNT = "acc_1"
const HW = "s_hw"
// Monday 23 Nov, 12:30 am and Monday 30 Nov, 12:10 am in Los Angeles: each
// taken after close, so each belongs to the Sunday before.
const OPEN = new Date("2026-11-23T08:30:00Z")
const CLOSE = new Date("2026-11-30T08:10:00Z")
const FROM = { countId: "c0", at: OPEN }
const TO = { countId: "c1", at: CLOSE }
const opts = { accountId: ACCOUNT, storeId: HW, from: FROM, to: TO }

const ing = (id: string, name: string, recipeUnit: string, cost: number | null, perCase: number | null) => ({
  id, name, recipeUnit, costPerRecipeUnit: cost, caseUnit: "CS", recipeUnitsPerCase: perCase, innerPackUnit: null, innerPacksPerCase: null,
})

type Bill = { canonicalIngredientId: string; quantity: number; unit: string | null; extendedPrice: number; unitPrice: number; invoice: { id: string; storeId: string | null; invoiceDate: Date; status: string; vendorName: string } }
let billNo = 0
const bill = (id: string, day: string, quantity: number, unit: string | null = "CS", status = "MATCHED"): Bill => ({
  canonicalIngredientId: id, quantity, unit, extendedPrice: 100, unitPrice: 100 / quantity,
  invoice: { id: `inv_${billNo++}`, storeId: HW, invoiceDate: new Date(`${day}T00:00:00Z`), status, vendorName: "Sysco" },
})

let bills: Bill[] = []
let lines: Array<{ stockCountId: string; canonicalIngredientId: string; qtyInRecipeUnit: number }> = []
let sold: Array<{ storeId: string; seg: number; canceled: boolean; name: string; qty: number }> = []
let addOns: Array<{ storeId: string; seg: number; canceled: boolean; parentName: string; skuId: string | null; name: string; subHeader: string | null; uses: number }> = []

beforeEach(() => {
  vi.clearAllMocks()
  bills = []
  lines = []
  sold = []
  addOns = []
  asMock(prisma.countItem.findMany).mockResolvedValue([
    { layers: [{ label: "Cases", qty: 72, of: "each", per: 72 }], canonicalIngredient: ing("rolls", "martins bread potato roll", "each", 0.5, 72) },
    { layers: [], canonicalIngredient: ing("beef", "ground beef fine grnd", "lb", 4, null) },
    { layers: [], canonicalIngredient: ing("halal", "ground beef 73/27 halal creekstone", "lb", 5, null) },
    { layers: [], canonicalIngredient: ing("tomato", "tomato 5x6", "each", 0.3, 100) },
    { layers: [], canonicalIngredient: ing("paper", "paper patty 5.5", "each", null, 1000) },
  ])
  asMock(prisma.recipe.findMany).mockResolvedValue([
    { id: "r_double", itemName: "Double Slider", ingredients: [
      { quantity: 3.4, unit: "oz", canonicalIngredientId: "beef", componentRecipeId: null },
      { quantity: 1, unit: "each", canonicalIngredientId: "rolls", componentRecipeId: null },
    ] },
    { id: "r_tomato", itemName: "Add Tomato", ingredients: [{ quantity: 1, unit: "each", canonicalIngredientId: "tomato", componentRecipeId: null }] },
    { id: "r_halal", itemName: "Halal Meat", ingredients: [] },
  ])
  asMock(prisma.otterItemMapping.findMany).mockResolvedValue([{ storeId: HW, otterItemName: "Signature Double", recipeId: "r_double" }])
  asMock(prisma.otterSubItemMapping.findMany).mockResolvedValue([
    { storeId: HW, skuId: "sku_tomato", recipeId: "r_tomato" },
    { storeId: HW, skuId: "sku_halal", recipeId: "r_halal" },
  ])
  asMock(prisma.invoiceLineItem.findMany).mockImplementation(async () => bills)
  asMock(prisma.stockCountLine.findMany).mockImplementation(async () => lines)
  asMock(prisma.inventoryAdjustment.findMany).mockResolvedValue([])
  asMock(prisma.stockTransfer.findMany).mockResolvedValue([])
  asMock(prisma.canonicalIngredient.findMany).mockResolvedValue([])
  asMock(prisma.$queryRaw).mockImplementation(async (strings: TemplateStringsArray) =>
    strings.join("?").includes("OtterOrderSubItem") ? addOns : sold,
  )
  // For Bought vs sold's own load, in the comparison.
  asMock(prisma.store.findMany).mockResolvedValue([{ id: HW, name: "Chris N Eddys - Hollywood", isActive: true }])
  asMock(prisma.otterOrder.groupBy).mockResolvedValue([{ storeId: HW, _min: { referenceTimeLocal: new Date("2026-01-02T21:00:00Z") } }])
})

describe("reads", () => {
  it("every query is scoped to the account", async () => {
    await loadItemFlows(opts)
    expect(asMock(prisma.countItem.findMany).mock.calls[0][0].where).toMatchObject({ accountId: ACCOUNT, active: true, canonicalIngredient: { accountId: ACCOUNT } })
    expect(asMock(prisma.recipe.findMany).mock.calls[0][0].where).toEqual({ accountId: ACCOUNT })
    expect(asMock(prisma.otterItemMapping.findMany).mock.calls[0][0].where).toEqual({ store: { accountId: ACCOUNT } })
    expect(asMock(prisma.otterSubItemMapping.findMany).mock.calls[0][0].where).toEqual({ store: { accountId: ACCOUNT } })
    expect(asMock(prisma.invoiceLineItem.findMany).mock.calls[0][0].where.invoice).toMatchObject({ accountId: ACCOUNT })
    expect(asMock(prisma.stockCountLine.findMany).mock.calls[0][0].where).toMatchObject({
      stockCountId: { in: ["c0", "c1"] },
      stockCount: { storeId: HW, status: "COMPLETED", store: { accountId: ACCOUNT } },
    })
    expect(asMock(prisma.inventoryAdjustment.findMany).mock.calls[0][0].where).toEqual({
      storeId: HW, store: { accountId: ACCOUNT }, occurredAt: { gte: OPEN, lt: CLOSE },
    })
    expect(asMock(prisma.canonicalIngredient.findMany).mock.calls[0][0].where).toMatchObject({ accountId: ACCOUNT })
    // Orders: this store only, joined to the account's own stores.
    for (const call of asMock(prisma.$queryRaw).mock.calls) {
      const flat = JSON.stringify(call.slice(1))
      expect(flat).toContain(HW)
      expect(flat).toContain(ACCOUNT)
      const fragments = call.slice(1).filter((v: unknown): v is { strings: string[] } => typeof v === "object" && v !== null && "strings" in v)
      expect(fragments.some((f) => f.strings.join("?").includes(`JOIN "Store" st ON st."id" = o."storeId" AND st."accountId" = ?`))).toBe(true)
    }
  })

  it("one window, one load per source", async () => {
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 5 }]
    bills = [bill("rolls", "2026-11-24", 1), bill("beef", "2026-11-24", 80, "LB"), bill("tomato", "2026-11-25", 1)]
    lines = ["rolls", "beef", "tomato", "halal"].flatMap((id) => [
      { stockCountId: "c0", canonicalIngredientId: id, qtyInRecipeUnit: 10 },
      { stockCountId: "c1", canonicalIngredientId: id, qtyInRecipeUnit: 5 },
    ])
    const flows = await loadItemFlows(opts)
    expect(flows.size).toBe(5)
    // count list, recipes, two kinds of link, bills, the two order reads,
    // count lines, logged, trim, moves between stores: eleven reads, none per item.
    const calls = [
      prisma.countItem.findMany, prisma.recipe.findMany, prisma.otterItemMapping.findMany, prisma.otterSubItemMapping.findMany,
      prisma.invoiceLineItem.findMany, prisma.stockCountLine.findMany, prisma.inventoryAdjustment.findMany, prisma.canonicalIngredient.findMany,
      prisma.stockTransfer.findMany,
    ].map((f) => asMock(f).mock.calls.length)
    expect(calls).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1])
    expect(asMock(prisma.$queryRaw)).toHaveBeenCalledTimes(2)
    // Nothing Bought vs sold's week view needs and this does not.
    expect(asMock(prisma.store.findMany)).not.toHaveBeenCalled()
    expect(asMock(prisma.stockCount.findMany)).not.toHaveBeenCalled()
    expect(asMock(prisma.otterOrder.groupBy)).not.toHaveBeenCalled()
  })

  it("start and end are the two counts' whole lines", async () => {
    lines = [
      { stockCountId: "c0", canonicalIngredientId: "rolls", qtyInRecipeUnit: 200 },
      { stockCountId: "c1", canonicalIngredientId: "rolls", qtyInRecipeUnit: 220 },
      { stockCountId: "c1", canonicalIngredientId: "beef", qtyInRecipeUnit: 40 },
    ]
    const flows = await loadItemFlows(opts)
    expect(asMock(prisma.stockCountLine.findMany).mock.calls[0][0].where).toMatchObject(anchorLineWhere)
    expect(flows.get("rolls")).toMatchObject({ start: 200, end: 220 })
    // Not on the first count (or only a partial line): no start, so no used.
    expect(flows.get("beef")).toMatchObject({ start: null, end: 40, used: null, short: null })
  })
})

describe("figures", () => {
  /** The same rows through Bought vs sold, cut at the same two counts. */
  async function boughtVsSoldStore() {
    asMock(prisma.stockCount.findMany).mockResolvedValue([
      { id: "c0", storeId: HW, countedAt: OPEN, countedByCrewMember: null, countedByUser: { name: "Chris" }, lines: lines.filter((l) => l.stockCountId === "c0").map((l) => ({ ...l, nativeUnit: "each" })) },
      { id: "c1", storeId: HW, countedAt: CLOSE, countedByCrewMember: null, countedByUser: { name: "Chris" }, lines: lines.filter((l) => l.stockCountId === "c1").map((l) => ({ ...l, nativeUnit: "each" })) },
    ])
    // Bought vs sold cuts its orders at the counts: seg 3 is OPEN to 23 Nov,
    // seg 4 is 23 Nov to CLOSE. The flow reads one stretch, seg 0.
    const flowSold = sold
    const flowAddOns = addOns
    asMock(prisma.$queryRaw).mockImplementation(async (strings: TemplateStringsArray) =>
      strings.join("?").includes("OtterOrderSubItem")
        ? flowAddOns.map((r) => ({ ...r, seg: 4 }))
        : flowSold.map((r) => ({ ...r, seg: 4 })),
    )
    const loaded = await loadBoughtVsSold(ACCOUNT, new Date("2026-12-02T20:00:00Z").getTime())
    if (!loaded) throw new Error("no stores")
    const store = viewOf(loaded, "2026-11-23").stores[0]
    expect(store.cut).toBe("count")
    return (id: string) => store.rows.find((r) => r.ingredientId === id)!
  }

  it("the bought figure equals Bought vs sold's for the same window", async () => {
    lines = [
      { stockCountId: "c0", canonicalIngredientId: "rolls", qtyInRecipeUnit: 200 },
      { stockCountId: "c1", canonicalIngredientId: "rolls", qtyInRecipeUnit: 220 },
      { stockCountId: "c0", canonicalIngredientId: "beef", qtyInRecipeUnit: 50 },
      { stockCountId: "c1", canonicalIngredientId: "beef", qtyInRecipeUnit: 40 },
      { stockCountId: "c0", canonicalIngredientId: "tomato", qtyInRecipeUnit: 30 },
      { stockCountId: "c1", canonicalIngredientId: "tomato", qtyInRecipeUnit: 20 },
    ]
    bills = [
      // Sunday 22 Nov is the first count's own day: not in.
      bill("rolls", "2026-11-22", 50),
      bill("rolls", "2026-11-24", 10),
      // A bill still waiting to be checked is came in, and rough; a rejected one is not came in.
      bill("rolls", "2026-11-25", 2, "CS", "REVIEW"),
      bill("beef", "2026-11-25", 80, "LB"),
      bill("beef", "2026-11-26", 80, "LB", "REJECTED"),
      // Sunday 29 Nov is the second count's own day: in.
      bill("beef", "2026-11-29", 20, "LB"),
      // Free goods are stock.
      { ...bill("tomato", "2026-11-25", 1), extendedPrice: 0 },
      // Monday 30 Nov is after the second count: not in.
      bill("rolls", "2026-11-30", 50),
    ]
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 700 }]
    addOns = [{ storeId: HW, seg: 0, canceled: false, parentName: "Signature Double", skuId: "sku_tomato", name: "Add Tomato", subHeader: null, uses: 30 }]
    const flows = await loadItemFlows(opts)
    const row = await boughtVsSoldStore()
    for (const id of ["rolls", "beef", "tomato"]) {
      const f = flows.get(id)!
      expect(f.cameIn).toBe(row(id).bought!.qty)
      expect(f.rough).toBe(row(id).rough)
      expect(f.used).toBeCloseTo(row(id).used!.qty)
      expect(f.sold).toBeCloseTo(row(id).sold!.qty)
    }
    expect([flows.get("rolls")!.cameIn, flows.get("rolls")!.rough]).toEqual([720 + 144, true])
    expect([flows.get("beef")!.cameIn, flows.get("beef")!.rough]).toEqual([100, false])
    expect(flows.get("tomato")!.cameIn).toBe(100)
    // Bills are read from the first of the month eight weeks before the first
    // count, with no end, so every store's flow in a request shares the read:
    // the 30 Nov bill read here is still not came in, by its day.
    expect(asMock(prisma.invoiceLineItem.findMany).mock.calls[0][0].where.invoice.invoiceDate).toEqual({
      gte: new Date("2026-09-01T00:00:00Z"),
    })
  })

  it("came in is unknown, never zero, when no bills are on file or a line will not convert", async () => {
    bills = [bill("rolls", "2026-11-24", 10), bill("rolls", "2026-11-25", 3, "TUB"), bill("beef", "2026-11-25", 80, "LB", "REJECTED")]
    const flows = await loadItemFlows(opts)
    expect(flows.get("rolls")!.cameIn).toBeNull()
    // Patty paper has no bill at all; beef only a rejected one: can't tell, never rough.
    expect(flows.get("paper")!.cameIn).toBeNull()
    expect([flows.get("beef")!.cameIn, flows.get("beef")!.rough]).toEqual([null, false])
  })

  it("halal and modifiers reach sold", async () => {
    sold = [
      { storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 100 },
      { storeId: HW, seg: 0, canceled: true, name: "Signature Double", qty: 9 },
    ]
    addOns = [
      { storeId: HW, seg: 0, canceled: false, parentName: "Signature Double", skuId: "sku_tomato", name: "Add Tomato", subHeader: null, uses: 30 },
      { storeId: HW, seg: 0, canceled: false, parentName: "Signature Double", skuId: "sku_halal", name: "Halal Meat", subHeader: null, uses: 12 },
    ]
    const flows = await loadItemFlows(opts)
    expect(flows.get("tomato")!.sold).toBe(30)
    // Twelve sliders' beef moved from regular to halal, one for one.
    expect(flows.get("beef")!.sold).toBeCloseTo((88 * 3.4) / 16)
    expect(flows.get("halal")!.sold).toBeCloseTo((12 * 3.4) / 16)
    expect(flows.get("rolls")!.sold).toBe(100)
    // In no recipe: sold is not known.
    expect(flows.get("paper")!.sold).toBeNull()
    // Orders are read in one stretch, from the first count to the second, on the restaurant's clock.
    const flat = JSON.stringify(asMock(prisma.$queryRaw).mock.calls[0].slice(1))
    expect(flat).toContain("2026-11-23T00:30:00.000Z")
    expect(flat).toContain("2026-11-30T00:10:00.000Z")
  })

  it("logged and trim reach the flow", async () => {
    lines = [
      { stockCountId: "c0", canonicalIngredientId: "rolls", qtyInRecipeUnit: 200 },
      { stockCountId: "c1", canonicalIngredientId: "rolls", qtyInRecipeUnit: 100 },
    ]
    bills = [bill("rolls", "2026-11-24", 1)]
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 100 }]
    asMock(prisma.inventoryAdjustment.findMany).mockResolvedValue([
      { canonicalIngredientId: "rolls", reason: "DROPPED", qty: 4 },
      { canonicalIngredientId: "rolls", reason: "THEFT", qty: 2 },
    ])
    const measuredAt = new Date("2026-11-01T00:00:00Z")
    asMock(prisma.canonicalIngredient.findMany).mockResolvedValue([
      { id: "rolls", yieldFactor: 0.8, yieldMeasuredAt: measuredAt, yieldSpread: 0.05, yieldNote: "a case, torn ends off" },
    ])
    const rolls = (await loadItemFlows(opts)).get("rolls")!
    // used = 200 + 72 − 100 = 172; trim = 100 × (1/0.8 − 1) = 25; short = 172 − 100 − 25 − 4 − 2.
    expect(rolls.used).toBe(172)
    expect(rolls.trim).toEqual({ state: "measured", qty: 25 })
    expect(rolls.thrownOut).toBe(4)
    expect(rolls.otherLogged).toBe(2)
    expect(rolls.short).toBeCloseTo(41)
    expect(rolls.shortDollars).toBeCloseTo(20.5)
    // The trim's spread and note, and one thrown-out entry, come with it: no second read for the screens.
    expect([rolls.spread, rolls.trimNote, rolls.thrownEntries]).toEqual([0.05, "a case, torn ends off", 1])
    // An item with no trim row read has the default: not measured.
    const beef = (await loadItemFlows(opts)).get("beef")!
    expect(beef.trim).toEqual({ state: "not_measured" })
    expect([beef.spread, beef.trimNote, beef.thrownEntries]).toEqual([null, null, 0])
  })
})

describe("open end, one window, enough for", () => {
  it("open end gives on hand now and no short", async () => {
    lines = [
      { stockCountId: "c0", canonicalIngredientId: "rolls", qtyInRecipeUnit: 200 },
      // A line on some other count is not an end.
      { stockCountId: "c1", canonicalIngredientId: "rolls", qtyInRecipeUnit: 999 },
    ]
    asMock(prisma.stockCountLine.findMany).mockImplementation(async (args: { where: { stockCountId: { in: string[] } } }) =>
      lines.filter((l) => args.where.stockCountId.in.includes(l.stockCountId)),
    )
    bills = [bill("rolls", "2026-11-24", 1)]
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 100 }]
    asMock(prisma.inventoryAdjustment.findMany).mockResolvedValue([{ canonicalIngredientId: "rolls", reason: "DROPPED", qty: 4 }])
    const flows = await loadItemFlows({ accountId: ACCOUNT, storeId: HW, from: FROM, to: { at: CLOSE } })
    const rolls = flows.get("rolls")!
    // Only the first count's lines are read.
    expect(asMock(prisma.stockCountLine.findMany).mock.calls[0][0].where.stockCountId).toEqual({ in: ["c0"] })
    expect(rolls).toMatchObject({ start: 200, cameIn: 72, end: null, used: null, short: null, enough: null })
    // 200 + 72 − 100 sold − 4 dropped.
    expect(rolls.onHandNow).toBe(168)
    expect(rolls.sold).toBe(100)
    // Everything else is still read to the open end, once each.
    expect(asMock(prisma.inventoryAdjustment.findMany).mock.calls[0][0].where.occurredAt).toEqual({ gte: OPEN, lt: CLOSE })
    const calls = [
      prisma.countItem.findMany, prisma.recipe.findMany, prisma.otterItemMapping.findMany, prisma.otterSubItemMapping.findMany,
      prisma.invoiceLineItem.findMany, prisma.stockCountLine.findMany, prisma.inventoryAdjustment.findMany, prisma.canonicalIngredient.findMany,
    ].map((f) => asMock(f).mock.calls.length)
    expect(calls).toEqual([1, 1, 1, 1, 1, 1, 1, 1])
    expect(asMock(prisma.$queryRaw)).toHaveBeenCalledTimes(2)
  })

  it("rateFrom: one order read in two stretches; the flow keeps its own, the rate adds both", async () => {
    tomatoWeek()
    const WEEK_BEFORE = new Date(OPEN.getTime() - 7 * 86_400_000)
    // seg 0: the week before the first count; seg 1: from it to the open end.
    sold = [
      { storeId: HW, seg: 0, canceled: false, name: "Side Salad", qty: 300 },
      { storeId: HW, seg: 1, canceled: false, name: "Side Salad", qty: 100 },
    ]
    const flows = await loadItemFlows({ accountId: ACCOUNT, storeId: HW, from: FROM, to: { at: CLOSE }, rateFrom: { at: WEEK_BEFORE } })
    const tomato = flows.get("tomato")!
    expect(asMock(prisma.$queryRaw)).toHaveBeenCalledTimes(2)
    const flat = JSON.stringify(asMock(prisma.$queryRaw).mock.calls[0].slice(1))
    expect(flat).toContain("2026-11-16T00:30:00.000Z")
    // The flow: 10 lb sold since the first count, its on hand from that.
    expect(tomato.sold).toBeCloseTo(10, 9)
    expect(tomato.onHandNow).toBeCloseTo(25 + 75 - 10 - 10 * (1 / 0.77 - 1), 9)
    // The rate: 40 lb over both stretches, and the trim on it.
    expect(tomato.rate!.sold).toBeCloseTo(40, 9)
    expect(tomato.rate!.trim).toBeCloseTo(40 * (1 / 0.77 - 1), 9)
    expect(tomato.rate!.days).toBeCloseTo((CLOSE.getTime() - WEEK_BEFORE.getTime()) / 86_400_000, 9)
    // A rateFrom after the first count changes nothing: one stretch, the flow's.
    const same = (await loadItemFlows({ accountId: ACCOUNT, storeId: HW, from: FROM, to: { at: CLOSE }, rateFrom: { at: CLOSE } })).get("tomato")!
    expect(same.rate!.days).toBeCloseTo((CLOSE.getTime() - OPEN.getTime()) / 86_400_000, 9)
    // Without it, no rate.
    expect((await loadItemFlows(opts)).get("tomato")!.rate).toBeUndefined()
  })

  it("logged entry exactly at from.at counts, exactly at to.at does not", async () => {
    // The same window as sold: in at the first count, out at the second.
    const adjustments = [
      { canonicalIngredientId: "rolls", reason: "DROPPED", qty: 1, occurredAt: OPEN },
      { canonicalIngredientId: "rolls", reason: "DROPPED", qty: 10, occurredAt: CLOSE },
    ]
    type Window = { gte?: Date; gt?: Date; lt?: Date; lte?: Date }
    asMock(prisma.inventoryAdjustment.findMany).mockImplementation(async (args: { where: { occurredAt: Window } }) => {
      const w = args.where.occurredAt
      return adjustments.filter((a) => {
        const t = a.occurredAt.getTime()
        return (w.gte ? t >= w.gte.getTime() : true) && (w.gt ? t > w.gt.getTime() : true)
          && (w.lt ? t < w.lt.getTime() : true) && (w.lte ? t <= w.lte.getTime() : true)
      })
    })
    const rolls = (await loadItemFlows(opts)).get("rolls")!
    expect(rolls.thrownOut).toBe(1)
  })

  /** Tomato by the pound, trimmed 0.77 measured; Chris's Way rings "Mod: Add Tomato". */
  function tomatoWeek() {
    asMock(prisma.countItem.findMany).mockResolvedValue([
      { layers: [], canonicalIngredient: ing("tomato", "tomato 5x6", "lb", 1.6, 25) },
      { layers: [], canonicalIngredient: ing("beef", "ground beef fine grnd", "lb", 4, null) },
      { layers: [], canonicalIngredient: ing("halal", "ground beef 73/27 halal creekstone", "lb", 5, null) },
    ])
    asMock(prisma.recipe.findMany).mockResolvedValue([
      { id: "r_double", itemName: "Double Slider", ingredients: [{ quantity: 3.4, unit: "oz", canonicalIngredientId: "beef", componentRecipeId: null }] },
      { id: "r_add_tomato", itemName: "Mod: Add Tomato", ingredients: [{ quantity: 0.039, unit: "lb", canonicalIngredientId: "tomato", componentRecipeId: null }] },
      { id: "r_salad", itemName: "Side Salad", ingredients: [{ quantity: 0.1, unit: "lb", canonicalIngredientId: "tomato", componentRecipeId: null }] },
      { id: "r_halal", itemName: "Halal Meat", ingredients: [] },
    ])
    asMock(prisma.otterItemMapping.findMany).mockResolvedValue([
      { storeId: HW, otterItemName: "Signature Double", recipeId: "r_double" },
      { storeId: HW, otterItemName: "Side Salad", recipeId: "r_salad" },
    ])
    asMock(prisma.otterSubItemMapping.findMany).mockResolvedValue([
      { storeId: HW, skuId: "sku_chris", recipeId: "r_add_tomato" },
      { storeId: HW, skuId: "sku_halal", recipeId: "r_halal" },
    ])
    asMock(prisma.canonicalIngredient.findMany).mockResolvedValue([
      { id: "tomato", yieldFactor: 0.77, yieldMeasuredAt: new Date("2026-12-01T00:00:00Z"), yieldSpread: 0.08, yieldNote: null },
    ])
    lines = [
      { stockCountId: "c0", canonicalIngredientId: "tomato", qtyInRecipeUnit: 25 },
      { stockCountId: "c1", canonicalIngredientId: "tomato", qtyInRecipeUnit: 5 },
      { stockCountId: "c0", canonicalIngredientId: "halal", qtyInRecipeUnit: 10 },
      { stockCountId: "c1", canonicalIngredientId: "halal", qtyInRecipeUnit: 0 },
    ]
    bills = [bill("tomato", "2026-11-24", 75, "LB"), bill("halal", "2026-11-24", 20, "LB")]
  }

  it("enough for N picks the dish that used the most", async () => {
    tomatoWeek()
    sold = [
      { storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 1180 },
      { storeId: HW, seg: 0, canceled: false, name: "Side Salad", qty: 10 },
    ]
    addOns = [
      { storeId: HW, seg: 0, canceled: false, parentName: "Signature Double", skuId: "sku_chris", name: "Chris's Way", subHeader: null, uses: 1180 },
      { storeId: HW, seg: 0, canceled: false, parentName: "Signature Double", skuId: "sku_halal", name: "Halal Meat", subHeader: null, uses: 12 },
    ]
    const flows = await loadItemFlows(opts)
    const tomato = flows.get("tomato")!
    // 0.039 × 1,180 = 46.02 lb on Chris's Way against 1 lb of salad.
    expect(tomato.sold).toBeCloseTo(47.02, 6)
    expect(tomato.short!).toBeGreaterThan(0)
    const per = 0.039 / 0.77
    expect(tomato.enough!.dish).toBe("Chris's Way")
    expect(tomato.enough!.per).toBeCloseTo(per, 9)
    expect(tomato.enough!.n).toBe(Math.round(tomato.short! / per))
    expect(tomato.enough!.n).toBe(670)
    // A halal swap's halal beef counts toward the dish it was rung on, one slider's beef each.
    const halal = flows.get("halal")!
    expect(halal.short!).toBeGreaterThan(0)
    expect(halal.enough!.dish).toBe("Signature Double")
    expect(halal.enough!.per).toBeCloseTo(3.4 / 16, 9)
    expect(halal.enough!.n).toBe(Math.round(halal.short! / (3.4 / 16)))
  })

  it("no sales → enough null", async () => {
    tomatoWeek()
    const tomato = (await loadItemFlows(opts)).get("tomato")!
    expect(tomato.sold).toBe(0)
    expect(tomato.short!).toBeGreaterThan(0)
    expect(tomato.enough).toBeNull()
  })

  it("nothing short → enough null", async () => {
    tomatoWeek()
    lines = lines.map((l) => (l.canonicalIngredientId === "tomato" && l.stockCountId === "c1" ? { ...l, qtyInRecipeUnit: 99.5 } : l))
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Side Salad", qty: 10 }]
    const tomato = (await loadItemFlows(opts)).get("tomato")!
    expect(tomato.short!).toBeLessThanOrEqual(0)
    expect(tomato.enough).toBeNull()
  })
})

describe("moves between stores", () => {
  const GL = "s_gl"
  const move = (o: { id: string; from: string; to: string; qty: number; at: Date; ing?: string }) => ({
    id: o.id, fromStoreId: o.from, toStoreId: o.to, canonicalIngredientId: o.ing ?? "rolls", qty: o.qty,
    entered: { countItemId: "ci", parts: [{ label: "Cases", qty: o.qty / 72 }] }, occurredAt: o.at, createdAt: o.at, source: "button", createdByUser: { name: "Chris" },
  })

  it("are read once, through both stores' account, and flow into short and on hand", async () => {
    lines = [
      { stockCountId: "c0", canonicalIngredientId: "rolls", qtyInRecipeUnit: 200 },
      { stockCountId: "c1", canonicalIngredientId: "rolls", qtyInRecipeUnit: 50 },
    ]
    bills = [bill("rolls", "2026-11-24", 2)] // 144 buns
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 100 }]
    asMock(prisma.stockTransfer.findMany).mockResolvedValue([
      move({ id: "m1", from: HW, to: GL, qty: 144, at: new Date("2026-11-25T20:00:00Z") }),
      move({ id: "m2", from: GL, to: HW, qty: 72, at: new Date("2026-11-26T20:00:00Z") }),
      // Before the first inventory and at the second's minute: not this week.
      move({ id: "m3", from: HW, to: GL, qty: 72, at: new Date(OPEN.getTime() - 1) }),
      move({ id: "m4", from: HW, to: GL, qty: 72, at: CLOSE }),
    ])
    const rolls = (await loadItemFlows(opts)).get("rolls")!
    expect(asMock(prisma.stockTransfer.findMany)).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.stockTransfer.findMany).mock.calls[0][0].where).toMatchObject({ fromStore: { accountId: ACCOUNT }, toStore: { accountId: ACCOUNT } })
    expect(rolls).toMatchObject({ movedOut: 144, movedIn: 72 })
    // 200 + 144 + 72 − 144 − 50 = 222 used; 222 − 100 sold = 122 short.
    expect(rolls.used).toBe(222)
    expect(rolls.short).toBe(122)
    expect(rolls.shortDollars).toBe(61)
    // 200 + 144 + 72 − 144 − 100.
    expect(rolls.onHandNow).toBe(172)
  })

  // "Since the last inventory": put at the moment it is saved, after the last
  // finished inventory. The open stretch (on hand now, To order) takes it in;
  // the finished week before it, which counted that stock on the shelf, does not.
  it("a move since the last inventory reaches on hand now, and not the finished week's missing", async () => {
    lines = [
      { stockCountId: "c0", canonicalIngredientId: "rolls", qtyInRecipeUnit: 200 },
      { stockCountId: "c1", canonicalIngredientId: "rolls", qtyInRecipeUnit: 150 },
    ]
    asMock(prisma.stockCountLine.findMany).mockImplementation(async (args: { where: { stockCountId: { in: string[] } } }) =>
      lines.filter((l) => args.where.stockCountId.in.includes(l.stockCountId)),
    )
    bills = [bill("rolls", "2026-11-24", 2)] // 144 buns
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 100 }]
    const now = new Date(CLOSE.getTime() + 2 * 86_400_000)
    const since = move({ id: "m9", from: HW, to: GL, qty: 72, at: new Date(now.getTime() - 60_000) })
    asMock(prisma.stockTransfer.findMany).mockResolvedValue([since])
    // The finished week: 200 + 144 − 150 − 100 sold = 94 missing, as without the move.
    const week = (await loadItemFlows(opts)).get("rolls")!
    expect(week).toMatchObject({ movedOut: 0, short: 94 })
    // The open stretch from the last inventory to now: 150 on the shelf, nothing bought or sold since, the case gone.
    sold = []
    const open = (await loadItemFlows({ accountId: ACCOUNT, storeId: HW, from: TO, to: { at: now } })).get("rolls")!
    expect(open.movedOut).toBe(72)
    expect(open).toMatchObject({ start: 150, cameIn: 0, sold: 0, onHandNow: 78 })
  })

  it("never make an unknown short known", async () => {
    lines = [{ stockCountId: "c1", canonicalIngredientId: "rolls", qtyInRecipeUnit: 50 }]
    asMock(prisma.stockTransfer.findMany).mockResolvedValue([move({ id: "m1", from: GL, to: HW, qty: 144, at: new Date("2026-11-25T20:00:00Z") })])
    const rolls = (await loadItemFlows(opts)).get("rolls")!
    expect(rolls).toMatchObject({ start: null, movedIn: 144, short: null, shortDollars: null, onHandNow: null })
  })
})

describe("movesIn: a store's moves in one week", () => {
  const mk = (id: string, from: string, to: string, at: string, qty = 72) => ({
    id, fromStoreId: from, toStoreId: to, canonicalIngredientId: "rolls", qty, entered: null, occurredAt: new Date(at), createdAt: new Date(at), source: "button", createdByUser: null,
  })
  const rows = [
    mk("last", "s_hw", "s_gl", "2026-11-26T12:00:00Z"),
    mk("this", "s_hw", "s_gl", "2026-12-02T12:00:00Z", 360),
    mk("in", "s_gl", "s_hw", "2026-12-03T12:00:00Z", 24),
    mk("other", "s_gl", "s_vn", "2026-12-03T12:00:00Z"),
  ]
  const lastWeek = { from: new Date("2026-11-23T08:30:00Z"), to: new Date("2026-11-30T08:10:00Z") }
  const thisWeek = { from: new Date("2026-11-30T08:10:00Z"), to: new Date("2026-12-07T08:10:00Z") }

  it("puts a move dated last week in last week's stretch only", () => {
    const last = movesIn(rows, "s_hw", lastWeek.from, lastWeek.to).get("rolls")!
    expect(last).toMatchObject({ movedOut: 72, movedIn: 0 })
    expect(last.list.map((m) => m.id)).toEqual(["last"])
    const now = movesIn(rows, "s_hw", thisWeek.from, thisWeek.to).get("rolls")!
    expect(now).toMatchObject({ movedOut: 360, movedIn: 24 })
    expect(now.list.map((m) => [m.id, m.dir, m.otherStoreId])).toEqual([["this", "out", "s_gl"], ["in", "in", "s_gl"]])
  })

  it("leaves out moves between two other stores", () => {
    expect(movesIn(rows, "s_vn", thisWeek.from, thisWeek.to).get("rolls")).toMatchObject({ movedIn: 72, movedOut: 0 })
    expect(movesIn([rows[3]], "s_hw", thisWeek.from, thisWeek.to).size).toBe(0)
  })
})
