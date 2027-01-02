import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { MAX_LAYERS, resolveLayers, shelfTotal, unconverted } from "@/lib/counter/count-layers"
import { packCopies } from "@/lib/counter/pack-copies"
import { boughtAsOf } from "@/lib/counter/ready-cups"
import { caseOf } from "@/lib/counter/shown-unit"

const SAUCE = { ingredientId: "sauce", rawName: "chris & eddy's house sauce", unit: "oz" }
const CUPS = { id: "cups", name: "chris & eddy's house sauce cup 1.5 oz", recipeUnit: "each", caseUnit: "CS", recipeUnitsPerCase: 180 }

const LAYERS = [
  { label: "Cases of sauce bags", qty: 4, of: "Loose sauce bags" },
  { label: "Loose sauce bags", qty: 64, of: "oz" },
  { label: "Sauce bottles", qty: 37.9, of: "oz", quarters: true },
  { label: "Cup buckets", qty: 0, of: "oz", quarters: true, unsized: true },
  { label: "Cases of bought cups", qty: 270, of: "oz" },
]

describe("ready-filled sauce cups count as house sauce", () => {
  it("a bought cup is 1.5 oz of the listed house sauce", () => {
    expect(boughtAsOf([SAUCE], [CUPS]).get("cups")).toMatchObject({ ingredientId: "sauce", per: 1.5, unit: "each" })
  })
  it("says it in the listed item's own unit", () => {
    expect(boughtAsOf([{ ...SAUCE, unit: "lb" }], [CUPS]).get("cups")!.per).toBeCloseTo(1.5 / 16)
  })
  it("changes nothing while the cups are on the list themselves, or the sauce is not", () => {
    expect(boughtAsOf([SAUCE, { ingredientId: "cups", rawName: CUPS.name, unit: "each" }], [CUPS]).size).toBe(0)
    expect(boughtAsOf([], [CUPS]).size).toBe(0)
  })
})

describe("house sauce in five boxes", () => {
  const r = resolveLayers(LAYERS, "oz")
  const layers = r.ok ? r.layers : []
  it("adds bags, bottles and bought cups up, and says a bucket has no size", () => {
    expect(layers).toHaveLength(MAX_LAYERS)
    expect(shelfTotal(layers, [1, 2, 3, 0, 1])).toBeCloseTo(256 + 128 + 113.7 + 270)
    expect(unconverted(layers, [1, 2, 3, 1, 0])).toBe("1 Cup buckets")
  })
  it("is still bought by the case of bags, though a case of cups holds more", () => {
    expect(caseOf({ recipeUnit: "oz", layers: [LAYERS.map((l, i) => ({ ...l, per: layers[i].per }))] })?.per).toBe(256)
  })
  it("a new case size counts the bags in it, never the bought cups", () => {
    const after = resolveLayers([{ ...LAYERS[0], qty: 6 }, ...LAYERS.slice(1)], "oz")
    const copies = packCopies({ before: layers, after: after.ok ? after.layers : [], recipeUnit: "oz", ingredient: { caseUnit: "CS", recipeUnitsPerCase: 256, innerPacksPerCase: 4 } })
    expect(copies).toMatchObject({ recipeUnitsPerCase: 384, innerPacksPerCase: 6 })
  })
})
