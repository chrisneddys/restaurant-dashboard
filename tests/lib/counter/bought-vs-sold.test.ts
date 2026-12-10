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

import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: { recipe: { findMany: vi.fn() } } }))

import { prisma } from "@/lib/prisma"
import { batchRecipeCosts } from "@/lib/recipe-cost-batch"
import type { CanonicalIngredientCost } from "@/lib/canonical-ingredients"
import {
  buildSpan, buildUseBook, bucketKey, countDay, expectedUse, figureRow, kitchenQty, rankRows, totalsOf,
  type BillLine, type CountMark, type ItemInfo, type RecipeBook, type SoldAddOnRow, type SoldItemRow, type Use,
} from "@/lib/counter/bought-vs-sold"
import type { Layer } from "@/lib/counter/count-layers"
import { caveatLine, summarySentence } from "@/lib/counter/bought-vs-sold-words"
import { boughtLine, invoicesMissing, noInvoiceWeeks } from "@/lib/counter/inventory-home"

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
  ["triple", { name: "Triple Slider", lines: [ing("beef", 5.1, "oz"), ing("rolls", 1, "each"), ing("cheese", 3, "each")] }],
  ["triples2", { name: "2 Triples and Fries", lines: [sub("fries", 1), sub("triple", 2)] }],
  ["soda", { name: "Fountain Drink", lines: [ing("sauce", 1, "oz")] }],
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
const ITEM_LINKS: Record<string, string> = {
  "Single Slider": "single", "Double Slider": "double", "2 Slider Combo": "combo2", "2 Sliders and Fries": "combo2",
  "2 Triples and Fries": "triples2", "Fountain Drink": "soda", "The Triple Pack": "triplepack", "The Family Box": "family", Fries: "fries",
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
    items, addOns, book: book(),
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
    // Halal beef is in no recipe, but the halal add-on moves beef to it: a sale reaches it.
    expect(b.reached.has("halal")).toBe(true)
    // With no halal add-on recipe, nothing does.
    const noHalal = new Map([...RECIPES].filter(([, r]) => !/halal/i.test(r.name)))
    expect(buildUseBook(noHalal, ITEMS).reached.has("halal")).toBe(false)
    expect(b.reached.has("paper")).toBe(false)
  })

  it("a recipe that contains itself does not hang", () => {
    const loop: RecipeBook = new Map([["a", { name: "A", lines: [ing("rolls", 1, "each"), sub("a", 1)] }]])
    expect(buildUseBook(loop, ITEMS).full("a").get("rolls")).toBe(1)
  })
})

