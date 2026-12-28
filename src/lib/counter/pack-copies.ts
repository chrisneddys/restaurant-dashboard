import { resolveLayers, type Layer } from "@/lib/counter/count-layers"
import { isBoxUnit } from "@/lib/counter/bill-line"
import { caseOf, isBoughtReady } from "@/lib/counter/shown-unit"
import { unitsCompatible } from "@/lib/unit-conversion"

/**
 * Items & sizes is the one place an owner says "1 case = 6 sleeves, 1 sleeve =
 * 160 slices". Two older columns keep a copy: the ingredient's own case size
 * (what came in, what to order) and each vendor link's taught conversion (what
 * a bill's price means). Until 2026-12-23 nothing carried an edit over to
 * them, which is how lettuce was 15 leaves on bills and 19 on the list.
 *
 * This works out which copies follow an edit. Pure; `savePack` writes.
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
  ingredient: { caseUnit: string | null; recipeUnitsPerCase: number | null; innerPacksPerCase: number | null }
}): PackCopies {
  const box = caseOf({ recipeUnit: edit.recipeUnit, layers: [edit.after] })
  const was = caseOf({ recipeUnit: edit.recipeUnit, layers: [edit.before] })
  const changed = box !== null && (was === null || !same(box.per, was.per))
  const factors = edit.after.flatMap((l) => {
    const old = edit.before.find((b) => b.label.trim().toLowerCase() === l.label.trim().toLowerCase())
    if (!old || old.unsized || l.unsized || !(old.per > 0) || !(l.per > 0) || same(old.per, l.per)) return []
    return [{ from: old.per, to: l.per }]
  })
  // The stored "case" is whatever a bill counts in: a case for most, one bucket
  // for pickles (EA), a pound for cheese. A case takes the biggest box, a
  // bucket follows the bucket, and a pound is not a box at all.
  const { caseUnit, recipeUnitsPerCase: stored } = edit.ingredient
  const perCase =
    caseUnit === null || isMeasure(caseUnit) ? null
    : isBoxUnit(caseUnit) ? (changed ? box.per : null)
    : stored === null ? null
    : (factors.find((f) => same(f.from, stored))?.to ?? null)
  const inner = edit.after.filter((l) => !l.unsized && !isBoughtReady(l.label) && l.per > 1 && box !== null && l.per < box.per).sort((a, b) => b.per - a.per)[0]
  return {
    recipeUnitsPerCase: perCase,
    innerPacksPerCase: perCase !== null && isBoxUnit(caseUnit) && inner && edit.ingredient.innerPacksPerCase !== null ? perCase / inner.per : null,
    factors,
  }
}

/** The conversion a vendor link should have after the edit, or null when it stays. */
export function followedFactor(link: { fromUnit: string; conversionFactor: number }, factors: PackCopies["factors"]): number | null {
  if (link.conversionFactor === 1 || isMeasure(link.fromUnit)) return null
  return factors.find((f) => same(f.from, link.conversionFactor))?.to ?? null
}

/**
 * The same item kept in another area takes the new sizes and the picked word
 * for every box it shares by name. Null when nothing there changes or its own
 * boxes would no longer add up.
 */
export function siblingLayers(layers: ReadonlyArray<Layer>, after: ReadonlyArray<Layer>, recipeUnit: string): Layer[] | null {
  const key = (l: Layer) => l.label.trim().toLowerCase()
  const labels = new Set(layers.map(key))
  const next = layers.map((l) => {
    const a = after.find((x) => key(x) === key(l))
    const { say: _said, ...rest } = l
    if (!a || a.unsized) return rest
    // A box here may hold one this area does not keep, so it falls back to the size itself.
    const known = labels.has(a.of.trim().toLowerCase()) || !after.some((x) => key(x) === a.of.trim().toLowerCase())
    const { unsized: _was, ...sized } = rest
    return { ...sized, qty: known ? a.qty : a.per, of: known ? a.of : recipeUnit, ...(a.say ? { say: true } : {}) }
  })
  const r = resolveLayers(next, recipeUnit)
  return r.ok && JSON.stringify(r.layers) !== JSON.stringify(layers) ? r.layers : null
}
