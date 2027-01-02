// Bought versus sold adapter — what the Summary tab loads.
//
// 1. One load, sliced: last week by default, any offered week, "last 4 weeks".
// 2. A store's week is cut at its counts, and orders are read per stretch of
//    time between week starts and counts.
// 3. Known holes are said in words; this week's count per store.
// 4. Tenancy: every read carries the account. No stores is an empty section.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    countItem: { findMany: vi.fn() },
    stockCount: { findMany: vi.fn() },
    recipe: { findMany: vi.fn() },
    otterItemMapping: { findMany: vi.fn() },
    otterSubItemMapping: { findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    otterOrder: { groupBy: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))

import { prisma } from "@/lib/prisma"
import { loadBoughtVsSold, viewOf, weekLabel, type BvsView } from "@/lib/counter/adapters/bought-vs-sold"
import { LAST_4_WEEKS } from "@/lib/counter/bought-vs-sold-words"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const ACCOUNT = "acc_1"
// Wednesday noon in Los Angeles. This count week began Monday 30 Nov, 4:00 am (12:00 UTC).
const NOW = new Date("2026-12-02T20:00:00Z")
const HW = "s_hw"
const GL = "s_gl"

type CountRow = {
  id: string; storeId: string; countedAt: Date
  countedByCrewMember: { firstName: string; lastName: string | null } | null
  countedByUser: { name: string | null } | null
  completedAt?: Date | null
  lines: Array<{ canonicalIngredientId: string; qtyInRecipeUnit: number; nativeUnit: string | null; updatedAt?: Date }>
}
let counts: CountRow[] = []
let bills: Array<{ canonicalIngredientId: string; quantity: number; unit: string | null; extendedPrice: number; unitPrice: number; invoice: { id: string; storeId: string | null; invoiceDate: Date; status: string; vendorName: string } }> = []
let sold: Array<{ storeId: string; seg: number; canceled: boolean; name: string; qty: number }> = []
let addOns: Array<{ storeId: string; seg: number; canceled: boolean; parentName: string; skuId: string | null; name: string; subHeader: string | null; uses: number }> = []
let stores = [{ id: GL, name: "Chris N Eddys - Glendale", isActive: true }, { id: HW, name: "Chris N Eddys - Hollywood", isActive: true }]
/** The boundaries the order queries were given, as ISO strings. */
let bounds: string[] = []

const ing = (id: string, name: string, recipeUnit: string, cost: number | null, perCase: number | null) => ({
  id, name, recipeUnit, costPerRecipeUnit: cost, caseUnit: "CS", recipeUnitsPerCase: perCase, innerPackUnit: null, innerPacksPerCase: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  counts = []
  bills = []
  sold = []
  addOns = []
  bounds = []
  stores = [{ id: GL, name: "Chris N Eddys - Glendale", isActive: true }, { id: HW, name: "Chris N Eddys - Hollywood", isActive: true }]
  asMock(prisma.store.findMany).mockImplementation(async () => stores)
  asMock(prisma.countItem.findMany).mockResolvedValue([
    { layers: [{ label: "Cases", qty: 72, of: "each", per: 72 }], canonicalIngredient: ing("rolls", "martins bread potato roll", "each", 0.5, 72) },
    // The same item at a second stop is still one row.
    { layers: [{ label: "Cases", qty: 72, of: "each", per: 72 }], canonicalIngredient: ing("rolls", "martins bread potato roll", "each", 0.5, 72) },
    { layers: [{ label: "Cases", qty: 80, of: "lb", per: 80 }], canonicalIngredient: ing("beef", "ground beef fine grnd", "lb", 4, null) },
    { layers: [], canonicalIngredient: ing("paper", "paper patty 5.5", "each", null, 1000) },
    // No recipe unit: not an item the page can show.
    { layers: [], canonicalIngredient: { ...ing("mystery", "mystery", "each", null, null), recipeUnit: null } },
  ])
  asMock(prisma.stockCount.findMany).mockImplementation(async () => counts)
  asMock(prisma.recipe.findMany).mockResolvedValue([
    { id: "r_double", itemName: "Double Slider", ingredients: [
      { quantity: 3.4, unit: "oz", canonicalIngredientId: "beef", componentRecipeId: null },
      { quantity: 1, unit: "each", canonicalIngredientId: "rolls", componentRecipeId: null },
    ] },
    { id: "r_nobread", itemName: "Mod: No Bread", ingredients: [] },
  ])
  asMock(prisma.otterItemMapping.findMany).mockResolvedValue([{ storeId: HW, otterItemName: "Signature Double", recipeId: "r_double" }])
  asMock(prisma.otterSubItemMapping.findMany).mockResolvedValue([{ storeId: HW, skuId: "sku_nobread", recipeId: "r_nobread" }])
  asMock(prisma.invoiceLineItem.findMany).mockImplementation(async () => bills)
  asMock(prisma.otterOrder.groupBy).mockResolvedValue([
    { storeId: HW, _min: { referenceTimeLocal: new Date("2026-01-02T21:00:00Z") } },
    { storeId: GL, _min: { referenceTimeLocal: new Date("2026-10-24T06:57:00Z") } },
  ])
  asMock(prisma.$queryRaw).mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const flat = JSON.stringify(values)
    const text = strings.join("?") + flat
    if (bounds.length === 0) {
      const dates = (flat.match(/\d{4}-\d\d-\d\dT[\d:.]+Z/g) ?? []) as string[]
      bounds = [...new Set(dates)].sort()
    }
    return text.includes("OtterOrderSubItem") ? addOns : sold
  })
})

