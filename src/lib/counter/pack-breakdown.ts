import { num, type DisplayUnit } from "@/lib/counter/inventory-plain"
import type { MoveBoxes } from "@/lib/counter/inventory-moves"

/**
 * One case of lettuce or tomatoes taken down to what goes on a burger: a case
 * is 12 heads is 240 leaves; a 25 lb case is about 57 tomatoes is about 490
 * slices. Shown inside the opened item in Inventory (owner 2026-12-22: prep
 * trays are not counted, the leaves and the tomato's weight say what should
 * have been used).
 *
 * Every number is read from what the item already carries: its boxes on the
 * inventory list, and the slicer test's note on its trim. Anything not known
 * means no breakdown, never a guess.
 */
export type PackBreakdown = {
  kind: "lettuce" | "tomato"
  steps: Array<{ what: string; each: string }>
  /** What the week's sales took, in the smallest piece. Null when sold is not known. */
  used: string | null
}

const G_PER_LB = 453.59237
const G_PER_OZ = 28.349523125

/** The slicer test's note: "77% usable, 17.7 g a slice, 8.7 slices a tomato". */
export function sliceFigures(note: string | null): { usable: number; sliceG: number; slices: number } | null {
  if (!note) return null
  const usable = /(\d+(?:\.\d+)?)\s*%\s*usable/i.exec(note)
  const sliceG = /(\d+(?:\.\d+)?)\s*g a slice/i.exec(note)
  const slices = /(\d+(?:\.\d+)?)\s*slices a tomato/i.exec(note)
  if (!usable || !sliceG || !slices) return null
  const f = { usable: Number(usable[1]) / 100, sliceG: Number(sliceG[1]), slices: Number(slices[1]) }
  return f.usable > 0 && f.sliceG > 0 && f.slices > 0 ? f : null
}

const tens = (n: number) => num(Math.round(n / 10) * 10)

export function packBreakdown(item: {
  rawName: string
  unit: DisplayUnit | null
  boxes: MoveBoxes | null
  trimNote: string | null
  /** Sold in the week, in the item's unit, trim included (`PlainFigures.sold`). */
  sold: number | null
}): PackBreakdown | null {
  const { unit, boxes, sold } = item
  const box = boxes?.layers.find((l) => /^cases?\b/i.test(l.label.trim()))
  if (!unit || !box || !(box.per > 0)) return null
  if (/\blettuce\b/i.test(item.rawName) && unit.noun === "heads" && unit.per > 1) {
    return {
      kind: "lettuce",
      steps: [
        { what: "1 case", each: "as bought" },
        { what: `${num(box.per)} heads`, each: "in a case" },
        { what: `${num(box.per * unit.per)} leaves`, each: `${num(unit.per)} a head` },
      ],
      used: sold === null ? null : `Burgers sold took about ${tens(sold * unit.per)} leaves, which is ${num(sold)} heads.`,
    }
  }
  if (/\bfresh tomato\b/i.test(item.rawName) && unit.noun === "lb") {
    const f = sliceFigures(item.trimNote)
    if (!f) return null
    const tomatoG = (f.sliceG * f.slices) / f.usable
    const slicesIn = (lb: number) => (lb * G_PER_LB * f.usable) / f.sliceG
    return {
      kind: "tomato",
      steps: [
        { what: "1 case", each: `${num(box.per)} lb` },
        { what: `${Math.round((box.per * G_PER_LB) / tomatoG)} tomatoes`, each: `${Math.round(tomatoG / G_PER_OZ)} oz each` },
        { what: `${tens(slicesIn(box.per))} slices`, each: "ends cut off" },
      ],
      used: sold === null ? null : `Burgers sold took about ${tens(slicesIn(sold))} slices, which is ${num(sold)} lb with the ends.`,
    }
  }
  return null
}
