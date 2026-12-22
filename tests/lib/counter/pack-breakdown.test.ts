import { describe, expect, it } from "vitest"
import { packBreakdown } from "@/lib/counter/pack-breakdown"

const NOTE = "Slicer test 9 Dec 2026, 18 tomatoes in two rounds: 77% usable, 17.7 g a slice, 8.7 slices a tomato."
const heads = { noun: "heads", one: "head", per: 20, whole: false }
const lb = { noun: "lb", one: "lb", per: 1, whole: false }
const boxes = (per: number) => ({ countItemId: "ci", layers: [{ index: 0, label: "Cases", per }], size: 1 })
const lettuce = { rawName: "packer lettuce boston hydroponic", unit: heads, boxes: boxes(12), trimNote: null, sold: 44.5 }
const tomato = { rawName: "imported fresh tomato bulk 5x6 fresh", unit: lb, boxes: boxes(25), trimNote: NOTE, sold: 37 }

describe("packBreakdown", () => {
  it("takes a case of lettuce down to heads and leaves, from the list's own sizes", () => {
    const p = packBreakdown(lettuce)!
    expect(p.steps.map((s) => s.what)).toEqual(["1 case", "12 heads", "240 leaves"])
    expect(p.used).toBe("Burgers sold took about 890 leaves, which is 44.5 heads.")
  })
  it("takes a case of tomatoes down to tomatoes and slices, from the slicer test", () => {
    const p = packBreakdown(tomato)!
    expect(p.steps.map((s) => s.what)).toEqual(["1 case", "57 tomatoes", "490 slices"])
    expect(p.used).toContain("730 slices")
  })
  it("shows nothing it would have to guess", () => {
    expect(packBreakdown({ ...tomato, trimNote: null })).toBeNull()
    expect(packBreakdown({ ...lettuce, boxes: null })).toBeNull()
    expect(packBreakdown({ ...lettuce, rawName: "packer onion sweet fresh" })).toBeNull()
    expect(packBreakdown({ ...lettuce, sold: null })!.used).toBeNull()
  })
})