/** Last week unless a week is named; `null` is the page's own default. */
async function load(picked: string | null = "2026-11-23"): Promise<BvsView> {
  const loaded = await loadBoughtVsSold(ACCOUNT, NOW.getTime())
  if (!loaded) throw new Error("no stores")
  return viewOf(loaded, picked ?? undefined)
}
const rowOf = (rows: BvsView["company"]["rows"], id: string) => rows.find((r) => r.ingredientId === id)!
let billNo = 0
const bill = (storeId: string | null, id: string, day: string, quantity: number, unit: string | null = "CS", status = "MATCHED") => ({
  canonicalIngredientId: id, quantity, unit, extendedPrice: 100, unitPrice: quantity ? 100 / quantity : 10,
  invoice: { id: `inv_${billNo++}`, storeId, invoiceDate: new Date(`${day}T00:00:00Z`), status, vendorName: "Sysco" },
})

describe("weeks", () => {
  it("offers this week, four before it and the four together; the four together are the default", async () => {
    const v = await load(null)
    expect(v.weeks.map((w) => w.label)).toEqual(["This week", "23–29 Nov", "16–22 Nov", "9–15 Nov", "2–8 Nov", "Last 4 weeks"])
    expect(v.week).toBe(LAST_4_WEEKS)
    expect(v.label).toBe("2–29 Nov")
    expect(v.inProgress).toBe(false)
    expect(v.company.from).toBe("2026-11-02T12:00:00.000Z")
    expect(v.company.to).toBe("2026-11-30T12:00:00.000Z")
    const week = await load("2026-11-23")
    expect(week.label).toBe("23–29 Nov")
    expect(week.company.from).toBe("2026-11-23T12:00:00.000Z")
  })

  it("one week with no inventories carries no dollar difference; the four weeks do", async () => {
    bills = [bill(HW, "rolls", "2026-11-24", 10), bill(GL, "rolls", "2026-11-24", 10)]
    sold = [{ storeId: HW, seg: 3, canceled: false, name: "Signature Double", qty: 500 }]
    const week = await load("2026-11-23")
    const w = rowOf(week.company.rows, "rolls")
    expect(w.kind).toBe("week")
    expect(w.bought?.qty).toBe(1440)
    expect(w.sold?.qty).toBe(500)
    expect(w.basis).toBeNull()
    expect(week.company.totals).toMatchObject({ checked: 0, weekOnly: 1, basisDollars: null })
    const four = await load(null)
    const f = rowOf(four.company.rows, "rolls")
    expect(f.kind).toBe("four_weeks")
    expect(f.diff?.qty).toBe(940)
    expect(four.company.totals.basisDollars).toBeCloseTo(470)
  })

  it("names a week across a month end", () => {
    expect(weekLabel(new Date("2026-11-30T12:00:00Z"), new Date("2026-12-07T12:00:00Z"))).toBe("30 Nov – 6 Dec")
  })

  it("an unknown week falls back to the four weeks; this week stops at now", async () => {
    expect((await load("1999-01-01")).week).toBe(LAST_4_WEEKS)
    const now = await load("2026-11-30")
    expect(now.inProgress).toBe(true)
    expect(now.company.to).toBe(NOW.toISOString())
    expect(now.label).toBe("30 Nov – 6 Dec, so far")
  })
})

