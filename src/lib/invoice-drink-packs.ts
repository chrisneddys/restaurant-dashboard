/**
 * Two drink packs whose size the reader gets wrong, put right by name.
 *
 * Sysco prints the pack and the size in one narrow column, so they run
 * together: a case of 24 half-litre glass bottles ("24 .5L") has come back as
 * 24.5 GAL, 24 × 0.5 GAL, 24500 ML, 6 × 2450 ML, 2 × 4500 ML and 24 "500 ML",
 * and a 5-gallon bag-in-box ("1 5GAL") as 15 GAL. Each is a plausible number,
 * and most land under the 5× price guard: in December 2026 a Mexican Coke was
 * booked at $0.43 a bottle instead of $1.64.
 *
 * Only the exact wrong shapes seen on real invoices are rewritten, so a
 * different bottle (Fanta 355 ml) or a 2.5-gallon box is left as read.
 */

type PackLine = {
  productName: string
  unit: string | null
  packSize: number | null
  unitSize: number | null
  unitSizeUom: string | null
}

type Pack = { packSize: number; unitSize: number; unitSizeUom: string }

const HALF_LITRE_CASE: Pack = { packSize: 24, unitSize: 500, unitSizeUom: "ML" }
const FIVE_GALLON_BOX: Pack = { packSize: 1, unitSize: 5, unitSizeUom: "GAL" }

/** A Mexican glass-bottle soda: "SODA COKE MEXICO GLASS NON RE", "SPRITE GLASS BTL MEX". */
const isGlassSoda = (name: string) => /\bglass\b/i.test(name) && /\bmex/i.test(name) && /soda|coke|coca|sprite|fanta/i.test(name)
/** A bag-in-box fountain syrup. */
const isBoxSyrup = (name: string) => /syrup/i.test(name) && /\bbib\b|bag.in.box/i.test(name)

/** `pack × size uom` readings of "24 .5L", as they came back. */
const HALF_LITRE_MISREADS = new Set(["1x24.5 GAL", "24x0.5 GAL", "1x24.5 L", "1x24500 ML", "6x2450 ML", "2x4500 ML", "1x24 500", "1x24 500 ML", "24x500 GAL"])

const round = (n: number) => Math.round(n * 1000) / 1000

/** The right pack for a line read wrong, or null when it is fine or not one of these. */
export function correctDrinkPack(line: PackLine): Pack | null {
  if (line.unit?.trim().toUpperCase() !== "CS" || line.packSize == null || line.unitSize == null) return null
  const uom = line.unitSizeUom?.trim().toUpperCase() ?? ""
  if (isGlassSoda(line.productName)) {
    const read = `${round(line.packSize)}x${round(line.unitSize)} ${uom}`
    return HALF_LITRE_MISREADS.has(read) ? HALF_LITRE_CASE : null
  }
  if (isBoxSyrup(line.productName) && uom === "GAL" && round(line.packSize * line.unitSize) === 15) return FIVE_GALLON_BOX
  return null
}

/** `correctDrinkPack` over every line of an invoice; untouched lines keep their identity. */
export function correctDrinkPacks<L extends PackLine, T extends { lineItems: L[] }>(extraction: T): T {
  if (!extraction.lineItems.some((l) => correctDrinkPack(l))) return extraction
  return { ...extraction, lineItems: extraction.lineItems.map((l) => ({ ...l, ...(correctDrinkPack(l) ?? {}) })) }
}
