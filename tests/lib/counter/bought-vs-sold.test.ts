// Bought versus sold: the arithmetic.
//
// 1. What one sale uses: recipes flattened through sub-recipes, in each
//    item's own unit.
// 2. What the orders needed: add-ons, the delivery-pack rule, removals, the
//    halal swap, cancelled orders, and what has no recipe.
// 3. One row: used = opening + bought − closing, gap = used − sold, and every
//    way that can be unknown, said in words.
// 4. A week: a store cut at the minute of its counts, a store without them,
//    and the company as the stores added up.

import { describe, expect, it } from "vitest"
import {
  buildSpan, buildUseBook, bucketKey, countDay, expectedUse, figureRow, kitchenQty, rankRows, totalsOf,
  type BillLine, type CountMark, type ItemInfo, type RecipeBook, type SoldAddOnRow, type SoldItemRow, type Use,
} from "@/lib/counter/bought-vs-sold"
import type { Layer } from "@/lib/counter/count-layers"
import { summarySentence } from "@/lib/counter/bought-vs-sold-words"

const TOPPINGS = "Add Toppings (Meat & Cheese Base)"
const FRIES_UP = "Upgrade Your Fries"

const layer = (label: string, per: number, extra: Partial<Layer> = {}): Layer => ({ label, qty: per, of: "x", per, ...extra })

const ITEMS: ItemInfo[] = [
  { ingredientId: "beef", rawName: "ground beef fine grnd 73/27", name: "Ground beef", unit: "lb", cost: 4, layers: [layer("Cases", 80), layer("Trays", 20)] },
  { ingredientId: "halal", rawName: "ground beef 73/27 halal", name: "Halal ground beef", unit: "lb", cost: 5, layers: [layer("Cases", 80)] },
  { ingredientId: "rolls", rawName: "martins bread potato roll", name: "Potato rolls", unit: "each", cost: 0.5, layers: [layer("Cases", 72), layer("Bags", 8)] },
  { ingredientId: "cheese", rawName: "american cheese yellow 160", name: "American cheese", unit: "each", cost: 0.1, layers: [layer("Cases", 0, { unsized: true }), layer("Sleeves", 160)] },
  { ingredientId: "fries", rawName: "lamb potato fry", name: "Fries", unit: "lb", cost: 1, layers: [layer("Cases", 27), layer("Bags", 4.5)] },
  { ingredientId: "sauce", rawName: "house sauce", name: "House sauce", unit: "oz", cost: 0.2, layers: [layer("Bags", 64)] },
  { ingredientId: "paper", rawName: "paper patty", name: "Patty paper", unit: "each", cost: null, layers: [layer("Boxes", 1000)] },
]

const ing = (id: string, quantity: number, unit: string) => ({ quantity, unit, canonicalIngredientId: id, componentRecipeId: null })
const sub = (id: string, quantity: number) => ({ quantity, unit: "serving", canonicalIngredientId: null, componentRecipeId: id })

const RECIPES: RecipeBook = new Map([
  ["single", { name: "Single Slider", lines: [ing("beef", 1.7, "oz"), ing("rolls", 1, "each"), ing("cheese", 1, "each")] }],
  ["double", { name: "Double Slider", lines: [ing("beef", 3.4, "oz"), ing("rolls", 1, "each"), ing("cheese", 2, "each")] }],
  ["fries", { name: "Straight Cut Fries", lines: [ing("fries", 0.5, "lb"), ing("not-tracked", 1, "each")] }],
  ["combo2", { name: "2 Slider Combo", lines: [sub("fries", 1), sub("double", 2)] }],
  ["triplepack", { name: "The Triple Pack", lines: [sub("fries", 1), sub("double", 3)] }],
  ["family", { name: "The Family Box", lines: [sub("combo2", 2)] }],
  ["m-sauce", { name: "Mod: Add Sauce", lines: [ing("sauce", 0.5, "oz")] }],
  ["m-loaded", { name: "Loaded", lines: [ing("cheese", 2, "each"), ing("sauce", 3.6, "oz")] }],
  ["m-nocheese", { name: "Mod: Remove Cheese", lines: [] }],
  ["m-nobread", { name: "Mod: No Bread", lines: [] }],
  ["m-halal", { name: "Mod: Make Halal", lines: [] }],
  ["m-crispy", { name: "Mod: Extra Crispy", lines: [] }],
])

