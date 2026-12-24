import { describe, expect, it, vi } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {} }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { countChannelWeeks, unitsPerRecipe, weekWindow, type ChannelRows, type UnitRecipe } from "@/lib/counter/channel-units"
import { channelsOf } from "@/lib/counter/adapters/product-mix-channels"

const r = (id: string, itemName: string, category: string, parts: Array<[string, number]> = []): UnitRecipe => ({
  id,
  itemName,
  category,
  parts: parts.map(([recipeId, quantity]) => ({ recipeId, quantity })),
})

// The live menu's shape, 2026-12-22.
const RECIPES = [
  r("double", "Double Slider", "A La Carte"),
  r("triple", "Triple Slider", "A La Carte"),
  r("quad", "The Quad", "Secret Menu"),
  r("reverse", "The Reverse Bun", "Secret Menu", [["double", 1]]),
  r("patty", "Single Patty", "A La Carte"),
  r("fries", "Straight Cut Fries", "A La Carte"),
  r("loaded", "Loaded Fries", "A La Carte", [["onion", 2], ["fries", 1]]),
  r("onion", "Mod: Add Grilled Onion", "Modifier"),
  r("sauce", "Extra Chris N Eddy's Sauce", "On The Side"),
  r("gc", "Grilled Cheese", "On The Side"),
  r("gc2", "2 Grilled Cheeses and Fries", "Combos", [["gc", 2], ["sauce", 1], ["fries", 1]]),
  r("one", "1 Slider Combo", "Combos", [["double", 1], ["fries", 1], ["sauce", 1]]),
  r("two", "2 Slider Combo", "Combos", [["double", 2], ["fries", 1]]),
  r("pack", "The Triple Pack", "Combos", [["fries", 1], ["double", 3]]),
  r("family", "The Family Box", "Combos", [["two", 2]]),
  r("deal", "Slider Fries & Drink Meal Deal", "Slider and Fries Combos", [["one", 1]]),
  r("bare", "New Slider and Fries", "Combos"),
  r("coke", "Diet Coke (20 oz cup)", "Drinks"),
  r("shake", "Vanilla Shake (20 oz cup)", "Shakes"),
]
const zero = { sliders: 0, fries: 0, drinks: 0, shakes: 0, grilledCheese: 0 }

describe("what one of each item counts as", () => {
  const per = unitsPerRecipe(RECIPES)
  it.each([
    ["double", { sliders: 1 }],
    ["triple", { sliders: 1 }],
    ["quad", { sliders: 1 }],
    ["reverse", { sliders: 1 }],
    ["patty", {}],
    ["fries", { fries: 1 }],
    ["loaded", { fries: 1 }],
    ["gc", { grilledCheese: 1 }],
    ["gc2", { grilledCheese: 2, fries: 1 }],
    ["pack", { sliders: 3, fries: 1 }],
    ["family", { sliders: 4, fries: 2 }],
    ["deal", { sliders: 1, fries: 1 }],
    ["bare", {}],
    ["coke", { drinks: 1 }],
    ["shake", { shakes: 1 }],
  ])("%s", (id, want) => {
    expect(per.get(id)).toEqual({ ...zero, ...want })
  })

  it("does not hang on a recipe that contains itself", () => {
    expect(unitsPerRecipe([r("a", "A", "x", [["b", 1]]), r("b", "B", "x", [["a", 1]])]).get("a")).toEqual(zero)
  })
})

describe("the weeks", () => {
  it("are the last 8 full weeks, Monday 5 am to Monday 5 am", () => {
    const w = weekWindow(new Date("2026-12-22T04:41:00Z"))
    expect(w.keys).toHaveLength(8)
    expect(w.keys[0]).toBe("2026-10-26")
    expect(w.keys[7]).toBe("2026-12-14")
    expect(w.from.toISOString()).toBe("2026-10-26T05:00:00.000Z")
    expect(w.to.toISOString()).toBe("2026-12-21T05:00:00.000Z")
  })
  it("do not end until Monday 5 am", () => {
    expect(weekWindow(new Date("2026-12-21T04:59:00Z")).keys[7]).toBe("2026-12-07")
    expect(weekWindow(new Date("2026-12-21T05:00:00Z")).keys[7]).toBe("2026-12-14")
  })
})