describe("batch recipes, the way food cost walks them", () => {
  const X: ItemInfo = { ingredientId: "x", rawName: "mayo", name: "Mayo", unit: "lb", cost: 1, layers: [] }
  const row = (id: string, servingSize: number, yieldUnit: string | null, ingredients: Array<{ quantity: number; unit: string; canonicalIngredientId: string | null; componentRecipeId: string | null }>) => ({
    id, itemName: id, servingSize, yieldUnit, foodCostOverride: null, ingredients,
  })
  const rows = [
    // One batch makes 128 fl oz from 16 lb.
    row("sauce", 128, "fl oz", [ing("x", 16, "lb")]),
    // One batch makes 4 portions from 2 lb.
    row("slaw", 4, null, [ing("x", 2, "lb")]),
    row("burger", 1, null, [
      ing("x", 0.5, "lb"),
      { quantity: 2, unit: "fl oz", canonicalIngredientId: null, componentRecipeId: "sauce" },
      { quantity: 1, unit: "serving", canonicalIngredientId: null, componentRecipeId: "slaw" },
    ]),
  ]
  const bookOf = (rs: typeof rows) =>
    buildUseBook(new Map(rs.map((r) => [r.id, { name: r.itemName, lines: r.ingredients, servingSize: r.servingSize, yieldUnit: r.yieldUnit }])), [X])

  it("one of a batch is the batch divided by what it yields", () => {
    const b = bookOf(rows)
    expect(b.full("sauce").get("x")).toBeCloseTo(16 / 128)
    expect(b.full("slaw").get("x")).toBeCloseTo(0.5)
    // 0.5 lb + 2 fl oz of sauce (0.25 lb) + one portion of slaw (0.5 lb).
    expect(b.full("burger").get("x")).toBeCloseTo(1.25)
    expect(b.unconverted.size).toBe(0)
  })

  it("agrees with the food cost walk on a batch recipe: at $1 a pound, cost is pounds", async () => {
    vi.mocked(prisma.recipe.findMany).mockResolvedValue(rows as never)
    const cost = { unitCost: 1, unit: "lb", source: "invoice", asOfDate: new Date("2026-08-01"), costGuardTriggered: false } as unknown as CanonicalIngredientCost
    const costs = await batchRecipeCosts("acct", new Map([["x", cost]]))
    const b = bookOf(rows)
    for (const id of ["sauce", "slaw", "burger"]) {
      expect(costs.get(id)?.partial).toBe(false)
      expect(b.full(id).get("x")).toBeCloseTo(costs.get(id)!.totalCost)
    }
  })

  it("a line that will not convert is said, never skipped", () => {
    // 2 oz of a batch measured in trays: how much sauce that is cannot be known.
    const trays = [row("sauce", 3, "tray", [ing("x", 16, "lb")]), row("burger", 1, null, [{ quantity: 2, unit: "oz", canonicalIngredientId: null, componentRecipeId: "sauce" }])]
    expect(bookOf(trays).unconverted.has("x")).toBe(true)
    // A weight against an item kept in "each".
    const each: ItemInfo = { ...X, unit: "each" }
    const b = buildUseBook(new Map([["r", { name: "r", lines: [ing("x", 2, "oz")] }]]), [each])
    expect(b.unconverted.has("x")).toBe(true)
    expect(b.reached.has("x")).toBe(true)
    const r = figureRow({ item: each, recipe: "unconverted", bought: { onFile: true, qty: 5, spend: 5, unreadable: [] }, sold: 3, opening: { kind: "no_count" }, closing: { kind: "no_count" }, weeks: 4 })
    expect(r.state).toBe("recipe_line")
    expect(r.sold).toBeNull()
    expect(r.basis).toBeNull()
    expect(r.why).toBe("A recipe has a line for it in a unit we can't convert, so sold is not known.")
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

  it("halal uses are kept per store, linked or not", () => {
    const e = expected(
      [item("Double Slider", 4)],
      [
        addOn("Double Slider", "halal", "Make it Halal", 1),
        // Not linked to a recipe at this store: still a halal use.
        addOn("Double Slider", "sku-unlinked", "Halal Meat", 2, { subHeader: null }),
        addOn("The Triple Pack", "halal", "Make them Halal", 1, { storeId: "s2" }),
        addOn("Double Slider", "halal", "Make it Halal", 5, { canceled: true }),
      ],
    )
    expect(e.halalUses.get("s1")).toBe(3)
    // One line on a Triple Pack is three sliders.
    expect(e.halalUses.get("s2")).toBe(3)
    expect(e.unlinkedAddOns).toBe(2)
  })

  it("a removal on an item with no recipe is unlinked, not dropped", () => {
    const e = expected([], [addOn("Mystery Burger", "nocheese", "Remove Cheese", 2)])
    expect(e.unlinkedAddOns).toBe(2)
    expect(useOf(e).size).toBe(0)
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

describe("halal", () => {
  const OZ = 1 / 16
  const swapped = (items: SoldItemRow[], addOns: SoldAddOnRow[]) => useOf(expected(items, addOns))

  it('"Halal Meat" once on a 2 Slider Combo swaps one Double\'s beef', () => {
    const u = swapped([item("2 Slider Combo", 1)], [addOn("2 Slider Combo", "halal", "Halal Meat", 1, { subHeader: null })])
    expect(u.get("beef")).toBeCloseTo(3.4 * OZ)
    expect(u.get("halal")).toBeCloseTo(3.4 * OZ)
  })

  it("twice swaps both", () => {
    const u = swapped([item("2 Slider Combo", 1)], [addOn("2 Slider Combo", "halal", "Halal Meat", 2, { subHeader: null })])
    expect(u.get("beef")).toBeCloseTo(0)
    expect(u.get("halal")).toBeCloseTo(6.8 * OZ)
  })

  it('"Make them Halal" on 2 Sliders and Fries covers both sliders', () => {
    const u = swapped([item("2 Sliders and Fries", 1)], [addOn("2 Sliders and Fries", "halal", "Make them Halal", 1)])
    expect(u.get("beef")).toBeCloseTo(0)
    expect(u.get("halal")).toBeCloseTo(6.8 * OZ)
  })

  it('"Make the Triples Halal" on 2 Triples and Fries', () => {
    const u = swapped([item("2 Triples and Fries", 1)], [addOn("2 Triples and Fries", "halal", "Make the Triples Halal", 1)])
    expect(u.get("beef")).toBeCloseTo(0)
    expect(u.get("halal")).toBeCloseTo(10.2 * OZ)
  })

  it("on an item with no beef it swaps nothing and is unlinked", () => {
    const e = expected([item("Fountain Drink", 1)], [addOn("Fountain Drink", "halal", "Make it Halal", 1, { subHeader: null })])
    expect(useOf(e).has("beef")).toBe(false)
    expect(useOf(e).has("halal")).toBe(false)
    expect(e.unlinkedAddOns).toBe(1)
  })

  it("halal beef counted in oz against regular beef in lb is converted", () => {
    const items = ITEMS.map((i) => (i.ingredientId === "halal" ? { ...i, unit: "oz" } : i))
    const b = buildUseBook(RECIPES, items)
    const e = expectedUse({
      items: [item("2 Slider Combo", 1)], addOns: [addOn("2 Slider Combo", "halal", "Halal Meat", 1, { subHeader: null })], book: b,
      itemRecipe: (_s, name) => ITEM_LINKS[name], addOnRecipe: (_s, sku) => ADDON_LINKS[sku],
    })
    expect(useOf(e).get("halal")).toBeCloseTo(3.4)
    expect(useOf(e).get("beef")).toBeCloseTo(3.4 * OZ)
    expect(b.unconverted.has("halal")).toBe(false)
  })

  it("a unit that cannot be converted is unlinked and marks halal unconverted, never a wrong number", () => {
    const items = ITEMS.map((i) => (i.ingredientId === "halal" ? { ...i, unit: "each" } : i))
    const b = buildUseBook(RECIPES, items)
    const e = expectedUse({
      items: [item("2 Slider Combo", 1)], addOns: [addOn("2 Slider Combo", "halal", "Halal Meat", 1, { subHeader: null })], book: b,
      itemRecipe: (_s, name) => ITEM_LINKS[name], addOnRecipe: (_s, sku) => ADDON_LINKS[sku],
    })
    expect(useOf(e).has("halal")).toBe(false)
    expect(useOf(e).get("beef")).toBeCloseTo(6.8 * OZ)
    expect(e.unlinkedAddOns).toBe(1)
    expect(b.unconverted.has("halal")).toBe(true)
  })

  it("with Remove Cheese on the same pack, beef is unaffected", () => {
    const u = swapped(
      [item("2 Sliders and Fries", 1)],
      [addOn("2 Sliders and Fries", "halal", "Make them Halal", 1), addOn("2 Sliders and Fries", "nocheese", "Remove Cheese", 1)],
    )
    expect(u.get("beef")).toBeCloseTo(0)
    expect(u.get("halal")).toBeCloseTo(6.8 * OZ)
    expect(u.get("cheese")).toBe(0)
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
  it("says every amount on a row in one unit: the box the bigger of bought and sold fills", () => {
    // Bought 3 cases of beef and sold a quarter of a case: both in cases, not cases and trays.
    const r = figureRow({ item: ITEMS[0], recipe: "ok", bought: { onFile: true, qty: 240, spend: 0, unreadable: [] }, sold: 20, opening: { kind: "no_count" }, closing: { kind: "no_count" }, weeks: 4 })
    expect(r.bought?.kitchen).toBe("3 cases")
    expect(r.sold?.kitchen).toBe("0.3 cases")
    expect(r.diff?.kitchen).toBe("2.8 cases")
  })
})

describe("one row", () => {
  const beef = ITEMS[0]
  const on = (qty: number) => ({ onFile: true, qty, spend: qty * 4, unreadable: [] as string[] })
  const off = { onFile: false, qty: 0, spend: 0, unreadable: [] as string[] }
  const counted = (qty: number) => ({ kind: "counted" as const, qty })
  const none = { kind: "no_count" as const }

  it("used is opening plus bought minus closing, and the gap is used minus sold", () => {
    const r = figureRow({ item: beef, recipe: "ok", bought: on(400), sold: 380, opening: counted(100), closing: counted(90), weeks: 1 })
    expect(r.state).toBe("compared")
    expect(r.kind).toBe("gap")
    expect(r.why).toBeNull()
    expect(r.used?.qty).toBe(410)
    expect(r.gap?.qty).toBe(30)
    expect(r.gap?.dollars).toBe(120)
    expect(r.diff).toBeNull()
    expect(r.basis).toBe(r.gap)
    expect(r.gap?.kitchen).toBe("0.4 cases")
  })

  it("one week with no inventories has bought and sold, and no difference at all", () => {
    const r = figureRow({ item: beef, recipe: "ok", bought: on(400), sold: 380, opening: none, closing: counted(90), weeks: 1 })
    expect(r.state).toBe("needs_inventories")
    expect(r.kind).toBe("week")
    expect(r.bought?.qty).toBe(400)
    expect(r.sold?.qty).toBe(380)
    expect(r.used).toBeNull()
    expect(r.gap).toBeNull()
    expect(r.diff).toBeNull()
    expect(r.basis).toBeNull()
    expect(r.why).toBe("Needs two inventories: the inventory the week before is missing.")
  })

  it("four weeks with no inventories is bought against sold, named as that", () => {
    const r = figureRow({ item: beef, recipe: "ok", bought: on(1600), sold: 1500, opening: none, closing: none, weeks: 4 })
    expect(r.kind).toBe("four_weeks")
    expect(r.state).toBe("needs_inventories")
    expect(r.gap).toBeNull()
    expect(r.diff?.qty).toBe(100)
    expect(r.basis?.dollars).toBe(400)
  })

  it("says which inventory is missing, and when a box had no size", () => {
    const closing = figureRow({ item: beef, recipe: "ok", bought: on(1), sold: 1, opening: counted(1), closing: none, weeks: 1 })
    expect(closing.why).toBe("Needs two inventories: this week's inventory is missing.")
    const notOn = figureRow({ item: beef, recipe: "ok", bought: on(1), sold: 1, opening: counted(1), closing: { kind: "not_counted" }, weeks: 1 })
    expect(notOn.why).toBe("Needs two inventories: it was not on this week's inventory.")
    const unsized = figureRow({ item: beef, recipe: "ok", bought: on(1), sold: 1, opening: { kind: "unsized" }, closing: counted(1), weeks: 1 })
    expect(unsized.why).toBe("Part of the shelf has no size yet, so the inventory the week before is not the whole shelf.")
    expect(unsized.gap).toBeNull()
    expect(unsized.unsized).toBe(true)
  })

  it("no bills on file is not bought zero", () => {
    const r = figureRow({ item: beef, recipe: "ok", bought: off, sold: 380, opening: counted(100), closing: counted(90), weeks: 4 })
    expect(r.state).toBe("no_bills")
    expect(r.kind).toBe("unknown")
    expect(r.bought).toBeNull()
    expect(r.used).toBeNull()
    expect(r.basis).toBeNull()
    expect(r.sold?.qty).toBe(380)
  })

  it("a bill line that will not convert makes bought unknown, and everything worked out from it", () => {
    const r = figureRow({
      item: beef, recipe: "ok", bought: { onFile: true, qty: 400, spend: 1700, unreadable: ["Sysco, 25 Nov"] }, sold: 380,
      opening: counted(100), closing: counted(90), weeks: 4,
    })
    expect(r.state).toBe("bill_unit")
    expect(r.kind).toBe("unknown")
    expect(r.bought).toBeNull()
    expect(r.used).toBeNull()
    expect(r.gap).toBeNull()
    expect(r.diff).toBeNull()
    expect(r.basis).toBeNull()
    expect(r.why).toBe("A line on the Sysco, 25 Nov invoice can't be read as an amount, so bought is not known.")
  })

  it("an item no recipe uses has no sold figure, and halal beef says why in its own words", () => {
    const r = figureRow({ item: ITEMS[6], recipe: "none", bought: { onFile: true, qty: 1000, spend: 60, unreadable: [] }, sold: 0, opening: counted(1), closing: counted(1), weeks: 4 })
    expect(r.state).toBe("no_recipe")
    expect(r.sold).toBeNull()
    expect(r.gap).toBeNull()
    // No price: an amount, never $0.
    expect(r.bought?.dollars).toBeNull()
    expect(r.spend).toBe(60)
    const halal = figureRow({ item: ITEMS[1], recipe: "none", recipeWhy: "We can't tell how much was sold yet: the halal add-ons aren't linked to a recipe.", bought: on(240), sold: 0, opening: none, closing: none, weeks: 4 })
    expect(halal.sold).toBeNull()
    expect(halal.basis).toBeNull()
    expect(halal.why).toBe("We can't tell how much was sold yet: the halal add-ons aren't linked to a recipe.")
    // With an invoice line that cannot be read as well, both are said and bought is not shown.
    const both = figureRow({ item: ITEMS[1], recipe: "none", recipeWhy: "We can't tell how much was sold yet.", bought: { onFile: true, qty: 240, spend: 0, unreadable: ["Premier Meats, 2 Nov"] }, sold: 0, opening: none, closing: none, weeks: 4 })
    expect(both.bought).toBeNull()
    expect(both.why).toBe("We can't tell how much was sold yet. A line on the Premier Meats, 2 Nov invoice can't be read as an amount, so bought is not known.")
  })

  it("totals add up over the rows that have a difference and a price", () => {
    const a = figureRow({ item: beef, recipe: "ok", bought: on(400), sold: 380, opening: counted(100), closing: counted(90), weeks: 4 })
    const b = figureRow({ item: ITEMS[2], recipe: "ok", bought: { onFile: true, qty: 720, spend: 360, unreadable: [] }, sold: 800, opening: none, closing: none, weeks: 4 })
    const c = figureRow({ item: ITEMS[4], recipe: "ok", bought: off, sold: 50, opening: none, closing: none, weeks: 4 })
    const t = totalsOf([a, b, c])
    expect(t).toMatchObject({ items: 3, checked: 2, compared: 1, weekOnly: 0, noBills: 1, noRecipe: 0, unreadable: 0, unpriced: 0 })
    // Beef: used 410 lb at $4. Rolls: bought 720 at $0.50.
    expect(t.boughtDollars).toBeCloseTo(410 * 4 + 360)
    expect(t.soldDollars).toBeCloseTo(380 * 4 + 400)
    expect(t.basisDollars).toBeCloseTo(t.boughtDollars! - t.soldDollars!)
    expect(totalsOf([c]).basisDollars).toBeNull()
    // The same rows over one week: no dollars for the one with no inventories.
    const week = figureRow({ item: ITEMS[2], recipe: "ok", bought: { onFile: true, qty: 720, spend: 360, unreadable: [] }, sold: 800, opening: none, closing: none, weeks: 1 })
    expect(totalsOf([week])).toMatchObject({ checked: 0, weekOnly: 1, basisDollars: null })
  })

  it("ranks by dollars either way, then the rest by what sold", () => {
    const small = figureRow({ item: beef, recipe: "ok", bought: on(10), sold: 9, opening: none, closing: none, weeks: 4 })
    const bigUnder = figureRow({ item: ITEMS[2], recipe: "ok", bought: { onFile: true, qty: 0, spend: 0, unreadable: [] }, sold: 800, opening: none, closing: none, weeks: 4 })
    const unknown = figureRow({ item: ITEMS[4], recipe: "ok", bought: off, sold: 50, opening: none, closing: none, weeks: 4 })
    expect(rankRows([unknown, small, bigUnder]).map((r) => r.ingredientId)).toEqual(["rolls", "beef", "fries"])
  })
})

describe("a week", () => {
  // Monday 4:00 am in Los Angeles (PST) is 12:00 UTC.
  const BEFORE = new Date("2026-11-16T12:00:00Z")
  const FROM = new Date("2026-11-23T12:00:00Z")
  const TO = new Date("2026-11-30T12:00:00Z")
  const NOW = new Date("2026-12-02T20:00:00Z")
  // Taken after close: 12:30 am Monday belongs to Sunday.
  const OPEN_AT = new Date("2026-11-23T08:30:00Z")
  const CLOSE_AT = new Date("2026-11-30T08:10:00Z")
  const STORES = [{ id: "s1", name: "Hollywood" }, { id: "s2", name: "Glendale" }]
  const items = [ITEMS[0], ITEMS[2]]

  const count = (id: string, storeId: string, at: Date, lines: Record<string, number | "unsized">): CountMark => ({
    id, storeId, at, by: "Maria",
    lines: new Map(Object.entries(lines).map(([k, v]) => [k, v === "unsized" ? { qty: 0, whole: false } : { qty: v, whole: true }])),
  })
  let n = 0
  const bill = (storeId: string | null, ingredientId: string, day: string, qty: number | null, extra: Partial<BillLine> = {}): BillLine => ({
    invoiceId: `inv${n++}`, storeId, ingredientId, day, qty, spend: 10, status: "counted", label: `Sysco, ${day}`, ...extra,
  })

  function span(input: { counts: CountMark[]; bills: BillLine[]; now?: Date; from?: Date; to?: Date; before?: Date; last?: Date; weeks?: number; weekStarts?: Date[]; sold?: number }) {
    const calls: Array<{ storeId: string; from: string; to: string }> = []
    const out = buildSpan({
      items, stores: STORES, from: input.from ?? FROM, to: input.to ?? TO, before: input.before ?? BEFORE, last: input.last, weeks: input.weeks, weekStarts: input.weekStarts,
      now: input.now ?? NOW, counts: input.counts, bills: input.bills, hasRecipe: new Set(["beef", "rolls"]),
      use: (storeId, from, to) => {
        calls.push({ storeId, from: from.toISOString(), to: to.toISOString() })
        return new Map([["rolls", storeId === "s1" ? 700 : 300], ["beef", input.sold ?? 100]])
      },
    })
    return { ...out, calls }
  }
  const row = (rows: Array<{ ingredientId: string }>, id: string) => rows.find((r) => r.ingredientId === id) as ReturnType<typeof figureRow>

  it("an inventory after close belongs to the day before", () => {
    expect(countDay(OPEN_AT)).toBe("2026-11-22")
    expect(countDay(new Date("2026-11-28T06:39:00Z"))).toBe("2026-11-27")
  })

  it("cuts a store at the minute of its inventories", () => {
    const s = span({
      counts: [count("c0", "s1", OPEN_AT, { rolls: 200, beef: 50 }), count("c1", "s1", CLOSE_AT, { rolls: 220, beef: 40 })],
      bills: [
        // On the opening inventory's day: on the shelf when it was taken.
        bill("s1", "rolls", "2026-11-22", 720),
        bill("s1", "rolls", "2026-11-23", 720),
        // On the closing inventory's day: delivered that morning, inventoried that night.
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
    expect(rolls.kind).toBe("gap")
    expect(hw.opening?.by).toBe("Maria")
  })

  it("a store without both inventories is Monday to Monday, with no used and no difference", () => {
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
    expect(rolls.why).toBe("Needs two inventories: the inventory the week before is missing.")
    expect(rolls.kind).toBe("week")
    expect(rolls.basis).toBeNull()
    expect(hw.totals.basisDollars).toBeNull()
  })

  it("one delivery billed across a Monday gives neither week a dollar difference; four weeks together do", () => {
    // 480 lb of beef a week is sold. The delivery for the second week is on a
    // bill dated the Sunday before, so week one reads 960 bought and week two none.
    const bills = [
      bill("s1", "beef", "2026-11-24", 480), bill("s1", "beef", "2026-11-29", 480),
      bill("s1", "beef", "2026-11-03", 480), bill("s1", "beef", "2026-11-10", 480), bill("s1", "beef", "2026-11-17", 480),
    ]
    const one = span({ counts: [], bills, sold: 480 })
    const two = span({ counts: [], bills, sold: 480, from: TO, to: new Date("2026-12-07T12:00:00Z"), before: FROM, now: new Date("2026-12-09T20:00:00Z") })
    for (const s of [one, two]) {
      const beef = row(s.stores[0].rows, "beef")
      expect(beef.kind).toBe("week")
      expect(beef.diff).toBeNull()
      expect(beef.gap).toBeNull()
      expect(beef.basis).toBeNull()
      expect(s.stores[0].totals.basisDollars).toBeNull()
      expect(s.company.totals.basisDollars).toBeNull()
    }
    // The amounts are still there to read: 960 lb then nothing.
    expect(row(one.stores[0].rows, "beef").bought?.qty).toBe(960)
    expect(row(two.stores[0].rows, "beef").bought?.qty).toBe(0)

    // The four weeks 2–29 Nov together: 2,400 bought against 1,920 sold, said as bought against sold.
    const four = span({
      counts: [], bills, sold: 1920, weeks: 4,
      from: new Date("2026-11-02T12:00:00Z"), to: TO, before: new Date("2026-10-26T11:00:00Z"), last: FROM,
    })
    const beef = row(four.stores[0].rows, "beef")
    expect(beef.kind).toBe("four_weeks")
    expect(beef.diff?.qty).toBe(480)
    expect(beef.gap).toBeNull()
  })

  const FOUR = {
    weeks: 4, from: new Date("2026-11-02T12:00:00Z"), to: TO, before: new Date("2026-10-26T11:00:00Z"), last: FROM,
    weekStarts: [new Date("2026-11-02T12:00:00Z"), new Date("2026-11-09T12:00:00Z"), new Date("2026-11-16T12:00:00Z"), FROM, TO],
  }

  it("a four-week row shows bought and sold week by week, and explains nothing away", () => {
    const steady = span({
      counts: [], sold: 100, ...FOUR,
      bills: [bill("s1", "beef", "2026-11-03", 240), bill("s1", "beef", "2026-11-10", 160), bill("s1", "beef", "2026-11-17", 240), bill("s1", "beef", "2026-11-24", 160)],
    })
    const hw = row(steady.stores[0].rows, "beef")
    expect(hw.weekly?.bought).toEqual([240, 160, 240, 160])
    expect(hw.weekly?.sold).toEqual([100, 100, 100, 100])
    expect(hw.weekly?.said).toBe("Bought 3, 2, 3, 2 cases · sold 1.3, 1.3, 1.3, 1.3")
    // A big last week changes what the weeks show and nothing else: the difference stands, with no note about it.
    const lump = span({ counts: [], sold: 100, ...FOUR, bills: [bill("s1", "beef", "2026-11-03", 80), bill("s1", "beef", "2026-11-24", 720)] })
    const l = row(lump.stores[0].rows, "beef")
    expect(l.weekly?.said).toBe("Bought 1, 0, 0, 9 cases · sold 1.3, 1.3, 1.3, 1.3")
    expect(l.diff?.qty).toBe(700)
    expect(l.basis?.dollars).toBe(2800)
    expect(Object.keys(l)).not.toContain("late")
    // One week has no difference and no week-by-week either.
    expect(row(span({ counts: [], bills: [bill("s1", "beef", "2026-11-24", 80)] }).stores[0].rows, "beef").weekly).toBeNull()
  })

  it("names the store a company difference sits in, only when one carries four fifths of it", () => {
    const one = span({
      counts: [], sold: 100, ...FOUR,
      bills: [bill("s1", "beef", "2026-11-03", 1000), bill("s2", "beef", "2026-11-03", 140)],
    })
    // Hollywood +900, Glendale +40: 96% of the company's +940.
    expect(row(one.company.rows, "beef").mostly).toBe("Hollywood")
    expect(row(one.company.rows, "beef").weekly?.bought).toEqual([1140, 0, 0, 0])
    expect(row(one.stores[0].rows, "beef").mostly).toBeNull()
    const shared = span({ counts: [], sold: 100, ...FOUR, bills: [bill("s1", "beef", "2026-11-03", 800), bill("s2", "beef", "2026-11-03", 700)] })
    expect(row(shared.company.rows, "beef").mostly).toBeNull()
    // One store far over and the other far under: neither is "the" difference.
    const opposed = span({ counts: [], sold: 500, ...FOUR, bills: [bill("s1", "beef", "2026-11-03", 1500), bill("s2", "beef", "2026-11-03", 100)] })
    expect(row(opposed.company.rows, "beef").diff?.qty).toBe(600)
    expect(row(opposed.company.rows, "beef").mostly).toBeNull()
  })

  it("a row marked \"invoices missing\" is left out of every total and the headline, by the list's own rule", () => {
    const weekly = (storeId: string, id: string, qty: number[]) =>
      qty.flatMap((q, k) => (q > 0 ? [bill(storeId, id, ["2026-11-03", "2026-11-10", "2026-11-17", "2026-11-24"][k], q)] : []))
    const s = span({
      counts: [], sold: 100, ...FOUR,
      bills: [
        // Hollywood's beef: no invoice for the last two weeks, so the list marks it.
        ...weekly("s1", "beef", [300, 300, 0, 0]),
        ...weekly("s1", "rolls", [200, 200, 200, 200]),
        ...weekly("s2", "beef", [50, 50, 50, 50]),
        ...weekly("s2", "rolls", [100, 100, 100, 100]),
      ],
    })
    const [hw, gl] = s.stores
    expect([...invoicesMissing(hw, s.stores)]).toEqual(["beef"])
    expect([...invoicesMissing(s.company, s.stores)]).toEqual(["beef"])
    expect([...invoicesMissing(gl, s.stores)]).toEqual([])
    // Hollywood: beef's +500 lb ($2,000) is not in it; rolls 800 − 700 = +100 ($50) is.
    expect(hw.totals.basisDollars).toBe(50)
    expect(hw.totals.invoicesMissing).toBe(1)
    // Glendale has no marked row: beef +100 lb ($400) and rolls +100 ($50).
    expect(gl.totals.basisDollars).toBe(450)
    expect(gl.totals.invoicesMissing).toBe(0)
    // All stores: beef is marked from Hollywood's weeks, so only rolls, 1,200 − 1,000 = +200 ($100).
    expect(s.company.totals.basisDollars).toBe(100)
    expect(s.company.totals.invoicesMissing).toBe(1)
    const head = boughtLine(s.company)
    expect(head.answer).toBe("Bought $100 more than sold")
    expect(head.sub).toContain("1 item with invoices missing left out")
    expect(boughtLine(gl).sub).not.toContain("invoices missing")
  })

  it("weeks whose only invoices are not checked yet are not \"invoices missing\": the row is rough and in the totals; rejected-only weeks still are", () => {
    const days = ["2026-11-03", "2026-11-10", "2026-11-17", "2026-11-24"]
    const weekly = (storeId: string, id: string, qty: number[], extra: Partial<BillLine> = {}) =>
      qty.flatMap((q, k) => (q > 0 ? [bill(storeId, id, days[k], q, extra)] : []))
    const s = span({
      counts: [], sold: 100, ...FOUR,
      bills: [
        // Hollywood's beef: checked for two weeks, then two weeks on bills not checked yet.
        ...weekly("s1", "beef", [300, 300, 0, 0]),
        ...weekly("s1", "beef", [0, 0, 300, 300], { invoiceId: "review", status: "waiting" }),
        ...weekly("s1", "rolls", [200, 200, 200, 200]),
        // Glendale's beef: the last two weeks' bills were rejected, so nothing came in on them.
        ...weekly("s2", "beef", [50, 50, 0, 0]),
        ...weekly("s2", "beef", [0, 0, 50, 50], { invoiceId: "dup", status: "rejected" }),
        ...weekly("s2", "rolls", [100, 100, 100, 100]),
      ],
    })
    const [hw, gl] = s.stores
    // Owner decision B: an unchecked bill came in, so those weeks have an invoice.
    expect(noInvoiceWeeks(row(hw.rows, "beef").weekly)).toBe(0)
    expect([...invoicesMissing(hw, s.stores)]).toEqual([])
    expect(row(hw.rows, "beef")).toMatchObject({ bought: { qty: 1200 }, rough: true })
    // Hollywood: beef 1,200 − 100 = +1,100 lb ($4,400) and rolls +100 ($50), both in, and the total is rough.
    expect(hw.totals.basisDollars).toBe(4450)
    expect(hw.totals.invoicesMissing).toBe(0)
    expect(hw.totals.rough).toBe(1)
    expect(boughtLine(hw).sure).toBe("rough")
    expect(boughtLine(hw).sub).not.toContain("invoices missing")
    // Glendale: rejected weeks are weeks with no invoice, so beef is marked and left out.
    expect([...invoicesMissing(gl, s.stores)]).toEqual(["beef"])
    expect(gl.totals.invoicesMissing).toBe(1)
    expect(gl.totals.basisDollars).toBe(50)
    // All stores: beef is marked from Glendale's weeks.
    expect([...invoicesMissing(s.company, s.stores)]).toEqual(["beef"])
    expect(s.company.totals.invoicesMissing).toBe(1)
  })

  it("a rejected bill stays out of bought, and is said on the row and in what was left out", () => {
    const s = span({
      counts: [], sold: 100, ...FOUR,
      bills: [
        bill("s1", "beef", "2026-11-19", 480, { invoiceId: "ok" }),
        bill("s1", "beef", "2026-11-19", 480, { invoiceId: "dup", status: "rejected", spend: 1787, label: "Premier Meat Company, 19 Nov" }),
        bill("s1", "rolls", "2026-11-19", 720, { invoiceId: "dup", status: "rejected", spend: 250, label: "Premier Meat Company, 19 Nov" }),
        // Rejected, and outside the span: not this row's to mention.
        bill("s1", "beef", "2026-10-20", 480, { invoiceId: "old", status: "rejected", label: "Premier Meat Company, 20 Oct" }),
      ],
    })
    const beef = row(s.stores[0].rows, "beef")
    expect(beef.bought?.qty).toBe(480)
    expect(beef.rejectedBills).toEqual(["Premier Meat Company, 19 Nov"])
    expect(row(s.company.rows, "beef").rejectedBills).toEqual(["Premier Meat Company, 19 Nov"])
    expect(s.stores[0].leftOut).toEqual({ rejected: { bills: 1, spend: 2037 } })
    expect(s.stores[0].unchecked).toEqual({ bills: 0, spend: 0 })
    expect(s.company.leftOut.rejected).toEqual({ bills: 1, spend: 2037 })
    expect(row(s.stores[1].rows, "beef").rejectedBills).toEqual([])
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
    expect(row(s.stores[0].rows, "rolls").state).toBe("needs_inventories")
    // s2's is twelve weeks back.
    expect(row(s.stores[1].rows, "rolls").state).toBe("no_bills")
    expect(row(s.stores[1].rows, "rolls").bought).toBeNull()
  })

  it("a bill line that would not convert makes bought unknown for the store and the company", () => {
    const s = span({ counts: [], weeks: 4, bills: [bill("s1", "rolls", "2026-11-24", 72), bill("s1", "rolls", "2026-11-25", null, { label: "Sysco, 25 Nov" }), bill("s2", "rolls", "2026-11-25", 72)] })
    const rolls = row(s.stores[0].rows, "rolls")
    expect(rolls.bought).toBeNull()
    expect(rolls.state).toBe("bill_unit")
    expect(rolls.basis).toBeNull()
    expect(rolls.why).toBe("A line on the Sysco, 25 Nov invoice can't be read as an amount, so bought is not known.")
    expect(rolls.spend).toBe(20)
    expect(row(s.company.rows, "rolls").bought).toBeNull()
    expect(row(s.company.rows, "rolls").state).toBe("bill_unit")
    // The company's words say whose invoice it is, so the sheet's head and the store rows under it agree.
    expect(row(s.company.rows, "rolls").why).toBe("A line on the Hollywood Sysco, 25 Nov invoice can't be read as an amount, so bought is not known.")
    // The other store's own row is untouched.
    expect(row(s.stores[1].rows, "rolls").bought?.qty).toBe(72)
  })

  it("a bill not yet checked is counted in bought, makes the figure rough, and is counted apart", () => {
    const s = span({
      counts: [], weeks: 4,
      bills: [
        bill("s1", "beef", "2026-11-24", 80),
        bill("s1", "beef", "2026-11-25", 480, { invoiceId: "review1", status: "waiting", spend: 1800 }),
        bill("s1", "rolls", "2026-11-25", 720, { invoiceId: "review1", status: "waiting", spend: 250 }),
        bill("s2", "beef", "2026-11-25", 160, { invoiceId: "review2", status: "waiting", spend: 600 }),
      ],
    })
    expect(row(s.stores[0].rows, "beef").bought?.qty).toBe(560)
    expect(row(s.stores[0].rows, "beef").rough).toBe(true)
    expect(s.stores[0].unchecked).toEqual({ bills: 1, spend: 2050 })
    expect(s.stores[1].unchecked).toEqual({ bills: 1, spend: 600 })
    expect(s.company.unchecked).toEqual({ bills: 2, spend: 2650 })
    expect(s.company.leftOut).toEqual({ rejected: { bills: 0, spend: 0 } })
    expect(row(s.company.rows, "beef")).toMatchObject({ bought: { qty: 720 }, rough: true })
    // Only a waiting bill: a figure, and rough.
    expect(row(s.stores[0].rows, "rolls")).toMatchObject({ bought: { qty: 720 }, rough: true })
  })

  it("2 checked and 1 waiting bill are all bought, and rough; only rejected bills is no bills", () => {
    const s = span({
      counts: [], weeks: 4,
      bills: [
        bill("s1", "beef", "2026-11-24", 80, { invoiceId: "a" }),
        bill("s1", "beef", "2026-11-25", 40, { invoiceId: "b" }),
        bill("s1", "beef", "2026-11-26", 20, { invoiceId: "w", status: "waiting" }),
        bill("s1", "rolls", "2026-11-25", 720, { invoiceId: "r", status: "rejected", label: "Sysco, 25 Nov" }),
      ],
    })
    const beef = row(s.stores[0].rows, "beef")
    expect([beef.bought?.qty, beef.rough]).toEqual([140, true])
    expect(row(s.stores[0].rows, "rolls")).toMatchObject({ bought: null, state: "no_bills", rough: false, rejectedBills: ["Sysco, 25 Nov"] })
    // Checked bills only: a sure figure.
    const sure = span({ counts: [], weeks: 4, bills: [bill("s1", "beef", "2026-11-24", 80)] })
    expect(row(sure.stores[0].rows, "beef").rough).toBe(false)
  })

  it("the company is the stores added up, and its bought is complete only when every store's is", () => {
    const s = span({
      counts: [], weeks: 4,
      bills: [bill("s1", "rolls", "2026-11-24", 720), bill("s1", "beef", "2026-11-24", 80), bill("s2", "beef", "2026-11-25", 160), bill(null, "beef", "2026-11-26", 10)],
    })
    expect(s.company.cut).toBe("week")
    const beef = row(s.company.rows, "beef")
    expect(beef.bought?.qty).toBe(250)
    expect(beef.sold?.qty).toBe(200)
    expect(beef.why).toBe("Needs two inventories at every store: 0 of 2 have both.")
    const rolls = row(s.company.rows, "rolls")
    expect(rolls.state).toBe("no_bills")
    expect(rolls.sold?.qty).toBe(1000)
    expect(rolls.why).toBe("No invoices on file for Glendale, so what the company bought is not complete.")
  })

  it("the company is cut at the inventories only when every store is, and then has a gap", () => {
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
    expect(beef.kind).toBe("gap")
    expect(s.calls).toContainEqual({ storeId: "s2", from: open2.toISOString(), to: close2.toISOString() })

    // One store's inventory with a box that has no size: the company has no gap either.
    const part = span({
      counts: [
        count("a0", "s1", OPEN_AT, { beef: 50 }), count("a1", "s1", CLOSE_AT, { beef: "unsized" }),
        count("b0", "s2", open2, { beef: 30 }), count("b1", "s2", close2, { beef: 35 }),
      ],
      bills: [bill("s1", "beef", "2026-11-24", 80), bill("s2", "beef", "2026-11-25", 160)],
    })
    expect(row(part.company.rows, "beef").gap).toBeNull()
    expect(row(part.company.rows, "beef").why).toBe("Part of the shelf has no size yet, so this week's inventory is not the whole shelf.")
  })
})

describe("the answer, in words", () => {
  const beef = ITEMS[0]
  const on = (qty: number) => ({ onFile: true, qty, spend: 0, unreadable: [] as string[] })
  const scope = (rows: ReturnType<typeof figureRow>[], id = "all", name = "All stores") => ({
    id, name, cut: "week" as const, from: "", to: "", rows, totals: totalsOf(rows), opening: null, closing: null, leftOut: { rejected: { bills: 0, spend: 0 } }, unchecked: { bills: 0, spend: 0 },
  })
  const none = { kind: "no_count" as const }
  const counted = (qty: number) => ({ kind: "counted" as const, qty })

  it("four weeks with no inventories: the net, the biggest item each way, and never a part bigger than the whole", () => {
    const rows = [
      figureRow({ item: beef, recipe: "ok", bought: on(100), sold: 75, opening: none, closing: none, weeks: 4 }),
      // Rolls went the other way: 900 bought against 1,200 sold is $150 less.
      figureRow({ item: ITEMS[2], recipe: "ok", bought: on(900), sold: 1200, opening: none, closing: none, weeks: 4 }),
      { ...figureRow({ item: ITEMS[5], recipe: "ok", bought: on(2000), sold: 1000, opening: none, closing: none, weeks: 4 }), mostly: "Hollywood" },
    ]
    // Net $150: sauce +$200, beef +$100, rolls −$150. The sauce figure is larger than the net, and is said as its own.
    const said = summarySentence(scope(rows), "Over the last four weeks", 3)
    expect(said).toBe(
      "Over the last four weeks the three stores bought $150 more food than they sold. The biggest is House sauce, $200 more bought than sold, almost all at Hollywood. Potato rolls went the other way. We can't say what went missing until each store has an inventory at the start and end of a week.",
    )
    expect(said).not.toMatch(/most of it|on the shelf/i)
    const less = [figureRow({ item: beef, recipe: "ok", bought: on(50), sold: 75, opening: none, closing: none, weeks: 4 })]
    expect(summarySentence(scope(less, "s1", "Hollywood"), "Over the last four weeks", 3)).toBe(
      "Over the last four weeks Hollywood bought $100 less food than it sold. The biggest is Ground beef, $100 less bought than sold. We can't say what went missing until Hollywood has an inventory at the start and end of a week.",
    )
  })

  it("used against sold once both inventories are in", () => {
    const rows = [figureRow({ item: beef, recipe: "ok", bought: on(100), sold: 75, opening: counted(10), closing: counted(20), weeks: 1 })]
    expect(summarySentence(scope(rows, "all"), "In the week of 23–29 Nov", 3)).toBe(
      "In the week of 23–29 Nov the three stores used $60 more food than they sold, over the 1 item with an inventory at the start and end. The biggest is Ground beef, $60 more used than sold.",
    )
  })

  it("one week with no inventories gives no figure, and says why", () => {
    const rows = [figureRow({ item: beef, recipe: "ok", bought: on(100), sold: 75, opening: none, closing: none, weeks: 1 })]
    expect(summarySentence(scope(rows), "In the week of 23–29 Nov", 3)).toBe(
      "In the week of 23–29 Nov there is no difference to show for the three stores: one week of invoices against one week of sales is mostly delivery dates. Bought and sold are listed below; the last four weeks together say more.",
    )
  })

  it("nothing to compare is said, not shown as $0", () => {
    const rows = [figureRow({ item: beef, recipe: "ok", bought: { onFile: false, qty: 0, spend: 0, unreadable: [] }, sold: 75, opening: none, closing: none, weeks: 4 })]
    expect(summarySentence(scope(rows, "s2", "Glendale"), "Over the last four weeks", 3)).toBe(
      "Over the last four weeks nothing can be compared for Glendale yet. There are no invoices on file to set against what sold.",
    )
  })

  it("the caveats name the stores missing invoices, and what is never recorded", () => {
    const noBills = figureRow({ item: beef, recipe: "ok", bought: { onFile: false, qty: 0, spend: 0, unreadable: [] }, sold: 75, opening: none, closing: none, weeks: 4 })
    const ok = figureRow({ item: ITEMS[2], recipe: "ok", bought: on(10), sold: 5, opening: none, closing: none, weeks: 4 })
    expect(caveatLine([scope([noBills, noBills], "s1", "Glendale"), scope([noBills], "s2", "Van Nuys"), scope([ok], "s3", "Hollywood")])).toBe(
      "Glendale (2 items) and Van Nuys (1 item) are missing invoices, so those aren't included. Staff meals, comps and remakes aren't recorded, so they are part of any gap.",
    )
    expect(caveatLine([scope([noBills], "s1", "Glendale")])).toBe(
      "Glendale is missing invoices for 1 item, so those aren't included. Staff meals, comps and remakes aren't recorded, so they are part of any gap.",
    )
    expect(caveatLine([scope([ok], "s3", "Hollywood")])).toBe("Staff meals, comps and remakes aren't recorded, so they are part of any gap.")
  })
})