describe("orders, sliced from one load", () => {
  it("reads orders in stretches between week starts, as the restaurant's clock", async () => {
    await load()
    // Monday 4:00 am local, written the way order times are stored; then now (noon local).
    expect(bounds).toEqual([
      "2026-11-02T04:00:00.000Z", "2026-11-09T04:00:00.000Z", "2026-11-16T04:00:00.000Z",
      "2026-11-23T04:00:00.000Z", "2026-11-30T04:00:00.000Z", "2026-12-02T12:00:00.000Z",
    ])
    expect(asMock(prisma.$queryRaw)).toHaveBeenCalledTimes(2)
  })

  it("a week is its own stretch, and four weeks are four of them", async () => {
    sold = [
      { storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 1 },
      { storeId: HW, seg: 2, canceled: false, name: "Signature Double", qty: 10 },
      { storeId: HW, seg: 3, canceled: false, name: "Signature Double", qty: 100 },
      { storeId: HW, seg: 3, canceled: true, name: "Signature Double", qty: 7 },
      { storeId: HW, seg: 4, canceled: false, name: "Signature Double", qty: 1000 },
      // Linked by the recipe's own name where no link is saved.
      { storeId: GL, seg: 3, canceled: false, name: "double slider ", qty: 5 },
      { storeId: GL, seg: 3, canceled: false, name: "Lemonade", qty: 3 },
    ]
    addOns = [{ storeId: HW, seg: 3, canceled: false, parentName: "Signature Double", skuId: "sku_nobread", name: "No Bread", subHeader: null, uses: 4 }]
    const last = await load()
    expect(rowOf(last.stores[1].rows, "rolls").sold?.qty).toBe(96)
    expect(rowOf(last.stores[0].rows, "rolls").sold?.qty).toBe(5)
    expect(rowOf(last.company.rows, "rolls").sold?.qty).toBe(101)
    expect(rowOf(last.company.rows, "beef").sold?.qty).toBeCloseTo((105 * 3.4) / 16)
    expect(last.unlinkedItems).toBe(3)
    expect(last.canceledItems).toBe(7)

    const four = await load(LAST_4_WEEKS)
    expect(four.label).toBe("2–29 Nov")
    expect(rowOf(four.stores[1].rows, "rolls").sold?.qty).toBe(1 + 10 + 96)
    const now = await load("2026-11-30")
    expect(rowOf(now.stores[1].rows, "rolls").sold?.qty).toBe(1000)
    // One load each: the week is a slice, not another read.
    expect(asMock(prisma.$queryRaw)).toHaveBeenCalledTimes(6)
  })

  it("cuts a store at its counts: orders from the first count to the second", async () => {
    const open = new Date("2026-11-23T08:30:00Z")
    const close = new Date("2026-11-30T08:10:00Z")
    counts = [
      { id: "c0", storeId: HW, countedAt: open, countedByCrewMember: null, countedByUser: { name: "Chris" }, lines: [{ canonicalIngredientId: "rolls", qtyInRecipeUnit: 200, nativeUnit: "each" }] },
      { id: "c1", storeId: HW, countedAt: close, countedByCrewMember: { firstName: "Maria", lastName: "L" }, countedByUser: { name: "Chris" }, lines: [
        { canonicalIngredientId: "rolls", qtyInRecipeUnit: 220, nativeUnit: "each" },
        { canonicalIngredientId: "beef", qtyInRecipeUnit: 10, nativeUnit: "partial" },
      ] },
    ]
    bills = [bill(HW, "rolls", "2026-11-22", 50), bill(HW, "rolls", "2026-11-24", 10), bill(HW, "rolls", "2026-11-30", 50)]
    // Stretches: [2 Nov, 9 Nov, 16 Nov, open, 23 Nov, close, 30 Nov, now].
    sold = [
      { storeId: HW, seg: 2, canceled: false, name: "Signature Double", qty: 1 },
      { storeId: HW, seg: 3, canceled: false, name: "Signature Double", qty: 20 },
      { storeId: HW, seg: 4, canceled: false, name: "Signature Double", qty: 700 },
      { storeId: HW, seg: 5, canceled: false, name: "Signature Double", qty: 9 },
    ]
    const v = await load()
    expect(bounds).toContain("2026-11-23T00:30:00.000Z")
    expect(bounds).toContain("2026-11-30T00:10:00.000Z")
    const hw = v.stores[1]
    expect(hw.cut).toBe("count")
    expect(hw.opening).toEqual({ id: "c0", at: open.toISOString(), by: "Chris" })
    expect(hw.closing?.by).toBe("Maria L")
    const rolls = rowOf(hw.rows, "rolls")
    // Sold between the counts: the 20 after the first count and the week's 700.
    expect(rolls.sold?.qty).toBe(720)
    expect(rolls.bought?.qty).toBe(720)
    expect(rolls.used?.qty).toBe(200 + 720 - 220)
    expect(rolls.gap?.qty).toBe(-20)
    expect(rolls.gap?.kitchen).toBe("−0.3 cases")
    // Beef's closing line had a box with no size: no gap, and it is said.
    expect(rowOf(hw.rows, "beef").gap).toBeNull()
    expect(v.gaps).toContainEqual({ storeId: HW, kind: "sizes", store: "Hollywood", items: ["Ground beef"], text: "Hollywood: some boxes have no size yet on 1 item." })
    // The company is Monday to Monday while Glendale has no counts.
    expect(v.company.cut).toBe("week")
    expect(rowOf(v.company.rows, "rolls").sold?.qty).toBe(709)
  })
})

