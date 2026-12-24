import { describe, expect, it } from "vitest"
import { ingredientsPlainOf, weeklySeries, type IngredientsPlainInput, type SpendCell } from "@/lib/counter/ingredients-plain"
import type { PricedReading } from "@/lib/counter/price-move"
import type { ShownMove } from "@/lib/counter/shown-unit"

const DAY = new Date("2026-11-28T00:00:00.000Z")
const ago = (n: number) => new Date(DAY.getTime() - n * 86_400_000)

const reading = (daysAgo: number, cost: number): PricedReading => ({ at: ago(daysAgo), cost, qty: 10, key: "sku", shape: 1 })

function move(over: Partial<ShownMove> & { id: string; name: string }): ShownMove {
  return {
    recipeUnit: "lb",
    recipes: 2,
    latest: 1,
    latestAt: ago(0),
    setAside: [],
    baseline: 1,
    move: 0,
    volume30: 100,
    boughtText: "100 lb",
    impact30: 0,
    held: false,
    readings: [reading(70, 1), reading(30, 1), reading(0, 1)],
    packVaries: false,
    ...over,
  }
}

const cell = (over: Partial<SpendCell>): SpendCell => ({
  ago: 1,
  storeName: "Hollywood",
  vendor: "Sysco",
  group: "Meat",
  matched: true,
  spend: 100,
  ...over,
})

const input = (over: Partial<IngredientsPlainInput> = {}): IngredientsPlainInput => ({
  day: DAY,
  total: 10,
  costed: 8,
  recipes: 5,
  moves: [],
  spend: [cell({ ago: 1, spend: 1100 }), cell({ ago: 40, spend: 1000 }), cell({ ago: 70, spend: 500 })],
  pantry: [],
  unmatched: { lines: 0, spend: 0, products: 0, biggest: null },
  ...over,
})

describe("ingredients made plain", () => {
  it("takes a move and its money from price-move, never recomputing them", () => {
    // Deliberately inconsistent with the readings: the builder must print the
    // shared function's move and impact, not work its own out of the line.
    const beef = move({ id: "beef", name: "ground beef fine grnd 73/27", latest: 3.56, baseline: 3.67, move: -0.03, impact30: -803 })
    const tom = move({ id: "tom", name: "imported fresh tomato bulk", latest: 3.2, baseline: 1.6, move: 1.0, impact30: 345 })
    const p = ingredientsPlainOf(input({ moves: [beef, tom] }))

    expect(p.sentence).toBe(
      "Ground beef is 3% cheaper than usual, saving about $803 a month. Tomatoes cost 100% more than usual, about $345 a month.",
    )
    expect(p.movers.map((m) => m.id)).toEqual(["beef", "tom"]) // by money, not by percent
    expect(p.up[0].impactText).toBe("+$345")
    expect(p.down[0].impactText).toBe("−$803")
  })

  it("leaves out held moves and pack-size changes, and lists them to fix", () => {
    const fries = move({ id: "fries", name: "lamb potato fry ss 1/4", move: 0.6, impact30: 900, latest: 1.6, packVaries: true })
    const odd = move({ id: "odd", name: "napkin dispenser", move: 4, impact30: 50, latest: 5, held: true })
    const p = ingredientsPlainOf(input({ moves: [fries, odd] }))

    expect(p.movers.map((m) => m.id)).toEqual(["fries"])
    expect(p.fixes.find((f) => f.key === "odd")?.what).toBe("2 prices look wrong")
    expect(p.fixes.find((f) => f.key === "odd")?.why).toContain("Fries")
  })

  it("says prices are steady when nothing moved 2% or more", () => {
    const p = ingredientsPlainOf(input({ moves: [move({ id: "a", name: "butter", move: 0.01, impact30: 4 })] }))
    expect(p.sentence).toBe("Prices are steady: nothing you buy is more than 2% from its usual price.")
    expect(p.heldCount).toBe(1)
  })

  it("compares the last 30 days with the 30 before", () => {
    const p = ingredientsPlainOf(input())
    expect(p.big.value).toBe("$1,100")
    expect(p.big.vs).toEqual({ change: "▲ 10%", tone: "flat", against: "against the 30 days before ($1,000)" })
  })

  it("labels a missing comparison rather than printing one against $0", () => {
    const p = ingredientsPlainOf(input({ spend: [cell({ ago: 3, spend: 200 })] }))
    expect(p.big.vs).toBeUndefined()
    expect(p.big.missing).toBe("Not 60 days of invoices yet to compare")
  })

  it("keeps unmatched lines as their own slice, never inside a group", () => {
    const p = ingredientsPlainOf(
      input({ spend: [cell({ spend: 600 }), cell({ matched: false, group: null, spend: 400 }), cell({ ago: 59, spend: 1 })] }),
    )
    expect(p.mix.map((m) => [m.name, m.value])).toEqual([
      ["Meat", "$600"],
      ["Not matched yet", "$400"],
    ])
  })

  it("draws 12 weeks of spend ending on the business day", () => {
    const p = ingredientsPlainOf(input())
    expect(p.weeks).toHaveLength(12)
    expect(p.weeks[11].label).toBe("Nov 22")
    expect(p.weeks[11].value).toBe(1100)
    expect(p.weeks[0].label).toBe("Sep 6")
  })

  it("names what has no cost and what is unmatched in the status line", () => {
    const p = ingredientsPlainOf(input({ unmatched: { lines: 13, spend: 3513, products: 1, biggest: "Ground Beef Halal" } }))
    expect(p.statuses.map((s) => s.text)).toEqual(["2 ingredients without a cost", "$3,513 of lines not matched"])
    expect(p.fixes[0].what).toBe("13 invoice lines match no ingredient")
  })
})

describe("weeklySeries", () => {
  it("carries a price forward through weeks with no invoice, and starts from the oldest reading", () => {
    const s = weeklySeries({ readings: [reading(100, 2), reading(20, 3), reading(1, 4)] }, DAY)
    expect(s).toHaveLength(12)
    expect(s[0]).toBe(2) // before any invoice in the 12 weeks: the oldest reading
    expect(s[9]).toBe(3) // 20 days ago is week 2 back
    expect(s[10]).toBe(3) // carried forward
    expect(s[11]).toBe(4)
  })
})
