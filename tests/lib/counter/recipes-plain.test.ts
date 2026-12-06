import { describe, expect, it, vi } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {} }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { plainOf, toppingsOf, type RecipeData, type RecipeRow } from "@/lib/counter/adapters/recipes"

const row = (id: string, o: Partial<RecipeRow> = {}): RecipeRow => ({
  id,
  name: id,
  category: "Burgers",
  sellable: true,
  confirmed: true,
  lines: 3,
  usedIn: 0,
  cost: 2.37,
  plate: 2.37,
  bookedCost: 0,
  margin: 70,
  partial: false,
  emptyWalk: false,
  price: 7.99,
  soldQty: 100,
  revenue: 799,
  partialDays: 0,
  topping: false,
  removal: false,
  uses: 0,
  ...o,
})
const data = (rows: RecipeRow[]): RecipeData =>
  ({ rows, addedRecently: 0, rangeLabel: "Nov 9 – 15", today: new Date("2026-11-19") }) as RecipeData

describe("recipes made plain", () => {
  it("says how much rests on unconfirmed and $0 recipes, and points at the biggest", () => {
    const p = plainOf(
      data([
        row("Signature Slider", { revenue: 5000 }),
        row("Lemonade", { confirmed: false, category: "Drinks", revenue: 3200, cost: 0.41, plate: 0.41 }),
        row("Mystery Shake", { confirmed: false, emptyWalk: true, cost: 0, plate: null, revenue: 0 }),
        row("House sauce", { sellable: false, usedIn: 4 }),
      ]),
    )
    expect(p.sentence).toBe(
      "4 recipes. 2 are confirmed. 2 that sold aren't confirmed yet but are costing real plates, $3,200 of sales over Nov 9 – 15. 1 recipe costs $0 because no line on it has a price.",
    )
    expect(p.big).toEqual({ label: "Confirmed", value: "2 of 4", sub: "2 unconfirmed · on $3,200 of sales" })
    expect(p.needs.map((n) => [n.key, n.act, n.href])).toEqual([
      ["zero", "Fix", "/dashboard/recipes/Mystery Shake"],
      ["confirm", "Confirm", "/dashboard/recipes/Lemonade"],
    ])
    expect(p.rows.map((r) => [r.name, r.detail, r.cost, r.tone])).toEqual([
      ["Signature Slider", "Burgers · confirmed", "$2.37", "good"],
      ["Lemonade", "Drinks · not confirmed", "$0.41", "warn"],
      ["Mystery Shake", "Burgers · not confirmed", "$0, no price", "bad"],
    ])
    expect(p.components).toBe(1)
  })

  it("with every recipe confirmed, asks for nothing", () => {
    const p = plainOf(data([row("Slider")]))
    expect(p.sentence).toBe("1 recipe. All are confirmed.")
    expect(p.needs).toEqual([])
    expect(p.big.sub).toBe("every recipe is confirmed")
  })
})

describe("recipes toppings tab", () => {
  const topping = (id: string, o: Partial<RecipeRow> = {}) =>
    row(id, { category: "Modifier", sellable: false, topping: true, soldQty: 0, revenue: 0, ...o })

  it("costs each topping at today's price times how often it was rung, biggest first", () => {
    const t = toppingsOf(
      data([
        row("Double Slider", { bookedCost: 1000 }),
        topping("Mod: Add Lettuce", { cost: 0.15, uses: 1000 }),
        topping("Mod: Add Tomato", { cost: 0.16, uses: 2000 }),
        topping("Mod: Remove Cheese", { removal: true, cost: 0, uses: 50 }),
        topping("Mod: Add Pickles", { cost: null, partial: true, uses: 10 }),
        topping("Mod: Extra Crispy", { cost: 0, uses: 0, lines: 0, emptyWalk: true }),
      ]),
    )
    expect(t.rows.map((r) => r.name)).toEqual([
      "Add Tomato",
      "Add Lettuce",
      "Remove Cheese",
      "Add Pickles",
      "Extra Crispy",
    ])
    expect(t.big.value).toBe("$470")
    expect(t.rows[0]).toMatchObject({ each: "$0.16", total: "$320", detail: "2,000 rung" })
    expect(t.rows[2]).toMatchObject({ each: "Taken off the plate", total: "—" })
    expect(t.rows[3]).toMatchObject({ each: "Missing a price", tone: "bad" })
    expect(t.rows[4]).toMatchObject({ detail: "not rung in range", each: "Adds nothing" })
    expect(t.unpriced).toBe(1)
    expect(t.sentence).toContain("47.0% of the food cost booked")
  })

  it("labels a hand-set credit and says the total is a floor when add-ons have no recipe", () => {
    const t = toppingsOf({
      ...data([topping("Mod: Loaded Plain", { cost: -0.0701, uses: 10, lines: 0, emptyWalk: true })]),
      unmappedModifierUses: 130,
    })
    expect(t.rows[0].each).toBe("$0.07 credit, set by hand")
    expect(t.sentence).toContain("130 more were rung on add-ons with no recipe yet")
  })

  it("says so when nothing was rung", () => {
    const t = toppingsOf(data([topping("Mod: Add Lettuce", { cost: 0.15, uses: 0 })]))
    expect(t.sentence).toBe("No topping or add-on was rung over Nov 9 – 15.")
  })
})