const book = () => buildUseBook(RECIPES, ITEMS)
const units = new Map(ITEMS.map((i) => [i.ingredientId, i.unit]))
const ITEM_LINKS: Record<string, string> = {
  "Single Slider": "single", "Double Slider": "double", "2 Slider Combo": "combo2", "2 Sliders and Fries": "combo2",
  "The Triple Pack": "triplepack", "The Family Box": "family", Fries: "fries",
}
const ADDON_LINKS: Record<string, string> = {
  sauce: "m-sauce", loaded: "m-loaded", nocheese: "m-nocheese", nobread: "m-nobread", halal: "m-halal", crispy: "m-crispy",
}

const item = (name: string, qty: number, extra: Partial<SoldItemRow> = {}): SoldItemRow => ({ storeId: "s1", seg: 0, canceled: false, name, qty, ...extra })
const addOn = (parentName: string, skuId: string | null, name: string, uses: number, extra: Partial<SoldAddOnRow> = {}): SoldAddOnRow => ({
  storeId: "s1", seg: 0, canceled: false, parentName, skuId, name, subHeader: TOPPINGS, uses, ...extra,
})

function expected(items: SoldItemRow[], addOns: SoldAddOnRow[] = []) {
  return expectedUse({
    items, addOns, book: book(), units,
    itemRecipe: (_s, name) => ITEM_LINKS[name],
    addOnRecipe: (_s, sku) => ADDON_LINKS[sku],
  })
}
const useOf = (e: ReturnType<typeof expected>, seg = 0, store = "s1"): Use => e.use.get(bucketKey(store, seg)) ?? new Map()

describe("what one sale uses", () => {
  it("flattens sub-recipes and keeps each item in its own unit", () => {
    const b = book()
    // 2 doubles at 3.4 oz each is 6.8 oz, kept as pounds.
    expect(b.full("combo2").get("beef")).toBeCloseTo(6.8 / 16)
    expect(b.full("combo2").get("rolls")).toBe(2)
    expect(b.full("combo2").get("fries")).toBe(0.5)
    // A Family Box is two 2 Slider Combos.
    expect(b.full("family").get("rolls")).toBe(4)
    expect(b.full("family").get("fries")).toBe(1)
    // Nothing is kept for an ingredient that is not on the count list.
    expect(b.full("fries").has("not-tracked")).toBe(false)
  })

  it("knows which items no recipe reaches", () => {
    const b = book()
    expect(b.reached.has("beef")).toBe(true)
    // Halal beef is in no recipe; the swap reaches it.
    expect(b.reached.has("halal")).toBe(true)
    expect(b.reached.has("paper")).toBe(false)
  })

  it("a recipe that contains itself does not hang", () => {
    const loop: RecipeBook = new Map([["a", { name: "A", lines: [ing("rolls", 1, "each"), sub("a", 1)] }]])
    expect(buildUseBook(loop, ITEMS).full("a").get("rolls")).toBe(1)
  })
})