describe("a late inventory, filed to the week it was for", () => {
  it("is cut where it was really done (its last line), and still filed and shown by its stamp", async () => {
    const open = new Date("2026-11-23T08:30:00Z")
    // Filed to the week ending Sun Nov 29: a minute before Mon Nov 30 4:00 am LA. Really done Mon 10:13 am LA.
    const stamp = new Date("2026-11-30T11:59:00Z")
    counts = [
      { id: "c0", storeId: HW, countedAt: open, completedAt: open, countedByCrewMember: null, countedByUser: { name: "Chris" }, lines: [{ canonicalIngredientId: "rolls", qtyInRecipeUnit: 200, nativeUnit: "each", updatedAt: open }] },
      { id: "c1", storeId: HW, countedAt: stamp, completedAt: new Date("2026-11-30T18:20:00Z"), countedByCrewMember: null, countedByUser: { name: "Chris" }, lines: [{ canonicalIngredientId: "rolls", qtyInRecipeUnit: 220, nativeUnit: "each", updatedAt: new Date("2026-11-30T18:13:00Z") }] },
    ]
    const v = await load()
    // Orders are cut at the real time (as the restaurant's clock), not at the stamp.
    expect(bounds).toContain("2026-11-30T10:13:00.000Z")
    expect(bounds).not.toContain("2026-11-30T03:59:00.000Z")
    expect(v.stores[1].closing).toEqual({ id: "c1", at: stamp.toISOString(), by: "Chris" })
  })
})

