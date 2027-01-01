// To order — what is left and how fast it goes, from the item flow.
//
// On hand is `loadItemFlows`' open end from the store's last finished
// inventory to now: start + came in − sold − trim − logged, where sold is
// every order line and add-on through the recipes, so an "Add Tomato" and a
// halal swap reach it. The daily rate is sold + trim a day over the same span
// or the last week, whichever is longer, from the same order read. The old
// name-based engine (the inventory context, mocked here to see nothing the
// menu names don't) reads an item the flow cannot read whole, on hand and
// rate both: never on that inventory, no bills on file, nothing sold.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

const h = vi.hoisted(() => ({ loadContext: vi.fn(), onHand: vi.fn(), rate: vi.fn(), forecast: vi.fn(), storeRows: vi.fn() }))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    stockCount: { findFirst: vi.fn(), findMany: vi.fn() },
    vendorLeadTime: { findMany: vi.fn() },
    countItem: { findMany: vi.fn() },
    notBuying: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
    stockCountLine: { findMany: vi.fn() },
    inventoryAdjustment: { findMany: vi.fn() },
    stockTransfer: { findMany: vi.fn() },
    canonicalIngredient: { findMany: vi.fn() },
    recipe: { findMany: vi.fn() },
    otterItemMapping: { findMany: vi.fn() },
    otterSubItemMapping: { findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/inventory/store-inventory-context", () => ({
  loadStoreInventoryContext: h.loadContext,
  // The store's own rows, read once a request: the flow takes its count lines and adjustments from them.
  loadStoreRows: h.storeRows,
  runningOnHandFromContext: h.onHand,
  dailyDepletionRateFromContext: h.rate,
}))
vi.mock("@/lib/inventory/forecast-depletion", () => ({ computeForecastShapedDepletion: h.forecast, readForecastRows: vi.fn(async () => []) }))
// The newest vendor per item is its own raw read (`loadLatestVendors`, #339); kept apart so `$queryRaw` here is the order read alone.
vi.mock("@/lib/inventory/latest-vendors", () => ({ loadLatestVendors: vi.fn(async () => []) }))

import { prisma } from "@/lib/prisma"
import { lastFinishedCount, loadStoreDraft } from "@/lib/counter/adapters/draft-orders"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const ACCOUNT = "acc_1"
const HW = "s_hw"
const DAY_MS = 86_400_000
// The last finished inventory: Monday 23 Nov, 12:30 am in Los Angeles. Now is seven days on.
const OPEN = new Date("2026-11-23T08:30:00Z")
const NOW = new Date(OPEN.getTime() + 7 * DAY_MS)

const ing = (id: string, name: string, recipeUnit: string, cost: number | null, perCase: number | null) => ({
  id, name, recipeUnit, costPerRecipeUnit: cost, caseUnit: "CS", recipeUnitsPerCase: perCase, innerPackUnit: null, innerPacksPerCase: null,
})
const TOMATO = ing("tomato", "imported fresh tomato bulk 5x6", "lb", 1.6, 25)
const HALAL = ing("halal", "ground beef 73/27 halal creekstone", "lb", 5, 10)
const BEEF = ing("beef", "ground beef fine grnd", "lb", 4, 10)

const bill = (id: string, day: string, quantity: number) => ({
  canonicalIngredientId: id, quantity, unit: "LB", extendedPrice: 100, unitPrice: 100 / quantity,
  invoice: { id: `inv_${id}_${day}`, storeId: HW, invoiceDate: new Date(`${day}T00:00:00Z`), status: "MATCHED", vendorName: "Sysco" },
})

type Line = { stockCountId: string; canonicalIngredientId: string; qtyInRecipeUnit: number }
let lines: Line[] = []
let bills: ReturnType<typeof bill>[] = []
let sold: Array<{ storeId: string; seg: number; canceled: boolean; name: string; qty: number }> = []
let addOns: Array<{ storeId: string; seg: number; canceled: boolean; parentName: string; skuId: string | null; name: string; subHeader: string | null; uses: number }> = []