describe("what the orders needed", () => {
  it("multiplies a recipe by the units sold", () => {
    const u = useOf(expected([item("Double Slider", 10), item("Fries", 4)]))
    expect(u.get("rolls")).toBe(10)
    expect(u.get("cheese")).toBe(20)
    expect(u.get("beef")).toBeCloseTo((10 * 3.4) / 16)
    expect(u.get("fries")).toBe(2)
  })

  it("adds an add-on's own recipe", () => {
    const u = useOf(expected([item("Double Slider", 1)], [addOn("Double Slider", "sauce", "Add Sauce", 3)]))
    expect(u.get("sauce")).toBeCloseTo(1.5)
  })

  it("counts a topping on a delivery pack once per slider", () => {
    // One "Add Sauce" line on a Triple Pack is sauce on three sliders.
    const u = useOf(expected([], [addOn("The Triple Pack", "sauce", "Add Sauce", 1)]))
    expect(u.get("sauce")).toBeCloseTo(1.5)
    // The in-store combo rings it per slider already, so it is not multiplied.
    const store = useOf(expected([], [addOn("2 Slider Combo", "sauce", "Add Sauce", 1)]))
    expect(store.get("sauce")).toBeCloseTo(0.5)
  })

  it("counts a fries upgrade once per fries, which is two on the Family Box", () => {
    const one = useOf(expected([], [addOn("The Triple Pack", "loaded", "Loaded", 1, { subHeader: FRIES_UP })]))
    expect(one.get("cheese")).toBe(2)
    const two = useOf(expected([], [addOn("The Family Box", "loaded", "Loaded", 1, { subHeader: FRIES_UP })]))
    expect(two.get("cheese")).toBe(4)
    expect(two.get("sauce")).toBeCloseTo(7.2)
  })

  it("a removal takes the item's own amount off", () => {
    const u = useOf(expected([item("Double Slider", 5)], [addOn("Double Slider", "nocheese", "Remove Cheese", 2)]))
    // 5 doubles use 10 slices; two of them sold without their 2.
    expect(u.get("cheese")).toBe(6)
    expect(u.get("rolls")).toBe(5)
  })

  it("a removal on a combo is one slider's worth, and on a pack one per slider", () => {
    const combo = useOf(expected([item("2 Slider Combo", 1)], [addOn("2 Slider Combo", "nocheese", "Remove Cheese", 1)]))
    expect(combo.get("cheese")).toBe(2)
    const pack = useOf(expected([item("2 Sliders and Fries", 1)], [addOn("2 Sliders and Fries", "nocheese", "Remove Cheese", 1)]))
    expect(pack.get("cheese")).toBe(0)
    const bread = useOf(expected([item("Single Slider", 3)], [addOn("Single Slider", "nobread", "No Bread", 1, { subHeader: null })]))
    expect(bread.get("rolls")).toBe(2)
  })

  it("make it halal moves one slider's beef to halal beef", () => {
    const u = useOf(expected([item("Double Slider", 4)], [addOn("Double Slider", "halal", "Make it Halal", 1)]))
    expect(u.get("beef")).toBeCloseTo((3 * 3.4) / 16)
    expect(u.get("halal")).toBeCloseTo(3.4 / 16)
  })

  it("an add-on with an empty recipe uses nothing and is not unlinked", () => {
    const e = expected([item("Fries", 1)], [addOn("Fries", "crispy", "Extra Crispy", 1, { subHeader: null })])
    expect(useOf(e).get("fries")).toBe(0.5)
    expect(e.unlinkedAddOns).toBe(0)
  })

  it("a cancelled order uses no food", () => {
    const e = expected(
      [item("Double Slider", 3), item("Double Slider", 2, { canceled: true })],
      [addOn("Double Slider", "sauce", "Add Sauce", 2, { canceled: true })],
    )
    expect(useOf(e).get("rolls")).toBe(3)
    expect(useOf(e).has("sauce")).toBe(false)
    expect(e.canceledItems).toBe(2)
  })

  it("counts what has no recipe instead of guessing", () => {
    const e = expected([item("Mystery Burger", 2)], [addOn("Double Slider", "unknown-sku", "Halal Meat", 1), addOn("Double Slider", null, "No sku", 1)])
    expect(e.unlinkedItems).toBe(2)
    expect(e.unlinkedAddOns).toBe(2)
    expect(useOf(e).size).toBe(0)
  })

  it("keeps stores and stretches of time apart", () => {
    const e = expected([item("Single Slider", 1), item("Single Slider", 2, { seg: 1 }), item("Single Slider", 4, { storeId: "s2" })])
    expect(useOf(e, 0).get("rolls")).toBe(1)
    expect(useOf(e, 1).get("rolls")).toBe(2)
    expect(useOf(e, 0, "s2").get("rolls")).toBe(4)
  })
})

describe("kitchen units", () => {
  const rolls = ITEMS[2].layers
  it("uses the biggest box it fills, else the smallest with a size", () => {
    expect(kitchenQty(3600, rolls, "each")).toBe("50 cases")
    expect(kitchenQty(72, rolls, "each")).toBe("1 case")
    expect(kitchenQty(40, rolls, "each")).toBe("5 bags")
    expect(kitchenQty(2, rolls, "each")).toBe("0.3 bags")
    expect(kitchenQty(-144, rolls, "each")).toBe("−2 cases")
  })
  it("skips a box with no size", () => {
    expect(kitchenQty(320, ITEMS[3].layers, "each")).toBe("2 sleeves")
  })
  it("falls back to the recipe unit only when no box has a size, and reads ounces as pounds", () => {
    expect(kitchenQty(30, [layer("Buckets", 0, { unsized: true })], "chip")).toBe("30 chip")
    expect(kitchenQty(32, [], "oz")).toBe("2 lb")
  })
})

