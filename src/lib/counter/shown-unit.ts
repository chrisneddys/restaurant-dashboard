import { layersFor } from "@/lib/counter/count-layers"
import { unitCost } from "@/lib/counter/format"
import { displayUnit, inUnit, qtyWords, type DisplayUnit } from "@/lib/counter/inventory-plain"
import type { PriceMove } from "@/lib/counter/price-move"

/**
 * The unit an ingredient's price and amounts are SHOWN in: bottles, heads,
 * bags, boxes (owner 2026-12-22: "tracking the ingredients in ml does not make
 * sense to an owner").
 *
 * Only what is printed changes. Recipes, stored prices, vendor conversions and
 * past inventories stay in the recipe unit, so nothing booked is rewritten and
 * old weeks still read right. `displayUnit` picks the unit, so Ingredients,
 * Prices, Recipes, the price email and Inventory cannot name one item two ways.
 */

/** What the fallback calls a recipe unit when no better unit is known. */
const RAW_NOUNS: Record<string, readonly [string, string]> = { leaf: ["leaf", "leaves"], chip: ["chip", "chips"] }

/** The item's stored count layers, one entry per place it is kept. */
export type StoredLayers = ReadonlyArray<unknown>

/** Never fails: an item with no known box or bottle keeps its recipe unit. */
export function shownUnit(item: { name: string; recipeUnit: string; layers: StoredLayers }): DisplayUnit {
  // `layersFor` invents a default layer for an item with none; that is a way
  // to type a count, not a size, so it is not asked here.
  const layers = item.layers.flatMap((raw) => (Array.isArray(raw) && raw.length > 0 ? layersFor(raw, item.recipeUnit) : []))
  const pick = displayUnit({ name: item.name, recipeUnit: item.recipeUnit, layers })
  if (pick.ok) return pick.unit
  const raw = item.recipeUnit.trim().toLowerCase()
  const [one, noun] = RAW_NOUNS[raw] ?? [raw, raw]
  return { noun, one, per: 1, whole: false }
}

/** A price per recipe unit as "$1.64 a bottle". */
export const priceWords = (perRecipeUnit: number, unit: DisplayUnit): string => `${unitCost(perRecipeUnit * unit.per)} a ${unit.one}`

/** A price per recipe unit as "$1.64 / bottle". */
export const priceSlash = (perRecipeUnit: number, unit: DisplayUnit): string => `${unitCost(perRecipeUnit * unit.per)} / ${unit.one}`

/** Recipe units as "240 bottles", "2.5 bags". A hundred or more is said whole. */
export function amountWords(qty: number, unit: DisplayUnit): string {
  const v = inUnit(qty, unit)
  return qtyWords(Math.abs(v) >= 100 ? Math.round(v) : v, unit)
}

/** A price move in the shown unit, with the 30-day volume already worded ("240 bottles"). */
export type ShownMove = PriceMove & { boughtText: string }

/**
 * A price move with every per-unit figure in the shown unit. The percentage
 * and the money are the shared function's own and do not depend on the unit,
 * so they are carried, never worked out again.
 */
export function moveInShownUnit(m: PriceMove, unit: DisplayUnit): ShownMove {
  const reading = (r: PriceMove["readings"][number]) => ({ ...r, cost: r.cost * unit.per, qty: r.qty / unit.per })
  return {
    ...m,
    recipeUnit: unit.one,
    latest: m.latest * unit.per,
    baseline: m.baseline * unit.per,
    volume30: m.volume30 / unit.per,
    readings: m.readings.map(reading),
    setAside: m.setAside.map(reading),
    boughtText: amountWords(m.volume30, unit),
  }
}