describe("what is not known", () => {
  it("bills convert through the case size; a store with none is said, never bought zero", async () => {
    bills = [bill(HW, "rolls", "2026-11-24", 10), bill(HW, "beef", "2026-11-24", 81.5, "LB"), bill(GL, "beef", "2026-11-25", 80, "LB"), bill(HW, "paper", "2026-11-24", 1), bill(HW, "rolls", "2026-11-25", 0)]
    bills[4].extendedPrice = 0
    const v = await load()
    expect(rowOf(v.stores[1].rows, "rolls").bought).toMatchObject({ qty: 720, kitchen: "10 cases", dollars: 360 })
    expect(rowOf(v.stores[0].rows, "rolls").state).toBe("no_bills")
    expect(rowOf(v.company.rows, "rolls").why).toBe("No invoices on file for Glendale, so what the company bought is not complete.")
    expect(rowOf(v.company.rows, "beef").bought?.qty).toBe(161.5)
    expect(v.gaps).toContainEqual({ storeId: GL, kind: "bills", store: "Glendale", items: ["Potato rolls"], text: "Glendale is missing invoices for 1 item." })
    // Patty paper is in no recipe: bought, with nothing sold to set it against.
    const paper = rowOf(v.stores[1].rows, "paper")
    expect(paper.state).toBe("no_recipe")
    expect(paper.bought?.dollars).toBeNull()
    expect(paper.spend).toBe(100)
  })

  it("a bill still waiting to be checked is counted in bought, rough, and counted apart", async () => {
    bills = [bill(HW, "rolls", "2026-11-24", 10), bill(HW, "rolls", "2026-11-25", 20, "CS", "REVIEW"), bill(HW, "beef", "2026-11-25", 80, "LB", "PENDING")]
    const v = await load()
    expect(rowOf(v.stores[1].rows, "rolls")).toMatchObject({ bought: { qty: 720 * 3 }, rough: true })
    expect(rowOf(v.stores[1].rows, "beef")).toMatchObject({ bought: { qty: 80 }, rough: true })
    expect(v.stores[1].unchecked).toEqual({ bills: 2, spend: 200 })
    expect(v.company).toMatchObject({ unchecked: { bills: 2, spend: 200 }, leftOut: { rejected: { bills: 0, spend: 0 } } })
  })

  it("a rejected bill is read, kept out of bought, and said on the row and in what was left out", async () => {
    bills = [bill(HW, "beef", "2026-11-19", 486.94, "LB"), bill(HW, "beef", "2026-11-19", 486.94, "LB", "REJECTED")]
    bills[1].invoice.vendorName = "Premier Meat Company"
    const v = await load(null)
    const beef = rowOf(v.stores[1].rows, "beef")
    expect(beef.bought?.qty).toBe(486.94)
    expect(beef.rejectedBills).toEqual(["Premier Meats & Crystal Bay, Nov 19"])
    expect(v.stores[1].leftOut.rejected).toEqual({ bills: 1, spend: 100 })
    // The same rule that says which bills may price an ingredient says which are bought.
    expect(asMock(prisma.invoiceLineItem.findMany).mock.calls[0][0].where.invoice.status).toBeUndefined()
  })

  it("a quantity of nothing is not a delivery; a quantity at $0 is stock, and is said", async () => {
    bills = [bill(HW, "rolls", "2026-11-10", 10), bill(HW, "rolls", "2026-11-11", 0), bill(HW, "rolls", "2026-11-12", 6)]
    bills[1].extendedPrice = 0
    bills[2].extendedPrice = 0
    const v = await load(null)
    const rolls = rowOf(v.stores[1].rows, "rolls")
    // 10 cases paid for and 6 free; the zero-quantity line is neither.
    expect(rolls.bought?.qty).toBe(16 * 72)
    expect(rolls.noCharge).toMatchObject({ qty: 6 * 72, kitchen: "6 cases" })
    expect(rolls.spend).toBe(100)
  })

  it("a $0 line that reads as a mistake makes bought unknown and names the invoice, never dropped", async () => {
    // The price per pound taken as the quantity: 5.09 at $5.09, charged nothing.
    bills = [bill(HW, "beef", "2026-11-10", 59.32, "LB"), { ...bill(HW, "beef", "2026-11-02", 5.09, "LB"), extendedPrice: 0, unitPrice: 5.09 }]
    const v = await load(null)
    const beef = rowOf(v.stores[1].rows, "beef")
    expect(beef.bought).toBeNull()
    expect(beef.state).toBe("bill_unit")
    expect(beef.why).toBe("A line on the Sysco, Nov 2 invoice can't be read as an amount, so bought is not known.")
    // A free line in a unit that will not convert is unknown too.
    bills = [bill(HW, "beef", "2026-11-10", 59.32, "LB"), { ...bill(HW, "beef", "2026-11-03", 2, "CS"), extendedPrice: 0 }]
    expect(rowOf((await load(null)).stores[1].rows, "beef").bought).toBeNull()
  })

  it("a quantity the bill's own price disproves is not believed (#432)", async () => {
    bills = [{ ...bill(HW, "beef", "2026-11-24", 5, "LB"), unitPrice: 3.65, extendedPrice: 547.5 }]
    const beef = rowOf((await load(null)).stores[1].rows, "beef")
    expect(beef.bought).toBeNull()
    expect(beef.why).toContain("can't be read as an amount")
  })

  it("four weeks carry bought and sold week by week", async () => {
    bills = [bill(HW, "rolls", "2026-11-03", 3), bill(HW, "rolls", "2026-11-24", 5), bill(GL, "rolls", "2026-11-24", 1)]
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 72 }, { storeId: HW, seg: 3, canceled: false, name: "Signature Double", qty: 144 }]
    const v = await load(null)
    expect(rowOf(v.stores[1].rows, "rolls").weekly?.said).toBe("Bought 3, 0, 0, 5 cases · sold 1, 0, 0, 2")
    expect(rowOf(v.company.rows, "rolls").weekly?.bought).toEqual([216, 0, 0, 432])
    expect(rowOf(v.company.rows, "rolls").mostly).toBe("Hollywood")
  })

  it("a bill line in a unit that will not convert makes bought unknown, and names the bill", async () => {
    bills = [bill(HW, "rolls", "2026-11-24", 10), bill(HW, "rolls", "2026-11-25", 3, "TUB")]
    const v = await load(null)
    const rolls = rowOf(v.stores[1].rows, "rolls")
    expect(rolls.bought).toBeNull()
    expect(rolls.basis).toBeNull()
    expect(rolls.why).toBe("A line on the Sysco, Nov 25 invoice can't be read as an amount, so bought is not known.")
  })

  it("keeps the halal add-ons rung per store, and takes nothing off regular beef for them", async () => {
    sold = [{ storeId: HW, seg: 3, canceled: false, name: "Signature Double", qty: 10 }]
    addOns = [
      { storeId: HW, seg: 3, canceled: false, parentName: "Signature Double", skuId: "sku_halal", name: "Halal Meat", subHeader: null, uses: 4 },
      { storeId: HW, seg: 2, canceled: false, parentName: "Signature Double", skuId: "sku_halal", name: "Halal Meat", subHeader: null, uses: 9 },
    ]
    const v = await load()
    expect(v.halalUses).toEqual([{ storeId: HW, name: "Hollywood", uses: 4 }])
    expect(rowOf(v.stores[1].rows, "beef").sold?.qty).toBeCloseTo((10 * 3.4) / 16)
  })

  it("says when a store's orders start inside the span", async () => {
    asMock(prisma.otterOrder.groupBy).mockResolvedValue([{ storeId: GL, _min: { referenceTimeLocal: new Date("2026-11-25T06:57:00Z") } }])
    const v = await load()
    expect(v.gaps).toContainEqual({ storeId: GL, kind: "orders", store: "Glendale", items: [], text: "Glendale's orders start on 25 Nov 2026, so its sold figure is short before then." })
  })

  it("says per store whether this week's count is in, and who did it", async () => {
    counts = [
      { id: "old", storeId: HW, countedAt: new Date("2026-11-28T06:39:00Z"), countedByCrewMember: null, countedByUser: { name: "Chris" }, lines: [] },
      { id: "new", storeId: GL, countedAt: new Date("2026-12-01T07:00:00Z"), countedByCrewMember: { firstName: "Ana", lastName: null }, countedByUser: { name: "Chris" }, lines: [] },
    ]
    const v = await load()
    expect(v.thisWeek).toEqual([
      { id: GL, name: "Glendale", count: { id: "new", at: "2026-12-01T07:00:00.000Z", by: "Ana" } },
      { id: HW, name: "Hollywood", count: null },
    ])
  })
})