describe("one row", () => {
  const beef = ITEMS[0]
  const on = (qty: number) => ({ onFile: true, qty, spend: qty * 4, skippedLines: 0 })
  const counted = (qty: number) => ({ kind: "counted" as const, qty })

  it("used is opening plus bought minus closing, and the gap is used minus sold", () => {
    const r = figureRow({ item: beef, hasRecipe: true, bought: on(400), sold: 380, opening: counted(100), closing: counted(90) })
    expect(r.state).toBe("compared")
    expect(r.why).toBeNull()
    expect(r.used?.qty).toBe(410)
    expect(r.gap?.qty).toBe(30)
    expect(r.gap?.dollars).toBe(120)
    expect(r.diff?.qty).toBe(20)
    expect(r.basis).toBe(r.gap)
    expect(r.gap?.kitchen).toBe("1.5 trays")
  })

  it("with no count before, there is no used and no gap, only bought minus sold", () => {
    const r = figureRow({ item: beef, hasRecipe: true, bought: on(400), sold: 380, opening: { kind: "no_count" }, closing: counted(90) })
    expect(r.state).toBe("needs_counts")
    expect(r.used).toBeNull()
    expect(r.gap).toBeNull()
    expect(r.why).toBe("Needs two counts: the count the week before is missing.")
    expect(r.basis?.qty).toBe(20)
  })

  it("says which count is missing, and when a box had no size", () => {
    const closing = figureRow({ item: beef, hasRecipe: true, bought: on(1), sold: 1, opening: counted(1), closing: { kind: "no_count" } })
    expect(closing.why).toBe("Needs two counts: this week's count is missing.")
    const off = figureRow({ item: beef, hasRecipe: true, bought: on(1), sold: 1, opening: counted(1), closing: { kind: "not_counted" } })
    expect(off.why).toBe("Needs two counts: it was not on this week's count.")
    const unsized = figureRow({ item: beef, hasRecipe: true, bought: on(1), sold: 1, opening: { kind: "unsized" }, closing: counted(1) })
    expect(unsized.why).toBe("Part of the shelf has no size yet, so the count the week before is not the whole shelf.")
    expect(unsized.gap).toBeNull()
  })

  it("no bills on file is not bought zero", () => {
    const r = figureRow({ item: beef, hasRecipe: true, bought: { onFile: false, qty: 0, spend: 0, skippedLines: 0 }, sold: 380, opening: counted(100), closing: counted(90) })
    expect(r.state).toBe("no_bills")
    expect(r.bought).toBeNull()
    expect(r.used).toBeNull()
    expect(r.basis).toBeNull()
    expect(r.sold?.qty).toBe(380)
  })

  it("an item no recipe uses has no sold figure", () => {
    const r = figureRow({ item: ITEMS[6], hasRecipe: false, bought: { onFile: true, qty: 1000, spend: 60, skippedLines: 0 }, sold: 0, opening: counted(1), closing: counted(1) })
    expect(r.state).toBe("no_recipe")
    expect(r.sold).toBeNull()
    expect(r.gap).toBeNull()
    // No price: an amount, never $0.
    expect(r.bought?.dollars).toBeNull()
    expect(r.spend).toBe(60)
  })

  it("totals add up over the rows that have a figure and a price", () => {
    const a = figureRow({ item: beef, hasRecipe: true, bought: on(400), sold: 380, opening: counted(100), closing: counted(90) })
    const b = figureRow({ item: ITEMS[2], hasRecipe: true, bought: { onFile: true, qty: 720, spend: 360, skippedLines: 0 }, sold: 800, opening: { kind: "no_count" }, closing: { kind: "no_count" } })
    const c = figureRow({ item: ITEMS[4], hasRecipe: true, bought: { onFile: false, qty: 0, spend: 0, skippedLines: 0 }, sold: 50, opening: { kind: "no_count" }, closing: { kind: "no_count" } })
    const t = totalsOf([a, b, c])
    expect(t).toMatchObject({ items: 3, checked: 2, compared: 1, noBills: 1, noRecipe: 0, unpriced: 0 })
    // Beef: used 410 lb at $4. Rolls: bought 720 at $0.50.
    expect(t.boughtDollars).toBeCloseTo(410 * 4 + 360)
    expect(t.soldDollars).toBeCloseTo(380 * 4 + 400)
    expect(t.basisDollars).toBeCloseTo(t.boughtDollars! - t.soldDollars!)
    expect(totalsOf([c]).basisDollars).toBeNull()
  })

  it("ranks by dollars either way, then what cannot be checked", () => {
    const small = figureRow({ item: beef, hasRecipe: true, bought: on(10), sold: 9, opening: { kind: "no_count" }, closing: { kind: "no_count" } })
    const bigUnder = figureRow({ item: ITEMS[2], hasRecipe: true, bought: { onFile: true, qty: 0, spend: 0, skippedLines: 0 }, sold: 800, opening: { kind: "no_count" }, closing: { kind: "no_count" } })
    const none = figureRow({ item: ITEMS[4], hasRecipe: true, bought: { onFile: false, qty: 0, spend: 0, skippedLines: 0 }, sold: 50, opening: { kind: "no_count" }, closing: { kind: "no_count" } })
    expect(rankRows([none, small, bigUnder]).map((r) => r.ingredientId)).toEqual(["rolls", "beef", "fries"])
  })
})