afterEach(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(NOW)
  vi.clearAllMocks()
  lines = [
    { stockCountId: "c0", canonicalIngredientId: "tomato", qtyInRecipeUnit: 25 },
    { stockCountId: "c0", canonicalIngredientId: "halal", qtyInRecipeUnit: 10 },
  ]
  bills = [bill("tomato", "2026-11-24", 75), bill("halal", "2026-11-24", 20), bill("beef", "2026-11-24", 50)]
  sold = []
  addOns = []

  asMock(prisma.store.findMany).mockImplementation(async (args: { where: { accountId: string } }) =>
    args.where.accountId === ACCOUNT ? [{ id: HW, draftSkipCount: false }] : [],
  )
  h.storeRows.mockImplementation(async () => ({
    mappings: [],
    countLines: lines,
    deliveryLines: [],
    adjustments: [],
  }))
  // The store's newest finished inventories (`newestFinishedCounts`), newest first.
  asMock(prisma.stockCount.findMany).mockResolvedValue([{ id: "c0", countedAt: OPEN }])
  asMock(prisma.stockCount.findFirst).mockResolvedValue(null)
  asMock(prisma.vendorLeadTime.findMany).mockResolvedValue([])
  asMock(prisma.countItem.findMany).mockResolvedValue([TOMATO, HALAL, BEEF].map((i) => ({ layers: [], canonicalIngredient: i })))
  // Two reads of the account's ingredients: the draft's list, and the flow's trims (only listed items).
  asMock(prisma.canonicalIngredient.findMany).mockImplementation(async (args: { where: Record<string, unknown> }) =>
    "countItems" in args.where
      ? [{ id: "tomato", yieldFactor: 0.77, yieldMeasuredAt: new Date("2026-11-01T00:00:00Z"), yieldSpread: 0.08, yieldNote: null }]
      : [TOMATO, HALAL, BEEF],
  )
  asMock(prisma.recipe.findMany).mockResolvedValue([
    { id: "r_double", itemName: "Double Slider", ingredients: [{ quantity: 3.4, unit: "oz", canonicalIngredientId: "beef", componentRecipeId: null }] },
    { id: "r_salad", itemName: "Side Salad", ingredients: [{ quantity: 0.1, unit: "lb", canonicalIngredientId: "tomato", componentRecipeId: null }] },
    { id: "r_add_tomato", itemName: "Mod: Add Tomato", ingredients: [{ quantity: 0.039, unit: "lb", canonicalIngredientId: "tomato", componentRecipeId: null }] },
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
  // The flow's bills carry a date window; the draft's vendor lookup does not.
  asMock(prisma.invoiceLineItem.findMany).mockImplementation(async (args: { where: { invoice: Record<string, unknown> } }) =>
    "invoiceDate" in args.where.invoice ? bills : [],
  )
  asMock(prisma.stockCountLine.findMany).mockImplementation(async (args: { where: { stockCountId?: { in: string[] } } }) =>
    lines.filter((l) => args.where.stockCountId?.in.includes(l.stockCountId)),
  )
  asMock(prisma.inventoryAdjustment.findMany).mockResolvedValue([])
  asMock(prisma.stockTransfer.findMany).mockResolvedValue([])
  asMock(prisma.$queryRaw).mockImplementation(async (strings: TemplateStringsArray) =>
    strings.join("?").includes("OtterOrderSubItem") ? addOns : sold,
  )

  // The name-based engine: it sees no use of anything here (no "Add Tomato",
  // no halal swap) and rolls the count forward untouched.
  h.loadContext.mockResolvedValue({ sales: [], lastCountByIngredient: new Map() })
  h.rate.mockReturnValue({ ratePerDay: 0 })
  h.onHand.mockReturnValue({ baseAt: null, baseQty: 0, onHand: 0, partial: false })
  h.forecast.mockResolvedValue(new Map())
})

const draft = () => loadStoreDraft(ACCOUNT, HW, 4)
const stockOf = async (id: string) => (await draft()).stock.find((r) => r.id === id)

describe("To order · on hand from the item flow", () => {
  it("tomato on hand subtracts trim", async () => {
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Side Salad", qty: 100 }]
    const d = await draft()
    // 10 lb sold, trimmed at 0.77 measured: 10 × (1/0.77 − 1) lb more came off the shelf.
    const trim = 10 * (1 / 0.77 - 1)
    const left = 25 + 75 - 10 - trim
    expect(d.reads.get("tomato")!.onHand).toBeCloseTo(left, 9)
    expect(d.reads.get("tomato")!.countedAt).toEqual(OPEN)
    const row = d.stock.find((r) => r.id === "tomato")!
    expect(row.onHand).toBe("87 lb")
    // The rate is sold + trim over the seven days since the inventory.
    expect(row.perDay).toBe(`${Math.round(((10 + trim) / 7) * 10) / 10} lb`)
    expect(row.daysLeft).toBeCloseTo(left / ((10 + trim) / 7), 6)
    expect(row.counted).toBe("Inventory done 7 days ago")
  })

  it("Add Tomato on Chris's Way reduces tomato on hand", async () => {
    sold = [
      { storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 1180 },
      { storeId: HW, seg: 0, canceled: false, name: "Side Salad", qty: 100 },
    ]
    const without = (await draft()).reads.get("tomato")!.onHand!
    addOns = [{ storeId: HW, seg: 0, canceled: false, parentName: "Signature Double", skuId: "sku_chris", name: "Chris's Way", subHeader: null, uses: 1180 }]
    const withTomato = (await draft()).reads.get("tomato")!.onHand!
    // 0.039 lb a burger on the plate, 0.039 ÷ 0.77 off the shelf.
    expect(without - withTomato).toBeCloseTo((1180 * 0.039) / 0.77, 6)
    const row = (await stockOf("tomato"))!
    expect(row.status).not.toBe("unknown")
    expect(row.daysLeft).toBeCloseTo(withTomato / ((1180 * 0.039 + 10) / 0.77 / 7), 6)
  })

  it("drafts nothing for an item the store is not buying for now, and still reads what is left (#582)", async () => {
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Side Salad", qty: 100 }]
    expect(await stockOf("tomato")).toBeDefined()
    vi.mocked(prisma.notBuying.findMany).mockResolvedValue([{ storeId: HW, canonicalIngredientId: "tomato", canonicalIngredient: { name: TOMATO.name } }] as never)
    const d = await draft()
    vi.mocked(prisma.notBuying.findMany).mockResolvedValue([])
    expect(d.stock.some((r) => r.id === "tomato")).toBe(false)
    expect(d.reads.get("tomato")?.onHand).not.toBeNull()
  })

  it("halal beef gets days left from halal sales", async () => {
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 200 }]
    addOns = [{ storeId: HW, seg: 0, canceled: false, parentName: "Signature Double", skuId: "sku_halal", name: "Halal Meat", subHeader: null, uses: 120 }]
    const row = await stockOf("halal")
    // 120 sliders' beef moved to halal: 120 × 3.4 oz = 25.5 lb in seven days.
    const halalSold = (120 * 3.4) / 16
    const left = 10 + 20 - halalSold
    expect(row).toBeDefined()
    expect(row!.onHand).toBe("4.5 lb")
    expect(row!.daysLeft).toBeCloseTo(left / (halalSold / 7), 6)
    expect(row!.status).not.toBe("unknown")
    // And it is on the order, worked out from that rate.
    const d = await draft()
    const line = d.vendors.flatMap((v) => v.rows).find((r) => r.id === "halal")!
    expect(line.urgent).toBe(true)
    expect(line.orderQty).toBeGreaterThan(0)
  })

  it("an item never on a finished inventory stays never entered", async () => {
    // Beef sells, but the inventory has no line for it: the flow has no start.
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 200 }]
    h.rate.mockImplementation((_ctx: unknown, i: { id: string }) => ({ ratePerDay: i.id === "beef" ? 3 : 0 }))
    const d = await draft()
    expect(d.notCountedIds).toContain("beef")
    expect(d.reads.get("beef")).toEqual({ onHand: null, countedAt: null, vendor: null, perDay: null })
    const row = d.stock.find((r) => r.id === "beef")!
    expect(row).toMatchObject({ onHand: "—", status: "unknown", counted: "Never on an inventory" })
    // The old engine reads it whole, rate included, as before.
    expect(row.perDay).toBe("3 lb")
    expect(d.vendors.flatMap((v) => v.rows).some((r) => r.id === "beef")).toBe(false)
  })

  it("an item the flow cannot read keeps the old engine's on hand and rate, never a mix", async () => {
    // No bill on file for halal: came in is unknown, so on hand now is too.
    bills = bills.filter((b) => b.canonicalIngredientId !== "halal")
    h.onHand.mockImplementation((_ctx: unknown, i: { id: string }) =>
      i.id === "halal" ? { baseAt: OPEN, baseQty: 10, onHand: 6, partial: false } : { baseAt: null, baseQty: 0, onHand: 0, partial: false },
    )
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 200 }]
    addOns = [{ storeId: HW, seg: 0, canceled: false, parentName: "Signature Double", skuId: "sku_halal", name: "Halal Meat", subHeader: null, uses: 120 }]
    h.rate.mockImplementation((_ctx: unknown, i: { id: string }) => ({ ratePerDay: i.id === "halal" ? 2 : 0 }))
    const d = await draft()
    expect(d.reads.get("halal")!.onHand).toBe(6)
    const row = d.stock.find((r) => r.id === "halal")!
    // The flow's halal sales (25.5 lb a week) are not mixed in: the old engine's 2 lb a day is.
    expect(row).toMatchObject({ onHand: "6 lb", perDay: "2 lb", daysLeft: 3 })
  })

  it("an item with nothing sold in the span keeps the old engine, and stays on the draft", async () => {
    // Tomato is counted and billed but sold nothing this week; the old engine's forecast still uses it.
    h.rate.mockImplementation((_ctx: unknown, i: { id: string }) => ({ ratePerDay: i.id === "tomato" ? 2 : 0 }))
    h.onHand.mockImplementation((_ctx: unknown, i: { id: string }) =>
      i.id === "tomato" ? { baseAt: OPEN, baseQty: 25, onHand: 100, partial: false } : { baseAt: null, baseQty: 0, onHand: 0, partial: false },
    )
    const row = (await stockOf("tomato"))!
    expect(row).toMatchObject({ onHand: "100 lb", perDay: "2 lb", status: "ok" })
  })

  it("reads the flow from the store's last finished inventory, in the account", async () => {
    sold = [
      { storeId: HW, seg: 0, canceled: false, name: "Signature Double", qty: 200 },
      { storeId: HW, seg: 0, canceled: false, name: "Side Salad", qty: 100 },
    ]
    addOns = [{ storeId: HW, seg: 0, canceled: false, parentName: "Signature Double", skuId: "sku_halal", name: "Halal Meat", subHeader: null, uses: 120 }]
    await draft()
    const args = asMock(prisma.stockCount.findMany).mock.calls[0][0]
    expect(args).toMatchObject({ where: { storeId: HW, store: { accountId: ACCOUNT }, status: "COMPLETED" }, orderBy: { countedAt: "desc" }, take: 2 })
    // The newest finished inventory is at or before now: no second look.
    expect(asMock(prisma.stockCount.findFirst)).not.toHaveBeenCalled()
    // The forecast is only asked about items the flow cannot rate.
    const asked = h.forecast.mock.calls.flatMap((c) => c[0].ingredientIds as string[])
    expect(asked).not.toContain("tomato")
    expect(asked).not.toContain("halal")
  })

  it("an inventory finished hours ago: on hand from it, the rate from the week before", async () => {
    const LATEST = new Date(NOW.getTime() - 5 * 3_600_000)
    asMock(prisma.stockCount.findMany).mockResolvedValue([{ id: "c1", countedAt: LATEST }, { id: "c0", countedAt: OPEN }])
    lines.push({ stockCountId: "c1", canonicalIngredientId: "tomato", qtyInRecipeUnit: 50 })
    // The orders come back in two stretches: seg 0 is the week before the
    // inventory (100 salads), seg 1 since it (nothing yet).
    sold = [{ storeId: HW, seg: 0, canceled: false, name: "Side Salad", qty: 100 }]
    const d = await draft()
    // One order read, cut at a week ago, the inventory and now; one flow,
    // whose count lines are the store's own, read once for the old engine too.
    expect(asMock(prisma.$queryRaw)).toHaveBeenCalledTimes(2)
    expect(asMock(prisma.stockCountLine.findMany)).not.toHaveBeenCalled()
    expect(h.storeRows).toHaveBeenCalledWith(ACCOUNT, HW)
    expect(d.reads.get("tomato")).toEqual({ onHand: 50, countedAt: LATEST, vendor: null, perDay: expect.closeTo(1.86, 1) })
    const row = d.stock.find((r) => r.id === "tomato")!
    const rate = (10 + 10 * (1 / 0.77 - 1)) / 7
    expect(row.daysLeft).toBeCloseTo(50 / rate, 6)
    expect(row.perDay).toBe(`${Math.round(rate * 10) / 10} lb`)
  })

  it("with no finished inventory at all, the old engine drafts as before", async () => {
    asMock(prisma.stockCount.findMany).mockResolvedValue([])
    h.rate.mockImplementation((_ctx: unknown, i: { id: string }) => ({ ratePerDay: i.id === "beef" ? 3 : 0 }))
    const d = await draft()
    expect(asMock(prisma.stockCountLine.findMany)).not.toHaveBeenCalled()
    expect(d.notCountedIds).toEqual(["beef"])
    expect(d.stock.find((r) => r.id === "beef")!.perDay).toBe("3 lb")
  })
})

