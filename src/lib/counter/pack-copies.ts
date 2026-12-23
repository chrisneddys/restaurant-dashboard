import type { Layer } from "@/lib/counter/count-layers"
import { caseOf } from "@/lib/counter/shown-unit"
import { unitsCompatible } from "@/lib/unit-conversion"

/**
 * Sizes & list is the one place an owner says "1 case = 6 sleeves, 1 sleeve =
 * 160 slices". Two older columns keep a copy: the ingredient's own case size
 * (what came in, what to order) and each vendor link's taught conversion (what
 * a bill's price means). Until 2026-12-23 nothing carried an edit over to
 * them, which is how lettuce was 15 leaves on bills and 19 on the list.
 *
 * This works out which copies follow an edit. Pure; `savePackCopies` writes.
 */

export type PackCopies = {
  /** The new case size, or null to leave the stored one alone. */
  recipeUnitsPerCase: number | null
  /** Packs in that case, when the ingredient keeps the number and the list has a pack inside its case. */
  innerPacksPerCase: number | null
  /** A vendor link taught `from` recipe units a piece now means `to`. */
  factors: Array<{ from: number; to: number }>
}

/** A pound or a gallon is not a box: "1 lb = 32 slices" holds whatever a sleeve comes to. */
const isMeasure = (unit: string) => unitsCompatible(unit, "lb") || unitsCompatible(unit, "gal")
const same = (a: number, b: number) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-6)

export function packCopies(edit: {
  before: ReadonlyArray<Layer>
  after: ReadonlyArray<Layer>
  recipeUnit: string
  ingredient: { caseUnit: string | null; innerPacksPerCase: number | null }
}): PackCopies {
  const box = caseOf({ recipeUnit: edit.recipeUnit, layers: [edit.after] })
  const was = caseOf({ recipeUnit: edit.recipeUnit, layers: [edit.before] })
  const changed = box !== null && (was === null || !same(box.per, was.per))
  const factors = edit.after.flatMap((l) => {
    const old = edit.before.find((b) => b.label.trim().toLowerCase() === l.label.trim().toLowerCase())
    if (!old || old.unsized || l.unsized || !(old.per > 0) || !(l.per > 0) || same(old.per, l.per)) return []
    return [{ from: old.per, to: l.per }]
  })
  const { caseUnit } = edit.ingredient
  // Cheese is billed by the pound, so its stored "case" is a pound: not this box.
  const perCase = changed && caseUnit !== null && !isMeasure(caseUnit) ? box.per : null
  const inner = edit.after.filter((l) => !l.unsized && l.per > 1 && box !== null && l.per < box.per).sort((a, b) => b.per - a.per)[0]
  return {
    recipeUnitsPerCase: perCase,
    innerPacksPerCase: perCase !== null && inner && edit.ingredient.innerPacksPerCase !== null ? perCase / inner.per : null,
    factors,
  }
}

/** The conversion a vendor link should have after the edit, or null when it stays. */
export function followedFactor(link: { fromUnit: string; conversionFactor: number }, factors: PackCopies["factors"]): number | null {
  if (link.conversionFactor === 1 || isMeasure(link.fromUnit)) return null
  return factors.find((f) => same(f.from, link.conversionFactor))?.to ?? null
}