describe("a week", () => {
  // Monday 4:00 am in Los Angeles (PST) is 12:00 UTC.
  const BEFORE = new Date("2026-11-16T12:00:00Z")
  const FROM = new Date("2026-11-23T12:00:00Z")
  const TO = new Date("2026-11-30T12:00:00Z")
  const NOW = new Date("2026-12-02T20:00:00Z")
  // Counted after close: 12:30 am Monday belongs to Sunday.
  const OPEN_AT = new Date("2026-11-23T08:30:00Z")
  const CLOSE_AT = new Date("2026-11-30T08:10:00Z")
  const STORES = [{ id: "s1", name: "Hollywood" }, { id: "s2", name: "Glendale" }]
  const items = [ITEMS[0], ITEMS[2]]

  const count = (id: string, storeId: string, at: Date, lines: Record<string, number | "unsized">): CountMark => ({
    id, storeId, at, by: "Maria",
    lines: new Map(Object.entries(lines).map(([k, v]) => [k, v === "unsized" ? { qty: 0, whole: false } : { qty: v, whole: true }])),
  })
  const bill = (storeId: string | null, ingredientId: string, day: string, qty: number | null): BillLine => ({ storeId, ingredientId, day, qty, spend: 10 })

  function span(input: { counts: CountMark[]; bills: BillLine[]; now?: Date; to?: Date }) {
    const calls: Array<{ storeId: string; from: string; to: string }> = []
    const out = buildSpan({
      items, stores: STORES, from: FROM, to: input.to ?? TO, before: BEFORE, now: input.now ?? NOW,
      counts: input.counts, bills: input.bills, hasRecipe: new Set(["beef", "rolls"]),
      use: (storeId, from, to) => {
        calls.push({ storeId, from: from.toISOString(), to: to.toISOString() })
        return new Map([["rolls", storeId === "s1" ? 700 : 300], ["beef", 100]])
      },
    })
    return { ...out, calls }
  }
  const row = (rows: Array<{ ingredientId: string }>, id: string) => rows.find((r) => r.ingredientId === id) as ReturnType<typeof figureRow>

  it("a count after close belongs to the day before", () => {
    expect(countDay(OPEN_AT)).toBe("2026-11-22")
    expect(countDay(new Date("2026-11-28T06:39:00Z"))).toBe("2026-11-27")
  })

  it("cuts a store at the minute of its counts", () => {
    const s = span({
      counts: [count("c0", "s1", OPEN_AT, { rolls: 200, beef: 50 }), count("c1", "s1", CLOSE_AT, { rolls: 220, beef: 40 })],
      bills: [
        // On the opening count's day: on the shelf when it was counted.
        bill("s1", "rolls", "2026-11-22", 720),
        bill("s1", "rolls", "2026-11-23", 720),
        // On the closing count's day: delivered that morning, counted that night.
        bill("s1", "rolls", "2026-11-29", 72),
        bill("s1", "rolls", "2026-11-30", 720),
      ],
    })
    const hw = s.stores[0]
    expect(hw.cut).toBe("count")
    expect(hw.from).toBe(OPEN_AT.toISOString())
    expect(hw.to).toBe(CLOSE_AT.toISOString())
    expect(s.calls).toContainEqual({ storeId: "s1", from: OPEN_AT.toISOString(), to: CLOSE_AT.toISOString() })
    const rolls = row(hw.rows, "rolls")
    expect(rolls.bought?.qty).toBe(792)
    // 200 + 792 − 220 = 772 used; 700 sold.
    expect(rolls.used?.qty).toBe(772)
    expect(rolls.gap?.qty).toBe(72)
    expect(rolls.state).toBe("compared")
    expect(hw.opening?.by).toBe("Maria")
  })

  it("a store without both counts is Monday to Monday and has no used", () => {
    const s = span({
      counts: [count("c1", "s1", CLOSE_AT, { rolls: 220 })],
      bills: [bill("s1", "rolls", "2026-11-22", 720), bill("s1", "rolls", "2026-11-23", 720), bill("s1", "rolls", "2026-11-29", 72), bill("s1", "rolls", "2026-11-30", 720)],
    })
    const hw = s.stores[0]
    expect(hw.cut).toBe("week")
    expect(s.calls).toContainEqual({ storeId: "s1", from: FROM.toISOString(), to: TO.toISOString() })
    const rolls = row(hw.rows, "rolls")
    expect(rolls.bought?.qty).toBe(792)
    expect(rolls.used).toBeNull()
    expect(rolls.closing?.qty).toBe(220)
    expect(rolls.why).toBe("Needs two counts: the count the week before is missing.")
    expect(rolls.diff?.qty).toBe(92)
  })

  it("a week still running stops at now", () => {
    const now = new Date("2026-11-26T20:00:00Z")
    const s = span({ counts: [], bills: [], now })
    expect(s.company.to).toBe(now.toISOString())
    expect(s.calls).toContainEqual({ storeId: "s1", from: FROM.toISOString(), to: now.toISOString() })
  })

  it("a store with no bill for an item in the span or the eight weeks before has no bought", () => {
    const s = span({ counts: [], bills: [bill("s1", "rolls", "2026-10-05", 720), bill("s2", "rolls", "2026-09-01", 720)] })
    // s1's last bill is seven weeks back: on file, and it bought nothing this week.
    expect(row(s.stores[0].rows, "rolls").bought?.qty).toBe(0)
    expect(row(s.stores[0].rows, "rolls").state).toBe("needs_counts")
    // s2's is twelve weeks back.
    expect(row(s.stores[1].rows, "rolls").state).toBe("no_bills")
    expect(row(s.stores[1].rows, "rolls").bought).toBeNull()
  })

  it("a bill line that would not convert is counted apart, not as zero bought", () => {
    const s = span({ counts: [], bills: [bill("s1", "rolls", "2026-11-24", 72), bill("s1", "rolls", "2026-11-25", null)] })
    const rolls = row(s.stores[0].rows, "rolls")
    expect(rolls.bought?.qty).toBe(72)
    expect(rolls.skippedLines).toBe(1)
    expect(rolls.spend).toBe(20)
  })

  it("the company is the stores added up, and its bought is complete only when every store's is", () => {
    const s = span({
      counts: [],
      bills: [bill("s1", "rolls", "2026-11-24", 720), bill("s1", "beef", "2026-11-24", 80), bill("s2", "beef", "2026-11-25", 160), bill(null, "beef", "2026-11-26", 10)],
    })
    expect(s.company.cut).toBe("week")
    const beef = row(s.company.rows, "beef")
    expect(beef.bought?.qty).toBe(250)
    expect(beef.sold?.qty).toBe(200)
    expect(beef.why).toBe("Needs two counts at every store: 0 of 2 have both.")
    const rolls = row(s.company.rows, "rolls")
    expect(rolls.state).toBe("no_bills")
    expect(rolls.sold?.qty).toBe(1000)
    expect(rolls.why).toBe("No bills on file for Glendale, so what the company bought is not complete.")
  })

  it("the company is cut at the counts only when every store is, and then has a gap", () => {
    const open2 = new Date("2026-11-22T07:00:00Z")
    const close2 = new Date("2026-11-29T07:00:00Z")
    const s = span({
      counts: [
        count("a0", "s1", OPEN_AT, { beef: 50 }), count("a1", "s1", CLOSE_AT, { beef: 40 }),
        count("b0", "s2", open2, { beef: 30 }), count("b1", "s2", close2, { beef: 35 }),
      ],
      bills: [bill("s1", "beef", "2026-11-24", 80), bill("s2", "beef", "2026-11-25", 160)],
    })
    expect(s.company.cut).toBe("count")
    const beef = row(s.company.rows, "beef")
    // (50 + 30) + 240 − (40 + 35) = 245 used; 200 sold.
    expect(beef.used?.qty).toBe(245)
    expect(beef.gap?.qty).toBe(45)
    expect(s.calls).toContainEqual({ storeId: "s2", from: open2.toISOString(), to: close2.toISOString() })

    // One store's count with a box that has no size: the company has no gap either.
    const part = span({
      counts: [
        count("a0", "s1", OPEN_AT, { beef: 50 }), count("a1", "s1", CLOSE_AT, { beef: "unsized" }),
        count("b0", "s2", open2, { beef: 30 }), count("b1", "s2", close2, { beef: 35 }),
      ],
      bills: [bill("s1", "beef", "2026-11-24", 80), bill("s2", "beef", "2026-11-25", 160)],
    })
    expect(row(part.company.rows, "beef").gap).toBeNull()
    expect(row(part.company.rows, "beef").why).toBe("Part of the shelf has no size yet, so this week's count is not the whole shelf.")
  })
})