describe("To order · which finished inventory the flow starts from", () => {
  const DAY = 86_400_000
  const skipOn = () =>
    asMock(prisma.store.findMany).mockImplementation(async (args: { where: { accountId: string } }) =>
      args.where.accountId === ACCOUNT ? [{ id: HW, draftSkipCount: true }] : [],
    )

  it("skip on: the newer of the store's two inventories before the last week, with no second read", async () => {
    skipOn()
    const OLD = new Date(NOW.getTime() - 9 * DAY)
    asMock(prisma.stockCount.findMany).mockResolvedValue([{ id: "c1", countedAt: new Date(NOW.getTime() - 2 * DAY) }, { id: "c0", countedAt: OLD }])
    await draft()
    expect(asMock(prisma.stockCount.findFirst)).not.toHaveBeenCalled()
    // The flow starts from c0, the inventory before the skipped week.
    const before = new Date(NOW.getTime() - 7 * DAY)
    expect(await lastFinishedCount(ACCOUNT, HW, before, NOW)).toEqual({ id: "c0", countedAt: OLD, flowAt: OLD })
    expect(await lastFinishedCount(ACCOUNT, HW, null, NOW)).toEqual({ id: "c1", countedAt: new Date(NOW.getTime() - 2 * DAY), flowAt: new Date(NOW.getTime() - 2 * DAY) })
  })

  it("starts a late inventory's flow where it was really done, not at its filing stamp", async () => {
    // Filed to the week ending Sun Dec 13 (3:59 am Mon Dec 14 LA), its last line saved Mon 10:13 am LA.
    const stamp = new Date("2026-12-14T11:59:00Z")
    asMock(prisma.stockCount.findMany).mockResolvedValue([
      { id: "late", countedAt: stamp, completedAt: new Date("2026-12-14T18:20:00Z"), lines: [{ updatedAt: new Date("2026-12-14T18:13:00Z") }] },
      { id: "c0", countedAt: new Date("2026-12-07T05:00:00Z"), completedAt: new Date("2026-12-07T05:00:00Z"), lines: [] },
    ])
    expect(await lastFinishedCount(ACCOUNT, HW, null, new Date("2026-12-17T18:00:00Z"))).toEqual({ id: "late", countedAt: stamp, flowAt: new Date("2026-12-14T18:13:00Z") })
  })

  it("skip on and both newest inventories inside the last week: asks the store alone, as it always did", async () => {
    skipOn()
    asMock(prisma.stockCount.findMany).mockResolvedValue([
      { id: "c2", countedAt: new Date(NOW.getTime() - 1 * DAY) },
      { id: "c1", countedAt: new Date(NOW.getTime() - 3 * DAY) },
    ])
    asMock(prisma.stockCount.findFirst).mockResolvedValue({ id: "c0", countedAt: OPEN })
    await draft()
    const where = asMock(prisma.stockCount.findFirst).mock.calls[0][0].where
    expect(where).toMatchObject({ storeId: HW, store: { accountId: ACCOUNT }, status: "COMPLETED", countedAt: { lt: new Date(NOW.getTime() - 7 * DAY) } })
  })

  it("skip on with a single finished inventory inside the last week: none before it, no second read", async () => {
    skipOn()
    asMock(prisma.stockCount.findMany).mockResolvedValue([{ id: "c2", countedAt: new Date(NOW.getTime() - 1 * DAY) }])
    await draft()
    expect(asMock(prisma.stockCount.findFirst)).not.toHaveBeenCalled()
  })
})