describe("the count", () => {
  const week = "2026-11-23"
  const rows: ChannelRows = {
    recipes: RECIPES,
    mappings: [
      { storeId: "s1", otterItemName: "Meal Deal", recipeId: "deal" },
      { storeId: "s1", otterItemName: "Family", recipeId: "family" },
      { storeId: "s2", otterItemName: "Family", recipeId: "fries" },
    ],
    items: [
      { week, storeId: "s1", platform: "ubereats", name: "Meal Deal", qty: 10 },
      { week, storeId: "s1", platform: "css-pos", name: "Family", qty: 1 },
      { week, storeId: "s2", platform: "d2c-eater-website", name: "Family", qty: 1 },
      { week, storeId: "s1", platform: "grubhub", name: "Family", qty: 99 },
      { week, storeId: "s1", platform: "doordash", name: "Open item #1", qty: 2 },
    ],
    comboDrinks: [
      { week, platform: "ubereats", shake: false, qty: 7 },
      { week, platform: "ubereats", shake: true, qty: 3 },
    ],
    sales: [
      { week, platform: "css-pos", amount: 100 },
      { week, platform: "d2c-eater-website", amount: 60 },
      { week, platform: "ubereats", amount: 150.4 },
      { week, platform: "grubhub", amount: 999 },
    ],
  }

  it("splits combos, takes the meal deal's drink from the order, and leaves Grubhub out", () => {
    const [w] = countChannelWeeks([week], rows)
    expect(w.units.uber).toEqual({ ...zero, sliders: 10, fries: 10, drinks: 7, shakes: 3 })
    // One store's "Family" is a box, the other's is fries: a name means what its store says.
    expect(w.units.restaurant).toEqual({ ...zero, sliders: 4, fries: 3 })
    expect(w.sales).toEqual({ restaurant: 160, uber: 150.4, doordash: 0 })
    expect(w.unlinked).toBe(2)
  })

  it("says who sold the most and who brought in the most", () => {
    const { weeks, bars } = channelsOf(countChannelWeeks([week, "2026-11-30"], rows))
    expect(weeks[0].sentence).toBe(
      "From Nov 23 to Nov 29, Uber Eats sold the most sliders: 10 of 14. In-house and own web had the most menu sales, $160.",
    )
    expect(weeks[0].rows[0]).toEqual({ key: "sliders", label: "Sliders", restaurant: "4", uber: "10", doordash: "0", total: "14" })
    expect(weeks[0].unlinked).toBe("2 items have no recipe linked, so they are not counted here.")
    expect(weeks[1].sentence).toBe("No orders came in from Nov 30 to Dec 6.")
    expect(bars[1].weeks[0]).toMatchObject({ label: "11/23", value: 10, top: "10" })
  })
})

/**
 * The week the owner counted by hand (2026-12-06), from the live orders:
 * item's recipe, then how many Restaurant, Uber and DoorDash sold.
 */
const OWNER_WEEK: Array<[string, number, number, number]> = [
  ["Double Slider", 215, 1542, 588],
  ["Single Slider", 89, 65, 78],
  ["Triple Slider", 21, 14, 19],
  ["The Quad", 0, 16, 16],
  ["The Reverse Bun", 3, 32, 17],
  ["Single Patty", 7, 0, 0],
  ["1 Slider Combo", 834, 37, 147],
  ["2 Slider Combo", 927, 115, 238],
  ["Combo 3", 36, 37, 86],
  ["Value Combo", 1, 0, 0],
  ["The Family Box", 4, 10, 14],
  ["The Triple Pack", 1, 5, 55],
  ["Slider Fries & Drink Meal Deal", 0, 1087, 0],
]

it("comes out at the owner's own numbers for Nov 23 to 29: 3,108 / 3,152 / 1,734 sliders", () => {
  const week = "2026-11-23"
  const recipes = [
    ...RECIPES,
    r("single", "Single Slider", "A La Carte"),
    r("three", "Combo 3", "Combos", [["triple", 2], ["fries", 1]]),
    r("value", "Value Combo", "Combos", [["one", 1]]),
  ]
  const [w] = countChannelWeeks([week], {
    recipes,
    mappings: recipes.map((x) => ({ storeId: "s1", otterItemName: x.itemName, recipeId: x.id })),
    items: OWNER_WEEK.flatMap(([name, ...sold]) =>
      ["css-pos", "ubereats", "doordash"].map((platform, i) => ({ week, storeId: "s1", platform, name, qty: sold[i] })),
    ),
    comboDrinks: [],
    sales: [],
  })
  expect(w.unlinked).toBe(0)
  expect([w.units.restaurant.sliders, w.units.uber.sliders, w.units.doordash.sliders]).toEqual([3108, 3152, 1734])
})