describe("filled sauce cups, taken off the list", () => {
  const listed = (cupsOn: boolean) => [
    { active: true, layers: [], canonicalIngredient: ing("sauce", "chris & eddy's house sauce", "oz", 0.225, 256) },
    { active: cupsOn, layers: [], canonicalIngredient: ing("cups", "chris & eddy's house sauce cup 1.5 oz", "each", 0.67, 180) },
  ]
  it("a case of them came in as house sauce, and they have no row", async () => {
    asMock(prisma.countItem.findMany).mockResolvedValue(listed(false))
    bills = [bill(HW, "sauce", "2026-11-24", 2), bill(HW, "cups", "2026-11-25", 1)]
    const v = await load()
    expect(rowOf(v.stores[1].rows, "sauce").bought?.qty).toBe(2 * 256 + 180 * 1.5)
    expect(v.stores[1].rows.map((r) => r.ingredientId)).not.toContain("cups")
  })
  it("while they are on the list, each keeps its own bills", async () => {
    asMock(prisma.countItem.findMany).mockResolvedValue(listed(true))
    bills = [bill(HW, "sauce", "2026-11-24", 2), bill(HW, "cups", "2026-11-25", 1)]
    const v = await load()
    expect(rowOf(v.stores[1].rows, "sauce").bought?.qty).toBe(512)
    expect(rowOf(v.stores[1].rows, "cups").bought?.qty).toBe(180)
  })
})

