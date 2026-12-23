import { describe, expect, it } from "vitest"
import type { Layer } from "@/lib/counter/count-layers"
import { resolveLayers } from "@/lib/counter/count-layers"
import { followedFactor, packCopies } from "@/lib/counter/pack-copies"
import { boughtWords, caseNote, caseOf, shownUnit, recipeUnitWords } from "@/lib/counter/shown-unit"

const layers = (unit: string, ...rows: Array<[string, number, string, boolean?]>): Layer[] => {
  const r = resolveLayers(rows.map(([label, qty, of, say]) => ({ label, qty, of, ...(say ? { say } : {}) })), unit)
  if (!r.ok) throw new Error(r.error)
  return r.layers
}
const cheese = (perSleeve: number, sleeves = 6) => layers("each", ["Cases", sleeves, "Sleeves"], ["Sleeves", perSleeve, "each"])

describe("an edit in Sizes & list reaches the copies", () => {
  it("moves the stored case and a vendor link taught by the head", () => {
    const before = layers("leaf", ["Cases", 12, "Heads"], ["Heads", 19, "leaf"])
    const after = layers("leaf", ["Cases", 12, "Heads"], ["Heads", 20, "leaf"])
    const c = packCopies({ before, after, recipeUnit: "leaf", ingredient: { caseUnit: "CS", innerPacksPerCase: null } })
    expect(c.recipeUnitsPerCase).toBe(240)
    expect(followedFactor({ fromUnit: "each", conversionFactor: 19 }, c.factors)).toBe(20)
    expect(followedFactor({ fromUnit: "CS", conversionFactor: 1 }, c.factors)).toBeNull()
  })

  it("leaves cheese's 1 lb = 32 slices and its by-the-pound case alone", () => {
    const c = packCopies({ before: cheese(160), after: cheese(120), recipeUnit: "each", ingredient: { caseUnit: "LB", innerPacksPerCase: null } })
    expect(c.recipeUnitsPerCase).toBeNull()
    expect(followedFactor({ fromUnit: "LB", conversionFactor: 32 }, c.factors)).toBeNull()
  })

  it("changes nothing when only a name or the word picked changed", () => {
    const c = packCopies({ before: cheese(160), after: cheese(160).map((l, i) => ({ ...l, say: i === 0 })), recipeUnit: "each", ingredient: { caseUnit: "CS", innerPacksPerCase: null } })
    expect(c).toEqual({ recipeUnitsPerCase: null, innerPacksPerCase: null, factors: [] })
  })

  it("keeps packs per case in step with the list", () => {
    const before = layers("each", ["Cases", 9, "Bags"], ["Bags", 8, "each"])
    const after = layers("each", ["Cases", 12, "Bags"], ["Bags", 8, "each"])
    expect(packCopies({ before, after, recipeUnit: "each", ingredient: { caseUnit: "CS", innerPacksPerCase: 9 } })).toMatchObject({ recipeUnitsPerCase: 96, innerPacksPerCase: 12 })
  })
})

describe("cheese said the way it comes", () => {
  const item = { name: "american cheese yellow 160", recipeUnit: "each", layers: [cheese(160)] }
  const unit = shownUnit(item)
  const box = caseOf(item)
  it("is sleeves on the shelf, cases on a bill, and a slice in a recipe", () => {
    expect(unit).toMatchObject({ noun: "sleeves", one: "sleeve", per: 160 })
    expect(boughtWords(240 * 32, unit, box)).toBe("8 cases")
    expect(boughtWords(960 * 2 + 160 * 3, unit, box)).toBe("2 cases and 3 sleeves")
    expect(boughtWords(480, unit, box)).toBe("3 sleeves")
    expect(caseNote(unit, box)).toBe("1 case = 6 sleeves")
    expect(recipeUnitWords(item)).toMatchObject({ one: "slice", per: 1 })
  })
  it("follows the box the owner picks, over the built-in word", () => {
    const picked = layers("each", ["Boxes", 6, "Sleeves", true], ["Sleeves", 160, "each"])
    expect(shownUnit({ ...item, layers: [picked] })).toMatchObject({ noun: "boxes", one: "box", per: 960 })
  })
  it("weighed beef still reads as whole cases", () => {
    const beef = { recipeUnit: "lb", layers: [layers("lb", ["Cases", 80.4, "lb"])] }
    expect(boughtWords(559.73, { noun: "lb", one: "lb", per: 1, whole: false }, caseOf(beef))).toBe("7 cases")
  })
})
