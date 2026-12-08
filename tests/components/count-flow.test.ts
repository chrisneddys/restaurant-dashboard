import { describe, expect, it } from "vitest"
import { cleanTyped, parseTyped, sayQuarters, splitQuarters, unitWord } from "@/components/count-flow/count-flow"
import { addValues, sameValues, sayNumber } from "@/components/count-flow/numbers"

/**
 * What a typed count becomes. A slip here is stock that was on the shelf
 * saved as zero, or a tray counted twice, with nothing on screen to show it.
 */

describe("cleanTyped", () => {
  it("takes one decimal point and reads a comma as one", () => {
    expect(cleanTyped("2.5")).toBe("2.5")
    expect(cleanTyped("2,5")).toBe("2.5")
    expect(cleanTyped("2..5")).toBe("2.5")
    expect(cleanTyped("1,5,3")).toBe("1.53")
    expect(cleanTyped("12 cases")).toBe("12")
    expect(cleanTyped("-4")).toBe("4")
  })

  it("keeps the point one key at a time, the way a phone types: 1, then ., then 5 is 1.5, never 15", () => {
    let box = ""
    for (const key of ["1", ".", "5"]) box = cleanTyped(box + key)
    expect(box).toBe("1.5")
    box = ""
    for (const key of ["2", ",", "5"]) box = cleanTyped(box + key)
    expect(box).toBe("2.5")
  })
})

describe("unitWord and sayQuarters", () => {
  it("says one of something in the singular", () => {
    expect(unitWord("Cases", 1)).toBe("Case")
    expect(unitWord("Boxes", 1)).toBe("Box")
    expect(unitWord("Bags", 1)).toBe("Bag")
    expect(unitWord("Cases", 2)).toBe("Cases")
    expect(unitWord("Trays of patties", 1)).toBe("Tray of patties")
    expect(unitWord("Cases of sauce bags", 1)).toBe("Case of sauce bags")
    expect(unitWord("Sauce bottles", 1)).toBe("Sauce bottle")
    expect(unitWord("Loose sauce bags", 1)).toBe("Loose sauce bag")
    expect(unitWord("Trays of patties", 2)).toBe("Trays of patties")
  })

  it("says a part of one in the singular too, and nothing or more than one in the plural", () => {
    expect(unitWord("Cases", 0.5)).toBe("Case")
    expect(unitWord("Trays of patties", 0.25)).toBe("Tray of patties")
    expect(unitWord("Sleeves", 0.75)).toBe("Sleeve")
    expect(unitWord("Cases", 1.5)).toBe("Cases")
    expect(unitWord("Cases", 0)).toBe("Cases")
  })

  it("says a quarter the same way everywhere, and any other number as typed", () => {
    expect(sayNumber(1.75)).toBe("1¾")
    expect(sayNumber(0.5)).toBe("½")
    expect(sayNumber(12)).toBe("12")
    expect(sayNumber(1.9)).toBe("1.9")
    expect(sayNumber(2.33)).toBe("2.33")
  })

  it("says a part-full box the way people do", () => {
    expect(sayQuarters(2.75)).toBe("2¾")
    expect(sayQuarters(0.5)).toBe("½")
    expect(sayQuarters(3)).toBe("3")
  })
})

describe("parseTyped", () => {
  it("reads an empty box as nothing typed, never as zero", () => {
    expect(parseTyped("")).toBeNull()
    expect(parseTyped("  ")).toBeNull()
    expect(parseTyped(undefined)).toBeNull()
    expect(parseTyped("0")).toBe(0)
  })

  it("reads numbers, and flags anything else instead of saving zero", () => {
    expect(parseTyped("12")).toBe(12)
    expect(parseTyped("2.5")).toBe(2.5)
    expect(parseTyped(".5")).toBe(0.5)
    expect(parseTyped("3.")).toBe(3)
    expect(parseTyped(".")).toBeNaN()
    expect(parseTyped("2..5")).toBeNaN()
    expect(parseTyped("1,000")).toBeNaN()
  })
})

describe("splitQuarters", () => {
  it("puts a saved number back as a whole part and a quarter", () => {
    expect(splitQuarters(0)).toEqual({ whole: 0, frac: 0 })
    expect(splitQuarters(3)).toEqual({ whole: 3, frac: 0 })
    expect(splitQuarters(1.5)).toEqual({ whole: 1, frac: 0.5 })
    expect(splitQuarters(0.75)).toEqual({ whole: 0, frac: 0.75 })
  })

  it("rounds a number that is not a quarter to the nearest one, carrying into the whole", () => {
    expect(splitQuarters(1.9)).toEqual({ whole: 2, frac: 0 })
    expect(splitQuarters(1.3)).toEqual({ whole: 1, frac: 0.25 })
  })
})

describe("adding what was found to what was counted", () => {
  it("adds box by box, and onto nothing when the item was not counted", () => {
    expect(addValues([2, 4], [1, 0])).toEqual([3, 4])
    expect(addValues([1.5, 0], [0.25, 2])).toEqual([1.75, 2])
    expect(addValues(null, [1, 0.5])).toEqual([1, 0.5])
    // No float dust: 0.1 + 0.2 is 0.3.
    expect(addValues([0.1], [0.2])).toEqual([0.3])
  })

  it("knows the same numbers, and that not counted is only the same as not counted", () => {
    expect(sameValues([2, 4], [2, 4])).toBe(true)
    expect(sameValues([2, 4], [2, 5])).toBe(false)
    expect(sameValues([0, 0], null)).toBe(false)
    expect(sameValues(null, undefined)).toBe(true)
  })
})
