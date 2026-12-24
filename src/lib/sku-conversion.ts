// Which vendor link's conversion an invoice line is costed with. Pure, so the
// single-row, batched, stored-cost and price-move reads all share one rule.
//
// One ingredient can be linked from several vendors, and each link carries its
// own conversion ("1 LB = 32 slices"). Until 2026-12-23 every read took the
// NEWEST link for the ingredient, whatever vendor the line came from: linking
// Boar's Head's cheese as "1 LB = 1 LB" hid Premier Deli's 32, and cheese cost
// $0 at every store for a month.

import { deriveCostFromLineItem, type IngredientConversion, type LineItemForCost } from "@/lib/invoice-line-shape"
import { canonicalizeUnit, unitsCompatible } from "@/lib/unit-conversion"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/** An `IngredientSkuMatch` row, as far as costing reads it. */
export interface SkuConversion extends IngredientConversion {
  vendorKey: string
  sku: string
}

/** The `select` every costing read of `IngredientSkuMatch` uses. */
export const SKU_CONVERSION_SELECT = {
  vendorKey: true,
  sku: true,
  conversionFactor: true,
  fromUnit: true,
  toUnit: true,
} as const

/**
 * A pound is a pound whoever sells it, so a weight or volume conversion holds
 * across vendors. A case, pack or each does not: another vendor's case can
 * hold a different count.
 */
function sharedAcrossVendors(fromUnit: string): boolean {
  return unitsCompatible(fromUnit, "lb") || unitsCompatible(fromUnit, "gal")
}

const sameUnit = (a: string, b: string): boolean =>
  (canonicalizeUnit(a) ?? a.trim().toLowerCase()) === (canonicalizeUnit(b) ?? b.trim().toLowerCase())

/**
 * The conversion for one line: its own vendor and item number's link when that
 * link gets the line to the recipe unit, else the newest link that does.
 * A line WITH a link of its own never borrows one taught per case or pack
 * (another vendor's case can hold a different count); weights, volumes and
 * single pieces ("1 head = 20 leaves") carry over.
 * `matches` newest first (`SKU_MATCH_ORDER`).
 */
export function conversionForLine(
  line: LineItemForCost & { sku?: string | null },
  vendorName: string,
  recipeUnit: string | null | undefined,
  matches: readonly SkuConversion[],
): IngredientConversion | undefined {
  if (matches.length === 0) return undefined
  const key = vendorMatchKey(vendorName)
  const own = line.sku ? matches.find((m) => m.sku === line.sku && m.vendorKey === key) : undefined
  if (!recipeUnit) return own ?? matches[0]
  const reaches = (m: SkuConversion) => deriveCostFromLineItem(line, recipeUnit, m) !== null
  if (own && reaches(own)) return own
  return matches.find((m) => (own === undefined || canonicalizeUnit(m.fromUnit) !== null) && reaches(m)) ?? own ?? matches[0]
}

/**
 * True when the ingredient's conversion from this unit was taught per case,
 * pack or each: a new vendor's pack may hold a different count, so it cannot
 * be copied and a person has to say.
 */
export function packNeedsPerson(unit: string | null | undefined, matches: readonly IngredientConversion[]): boolean {
  if (!unit || sharedAcrossVendors(unit)) return false
  return matches.some((m) => sameUnit(m.fromUnit, unit) && !sameUnit(m.fromUnit, m.toUnit))
}

/**
 * The conversion a NEW link starts with: the ingredient's taught one from the
 * same weight or volume unit, else one-to-one. Never copied for a case, pack
 * or each; those wait for a person.
 */
export function conversionForNewLink(
  unit: string | null | undefined,
  matches: readonly IngredientConversion[],
): IngredientConversion {
  const from = unit ?? "unit"
  const taught = matches.find(
    (m) => sharedAcrossVendors(m.fromUnit) && sameUnit(m.fromUnit, from) && !sameUnit(m.fromUnit, m.toUnit),
  )
  return taught
    ? { conversionFactor: taught.conversionFactor, fromUnit: taught.fromUnit, toUnit: taught.toUnit }
    : { conversionFactor: 1, fromUnit: from, toUnit: from }
}
