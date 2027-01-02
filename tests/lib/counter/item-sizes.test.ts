import { describe, expect, it } from "vitest"
import { layersFor } from "@/lib/counter/count-layers"
import { addRow, boxName, checkRows, choicesFor, dropRow, holdsWords, isChanged, isSingle, layersOf, needsSize, renameRow, rowsOf, setQty, sizesKey, stepQty, type SizedItem } from "@/lib/counter/item-sizes"

const item = (unit: string, unitWord: string, layers: unknown[]): SizedItem => ({ unit, unitWord, layers: layersFor(layers, unit) })
const cheese = item("each", "slices", [
  { label: "Case", qty: 960, of: "each", per: 960, quarters: true },
  { label: "Sleeve", qty: 160, of: "each", per: 160, say: true },
  { label: "Loose (each)", qty: 1, of: "each", per: 1 },
])
const beef = item("lb", "lb", [
  { label: "Cases", qty: 80, of: "lb", per: 80 },
  { label: "Chubs", qty: 0, of: "lb", per: 0, unsized: true },
])

describe("the boxes as they are shown", () => {
  it("says a case in the sleeves inside it when that comes out whole, and is not a change", () => {
    const rows = rowsOf(cheese)
    expect(rows.map((r) => [r.qty, r.of])).toEqual([["6", "Sleeve"], ["160", "each"], ["1", "each"]])
    expect(isChanged(rows, cheese)).toBe(false)
    const saved = checkRows(rows, cheese)
    expect(saved.ok && saved.layers.map((l) => l.per)).toEqual([960, 160, 1])
    expect(rows.map((_, i) => holdsWords(rows, i, cheese))).toEqual(["holds 6 sleeves, 960 slices in all", "holds 160 slices", "Counted one by one"])
  })
  it("keeps a size that does not divide as it was saved", () => {
    const odd = item("lb", "lb", [{ label: "Case", qty: 41, of: "lb", per: 41 }, { label: "Bag", qty: 10, of: "lb", per: 10 }])
    expect(rowsOf(odd)[0]).toMatchObject({ qty: "41", of: "lb" })
  })
  it("never fills in a size nobody gave", () => {
    const rows = rowsOf(beef)
    expect(needsSize(beef)).toBe(true)
    expect(rows[1].qty).toBe("")
    expect(rows[0]).toMatchObject({ qty: "80", of: "lb" })
    expect(holdsWords(rows, 1, beef)).toBe("How much does it hold?")
    expect(layersOf(rows, beef)[1]).toMatchObject({ unsized: true, qty: 0 })
  })
  it("knows what is entered as it is from a box that happens to hold one", () => {
    expect(isSingle({ label: "Opened", qty: "1", of: "lb" }, beef)).toBe(true)
    expect(isSingle({ label: "Bag", qty: "1", of: "lb" }, beef)).toBe(false)
    expect(boxName("Loose (each)", cheese)).toBe("Loose slices")
    expect(boxName("Case", cheese)).toBe("Cases")
  })
})

describe("changing them", () => {
  it("steps by one, starts from one, and never goes under one", () => {
    const rows = rowsOf(beef)
    expect(stepQty(rows, 1, 1)[1].qty).toBe("1")
    expect(stepQty(setQty(rows, 1, "1"), 1, -1)[1].qty).toBe("1")
    expect(stepQty(setQty(rows, 1, "4.5"), 1, 1)[1].qty).toBe("5.5")
  })
  it("carries a case with its sleeve when the sleeve's size changes", () => {
    const r = checkRows(setQty(rowsOf(cheese), 1, "120"), cheese)
    expect(r.ok && r.layers.map((l) => l.per)).toEqual([720, 120, 1])
  })
  it("keeps part of one and the word it is said in on the box they were on", () => {
    const top = addRow(rowsOf(cheese), cheese)
    expect(top[0]).toMatchObject({ label: "Boxes", qty: "", from: null })
    const saved = layersOf(setQty(top, 0, "2"), cheese)
    expect(saved.map((l) => l.quarters)).toEqual([false, true, false, false])
    expect(saved.map((l) => Boolean(l.say))).toEqual([false, false, true, false])
  })
  it("renames a box in what holds it, and takes one out without changing a size", () => {
    expect(renameRow(rowsOf(cheese), 1, "Packs")[0].of).toBe("Packs")
    const r = checkRows(dropRow(rowsOf(cheese), 1), cheese)
    expect(r.ok && r.layers.map((l) => l.per)).toEqual([960, 1])
  })
  it("refuses a unit the item cannot be measured in, and a sixth box", () => {
    const rows = rowsOf(cheese).map((r, i) => (i === 1 ? { ...r, of: "ml" } : r))
    expect(checkRows(rows, cheese)).toEqual({ ok: false, error: `"Sleeve": can't turn ml into each` })
    const six = [0, 1, 2].reduce((r) => setQty(addRow(r, cheese), 0, "2"), rowsOf(cheese))
    expect(checkRows(six, cheese).ok).toBe(false)
    expect(choicesFor(rowsOf(cheese), 0, ["each"])).toEqual(["Sleeve", "Loose (each)", "each"])
  })
  it("names the saved sizes, not the word or the parts, so tapping those keeps a change being made", () => {
    const a = { id: "x", ...cheese }
    const b = { ...a, layers: a.layers.map((l) => ({ ...l, say: false, quarters: false })) }
    expect(sizesKey(b)).toBe(sizesKey(a))
    expect(sizesKey({ ...a, layers: a.layers.slice(1) })).not.toBe(sizesKey(a))
  })
})
