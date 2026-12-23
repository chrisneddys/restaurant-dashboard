import { describe, expect, it } from "vitest"
import { costFromTyped, priceAsTyped } from "@/lib/counter/ingredient-price-form"

describe("the price box asks about what is bought and stores the recipe unit's cost", () => {
  it.each([
    ["a 500 ml bottle", 0.0032808, 500, "1.6404"],
    ["a sleeve of 160 slices", 0.11, 160, "17.6"],
    ["a box of 960 slices", 0.0385, 960, "36.96"],
    ["a pound, stored by the pound", 4.39, 1, "4.39"],
  ])("%s: the same real price stores the same number", (_, stored, per, typed) => {
    expect(priceAsTyped(stored, per)).toBe(typed)
    expect(costFromTyped(typed, per)).toBe(stored)
  })

  it("stores $106 a box of 960 slices as the cost of one slice", () => {
    expect(costFromTyped("$106.00", 960)).toBeCloseTo(106 / 960, 10)
    expect(costFromTyped("1,060", 960)).toBeCloseTo(1060 / 960, 10)
  })

  it("tells an empty box from one that is not a price", () => {
    expect(costFromTyped("  ", 160)).toBeNull()
    expect(costFromTyped("abc", 160)).toBeNaN()
    expect(costFromTyped("-4", 160)).toBeNaN()
    expect(priceAsTyped(null, 160)).toBe("")
  })
})