describe("the answer, in words", () => {
  const beef = ITEMS[0]
  const on = (qty: number) => ({ onFile: true, qty, spend: 0, skippedLines: 0 })
  const scope = (rows: ReturnType<typeof figureRow>[], id = "all", name = "All stores") => ({
    id, name, cut: "week" as const, from: "", to: "", rows, totals: totalsOf(rows), opening: null, closing: null,
  })
  const none = { kind: "no_count" as const }
  const counted = (qty: number) => ({ kind: "counted" as const, qty })

  it("bought against sold, and that the shelf was not counted", () => {
    const rows = [figureRow({ item: beef, hasRecipe: true, bought: on(100), sold: 75, opening: none, closing: none })]
    expect(summarySentence(scope(rows), "In the week of 23–29 Nov", 3)).toBe(
      "In the week of 23–29 Nov, the 3 stores together bought $100 more than the orders needed, over the 1 item that can be checked. The shelves were not counted at both ends, so some of that may still be on the shelf.",
    )
    const less = [figureRow({ item: beef, hasRecipe: true, bought: on(50), sold: 75, opening: none, closing: none })]
    expect(summarySentence(scope(less, "s1", "Hollywood"), "So far this week", 3)).toBe(
      "So far this week, Hollywood bought $100 less than the orders needed, over the 1 item that can be checked. The shelves were not counted at both ends, so some of what sold came off the shelf.",
    )
  })

  it("used against sold once both counts are in", () => {
    const rows = [figureRow({ item: beef, hasRecipe: true, bought: on(100), sold: 75, opening: counted(10), closing: counted(20) })]
    expect(summarySentence(scope(rows, "s1", "Hollywood"), "In the week of 23–29 Nov", 3)).toBe(
      "In the week of 23–29 Nov, Hollywood used $60 more than the orders needed, over the 1 item counted at both ends.",
    )
  })

  it("nothing to compare is said, not shown as $0", () => {
    const rows = [figureRow({ item: beef, hasRecipe: true, bought: { onFile: false, qty: 0, spend: 0, skippedLines: 0 }, sold: 75, opening: none, closing: none })]
    expect(summarySentence(scope(rows, "s2", "Glendale"), "In the week of 23–29 Nov", 3)).toBe(
      "In the week of 23–29 Nov, nothing can be compared for Glendale yet. There are no bills on file to set against what sold.",
    )
  })
})
