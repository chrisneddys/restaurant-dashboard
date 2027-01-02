import { layersFor } from "@/lib/counter/count-layers"
import { money, unitCost } from "@/lib/counter/format"
import { displayUnit, eachNoun, inUnit, qtyWords, plural, singular, type DisplayUnit } from "@/lib/counter/inventory-plain"
import { canonicalizeUnit } from "@/lib/unit-conversion"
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

/**
 * The unit a RECIPE amount is said in: one slice of cheese goes on a burger,
 * never "0.01 sleeves". Only for how much a dish uses; prices, bills, shelves
 * and orders are said in `shownUnit`.
 */
export function recipeUnitWords(item: { name: string; recipeUnit: string }): DisplayUnit {
  const raw = item.recipeUnit.trim().toLowerCase()
  if (canonicalizeUnit(raw) === "each") {
    const noun = eachNoun(item.name)
    return { noun, one: singular(noun), per: 1, whole: false }
  }
  const [one, noun] = RAW_NOUNS[raw] ?? [raw, raw]
  return { noun, one, per: 1, whole: false }
}

/** "Cases of bought cups": a box of the item bought ready-made. */
export const isBoughtReady = (label: string) => /\bbought\b/i.test(label)

/**
 * How the item comes in: the biggest sized box on its list ("1 case = 6
 * sleeves"). This is what is bought and ordered. A box of something bought
 * ready-made ("Cases of bought cups" of house sauce) is not how the item
 * itself comes, though it can hold more. Null when no box has a size.
 */
export function caseOf(item: { recipeUnit: string; layers: StoredLayers }): DisplayUnit | null {
  const sized = item.layers
    .flatMap((raw) => (Array.isArray(raw) && raw.length > 0 ? layersFor(raw, item.recipeUnit) : []))
    .filter((l) => !l.unsized && l.per > 0 && /\b(?:case|box|bucket|carton)(?:e?s)?\b/i.test(l.label) && !/^loose|^opened/i.test(l.label.trim()) && !isBoughtReady(l.label))
  if (sized.length === 0) return null
  const top = sized.reduce((a, b) => (b.per > a.per ? b : a))
  // Lists say "Case" and "Cases" both; ten of them are always "10 cases".
  const one = singular(top.label.replace(/\(.*?\)/g, "").trim().toLowerCase().split(/\s+of\s+/)[0].split(/\s+/).at(-1)!)
  return { noun: plural(one), one, per: top.per, whole: false }
}

/** "8 cases", or "2 cases and 3 sleeves", or "3 sleeves": how a person says what came in or is on order. */
export function boughtWords(qty: number, unit: DisplayUnit, box: DisplayUnit | null): string {
  if (!box || box.per <= unit.per || qty < box.per * 0.98) return amountWords(qty, unit)
  const cases = qty / box.per
  // Beef is weighed: 7 cases rarely come to exactly 7 x 80.4 lb.
  if (Math.abs(cases - Math.round(cases)) <= Math.max(0.02, cases * 0.01)) return qtyWords(Math.round(cases), box)
  const rest = qty - Math.floor(cases) * box.per
  return `${qtyWords(Math.floor(cases), box)} and ${amountWords(rest, unit)}`
}

/** "1 case = 6 sleeves". Null when the item is already said by the case. */
export function caseNote(unit: DisplayUnit, box: DisplayUnit | null): string | null {
  return box && box.per > unit.per ? `1 ${box.one} = ${amountWords(box.per, unit)}` : null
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

/** "$1.64 to $1.79 a bottle": a price change, always saying a price of what. Both prices per `unit`, as `moveInShownUnit` gives them. */
export function priceChangeWords(from: number, to: number, one: string): string {
  return `${unitCost(from)} to ${unitCost(to)} a ${one}`
}

/** "$47.25 a case, usually $28.00": one bill's price beside what the item costs on the others. */
export function usualPriceWords(price: number, usual: number, one: string): string {
  return `${unitCost(price)}${eachWords(one)}, usually ${unitCost(usual)}`
}

/** " a case", " each": what one price is a price of. */
export const eachWords = (one: string) => (one === "each" ? " each" : one === "" ? "" : ` a ${one}`)

/** "Costs you $36 more a month" / "Saves you $412 a month"; null under a dollar. */
export function monthlyWords(dollars: number): string | null {
  const d = Math.round(Math.abs(dollars))
  if (d < 1) return null
  return dollars > 0 ? `Costs you ${money(d)} more a month` : `Saves you ${money(d)} a month`
}

/** An amount in the shown unit, or in the recipe's own when it is too little to read there: "3 slices", never "0 sleeves". */
export function shelfWords(qty: number, unit: DisplayUnit, use: DisplayUnit): string {
  return qty !== 0 && inUnit(qty, unit) === 0 ? amountWords(qty, use) : amountWords(qty, unit)
}
