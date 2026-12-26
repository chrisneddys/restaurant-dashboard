import { describe, expect, it, vi } from "vitest"
// Only the pure functions are tested; the client would ask for a database.
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import type { Layer } from "@/lib/counter/count-layers"
import { resolveLayers } from "@/lib/counter/count-layers"
import { followedFactor, packCopies, siblingLayers } from "@/lib/counter/pack-copies"
import { boughtWords, caseNote, caseOf, shownUnit, recipeUnitWords } from "@/lib/counter/shown-unit"

const layers = (unit: string, ...rows: Array<[string, number, string, boolean?]>): Layer[] => {
  const r = resolveLayers(rows.map(([label, qty, of, say]) => ({ label, qty, of, ...(say ? { say } : {}) })), unit)
  if (!r.ok) throw new Error(r.error)
  return r.layers
}
const cheese = (perSleeve: number, sleeves = 6) => layers("each", ["Cases", sleeves, "Sleeves"], ["Sleeves", perSleeve, "each"])

describe("an edit in Items & sizes reaches the copies", () => {
  it("moves the stored case and a vendor link taught by the head", () => {
    const before = layers("leaf", ["Cases", 12, "Heads"], ["Heads", 19, "leaf"])
    const after = layers("leaf", ["Cases", 12, "Heads"], ["Heads", 20, "leaf"])
    const c = packCopies({ before, after, recipeUnit: "leaf", ingredient: { caseUnit: "CS", recipeUnitsPerCase: null, innerPacksPerCase: null } })
    expect(c.recipeUnitsPerCase).toBe(240)
    expect(followedFactor({ fromUnit: "each", conversionFactor: 19 }, c.factors)).toBe(20)
    expect(followedFactor({ fromUnit: "CS", conversionFactor: 1 }, c.factors)).toBeNull()
  })

  it("leaves cheese's 1 lb = 32 slices and its by-the-pound case alone", () => {
    const c = packCopies({ before: cheese(160), after: cheese(120), recipeUnit: "each", ingredient: { caseUnit: "LB", recipeUnitsPerCase: 32, innerPacksPerCase: null } })
    expect(c.recipeUnitsPerCase).toBeNull()
    expect(followedFactor({ fromUnit: "LB", conversionFactor: 32 }, c.factors)).toBeNull()
  })

  it("changes nothing when only a name or the word picked changed", () => {
    const c = packCopies({ before: cheese(160), after: cheese(160).map((l, i) => ({ ...l, say: i === 0 })), recipeUnit: "each", ingredient: { caseUnit: "CS", recipeUnitsPerCase: null, innerPacksPerCase: null } })
    expect(c).toEqual({ recipeUnitsPerCase: null, innerPacksPerCase: null, factors: [] })
  })

  it("keeps packs per case in step with the list", () => {
    const before = layers("each", ["Cases", 9, "Bags"], ["Bags", 8, "each"])
    const after = layers("each", ["Cases", 12, "Bags"], ["Bags", 8, "each"])
    expect(packCopies({ before, after, recipeUnit: "each", ingredient: { caseUnit: "CS", recipeUnitsPerCase: null, innerPacksPerCase: 9 } })).toMatchObject({ recipeUnitsPerCase: 96, innerPacksPerCase: 12 })
  })
})

describe("an item billed one at a time, or kept in two places", () => {
  it("a bucket billed EA follows the bucket, never the case of buckets", () => {
    const list = (buckets: number, chips: number) => layers("chip", ["Cases", buckets, "Buckets"], ["Buckets", chips, "chip"])
    const ingredient = { caseUnit: "EA", recipeUnitsPerCase: 2700, innerPacksPerCase: null }
    expect(packCopies({ before: list(4, 2700), after: list(6, 2700), recipeUnit: "chip", ingredient }).recipeUnitsPerCase).toBeNull()
    expect(packCopies({ before: list(4, 2700), after: list(4, 2500), recipeUnit: "chip", ingredient }).recipeUnitsPerCase).toBe(2500)
  })

  it("the other area takes the new size and word, and keeps its own boxes", () => {
    const line = layers("each", ["Sleeves", 160, "each"], ["Loose", 1, "each"])
    const after = layers("each", ["Cases", 5, "Sleeves"], ["Sleeves", 120, "each", true])
    expect(siblingLayers(line, after, "each")).toMatchObject([{ label: "Sleeves", per: 120, say: true }, { label: "Loose", per: 1 }])
    const walkIn = layers("each", ["Cases", 960, "each"])
    expect(siblingLayers(walkIn, after, "each")).toMatchObject([{ label: "Cases", qty: 600, of: "each", per: 600 }])
    expect(siblingLayers(after, after, "each")).toBeNull()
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

it("says ten of them as cases when the list's label is the singular \"Case\"", () => {
  const box = caseOf({ recipeUnit: "fl oz", layers: [[{ label: "Case", qty: 768, of: "fl oz", per: 768 }, { label: "Opened", qty: 1, of: "fl oz", per: 1 }]] })
  expect(box).toMatchObject({ one: "case", noun: "cases" })
  expect(boughtWords(7680, { noun: "fl oz", one: "fl oz", per: 1, whole: false }, box)).toBe("10 cases")
})
