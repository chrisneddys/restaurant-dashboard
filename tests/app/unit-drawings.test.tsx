// @vitest-environment jsdom
/**
 * Drawings for a unit people cannot picture (DESIGN.md "Pictures and motion
 * that explain" 4), in the item breakdown: one tomato through the slicer, and
 * a bag of house sauce as bottles and as cups (owner-approved mock-ups,
 * 2026-12-09).
 */
import { afterEach, describe, expect, it } from "vitest"
import { cleanup, render } from "@testing-library/react"
import { Breakdown } from "@/app/dashboard/(counter)/count/breakdown"
import { bagFigures, slicerFigures, unitDrawingFor } from "@/app/dashboard/(counter)/count/unit-drawings"
import type { MissingRow } from "@/lib/counter/inventory-home"
import { missingRow } from "./fixtures/inventory-home"

afterEach(cleanup)

const NOTE = "Slicer test 9 Dec 2026, 18 tomatoes in two rounds: 77% usable, 17.7 g a slice, 8.7 slices a tomato. Ends and cores go in the trash."

const tomato = (over: Partial<MissingRow> = {}): MissingRow => missingRow({
  ingredientId: "i_tom", name: "Tomatoes", rawName: "imported fresh tomato bulk 5x6 fresh", unit: "lb",
  start: 25, cameIn: 75, sold: 46, trim: { state: "measured", qty: 46 * (1 / 0.77 - 1) }, trimApplies: true, thrownOut: 3,
  expected: 37, found: 30, dollars: 12, linked: true, untold: false, trimNote: NOTE,
  ...over,
})
const sauce = (over: Partial<MissingRow> = {}): MissingRow => missingRow({
  ingredientId: "i_sauce", name: "House sauce", rawName: "chris & eddy's house sauce", unit: "lb",
  expected: 28, found: 26, dollars: 7, linked: true, untold: false,
  ...over,
})

const draw = (row: MissingRow) => render(<Breakdown row={row} from="Mon 30 Nov" to="Mon 7 Dec" unit={row.unit} />).container
const say = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim()

describe("drawings in the item breakdown", () => {
  it("tomato breakdown shows the slicer drawing with an aria-label", () => {
    const c = draw(tomato())
    const svg = c.querySelector("[data-drawing='slicer'] svg[role='img']")!
    expect(svg.getAttribute("aria-label")).toBe("One tomato through the slicer: 8 to 9 slices go on burgers, the 2 ends go in the trash")
    expect(say(c.querySelector("[data-drawing='slicer'] figcaption"))).toBe("One tomato: 8–9 slices for burgers, 2 ends to the trash (23%)")
    // Ten pieces: the two ends and eight slices between them.
    expect(c.querySelectorAll("[data-drawing='slicer'] [data-piece='end']")).toHaveLength(2)
    expect(c.querySelectorAll("[data-drawing='slicer'] [data-piece='slice']")).toHaveLength(8)
  })

  it("the slicer's figures are the measured note's", () => {
    expect(slicerFigures(NOTE)).toEqual({ slices: 8.7, trimPct: 23 })
    // A new slicer test says new figures.
    const redone = slicerFigures("Slicer test 2 Jan 2027: 80% usable, 18 g a slice, 9.2 slices a tomato.")
    expect(redone).toEqual({ slices: 9.2, trimPct: 20 })
    const c = draw(tomato({ trimNote: "Slicer test 2 Jan 2027: 80% usable, 18 g a slice, 9.2 slices a tomato." }))
    expect(say(c.querySelector("figcaption"))).toBe("One tomato: 9–10 slices for burgers, 2 ends to the trash (20%)")
  })

  it("a tomato with no measured note draws no slicer", () => {
    // Nothing measured: no figures to draw, and none made up.
    expect(slicerFigures(null)).toBeNull()
    expect(draw(tomato({ trimNote: null, trim: { state: "not_measured" } })).querySelector("[data-drawing]")).toBeNull()
  })

  it("a bag of house sauce is drawn as bottles and as cups", () => {
    const c = draw(sauce())
    const fig = c.querySelector("[data-drawing='bag']")!
    expect(fig.getAttribute("role")).toBe("img")
    expect(fig.getAttribute("aria-label")).toBe("A 4 lb bag fills about 1.7 bottles or 42 sauce cups")
    // The mock-up's three cells: what each is, and how much one holds.
    const cells = [...fig.querySelectorAll("[data-cell]")].map((el) => [...el.children].map((ch) => say(ch)).filter(Boolean).join(" "))
    expect(cells).toEqual(["1 bag 4 lb", "1.7 bottles 1,074 g each", "42 cups 1.52 oz each"])
    // 64 oz ÷ 37.9 oz a bottle, 64 oz ÷ 1.52 oz a cup.
    expect(bagFigures()).toEqual({ bagLb: 4, bottles: 1.7, cups: 42, bottleG: 1074, cupOz: 1.52 })
  })

  it("an item without a drawing shows none", () => {
    // The pre-filled sauce cups are their own item: a cup needs no drawing.
    for (const row of [
      missingRow({ ingredientId: "i_cups", name: "House sauce cups 1.5 oz", rawName: "chris & eddy's house sauce cup 1.5 oz", unit: "each", expected: 10, found: 8, dollars: 1, linked: true, untold: false }),
      missingRow({ ingredientId: "i_beef", name: "Ground beef", rawName: "ground beef fine grnd 73/27 creekstone", unit: "lb", expected: 80, found: 70, dollars: 40, linked: true, untold: false }),
    ]) {
      expect(unitDrawingFor(row)).toBeNull()
      expect(draw(row).querySelector("[data-drawing]")).toBeNull()
    }
  })
})