describe("tenancy and empties", () => {
  it("every read carries the account", async () => {
    await load()
    expect(asMock(prisma.store.findMany).mock.calls[0][0].where).toMatchObject({ accountId: ACCOUNT })
    expect(asMock(prisma.countItem.findMany).mock.calls[0][0].where).toMatchObject({ accountId: ACCOUNT, canonicalIngredient: { accountId: ACCOUNT } })
    expect(asMock(prisma.stockCount.findMany).mock.calls[0][0].where).toMatchObject({ store: { accountId: ACCOUNT }, status: "COMPLETED" })
    expect(asMock(prisma.recipe.findMany).mock.calls[0][0].where).toEqual({ accountId: ACCOUNT })
    expect(asMock(prisma.otterItemMapping.findMany).mock.calls[0][0].where).toEqual({ store: { accountId: ACCOUNT } })
    expect(asMock(prisma.otterSubItemMapping.findMany).mock.calls[0][0].where).toEqual({ store: { accountId: ACCOUNT } })
    const billWhere = asMock(prisma.invoiceLineItem.findMany).mock.calls[0][0].where
    expect(billWhere.invoice).toMatchObject({ accountId: ACCOUNT })
    expect(billWhere.canonicalIngredientId).toEqual({ in: ["rolls", "beef", "paper"] })
    // Orders are read by the account's own store ids, and cancelled ones are marked.
    for (const call of asMock(prisma.$queryRaw).mock.calls) {
      const flat = JSON.stringify(call.slice(1))
      expect(flat).toContain(GL)
      expect(flat).toContain(HW)
      expect(flat).toContain("OFO_STATUS_CANCELED")
    }
    // Each store's first order is looked for from a week before the oldest order read, not from the beginning.
    expect(asMock(prisma.otterOrder.groupBy).mock.calls[0][0].where).toEqual({
      storeId: { in: [GL, HW] }, referenceTimeLocal: { gte: new Date("2026-10-26T04:00:00.000Z") },
    })
  })

  it("no stores is nothing to show and reads no orders", async () => {
    stores = []
    expect(await loadBoughtVsSold(ACCOUNT, NOW.getTime())).toBeNull()
    expect(asMock(prisma.$queryRaw)).not.toHaveBeenCalled()
  })
})
