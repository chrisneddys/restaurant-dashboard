import { plainUnits, unitWord } from "@/lib/counter/bill-units"
import { unitCost } from "@/lib/counter/format"
import { num, type DisplayUnit } from "@/lib/counter/inventory-plain"
import { pricedReadingOf } from "@/lib/counter/price-move"
import { boughtWords, priceWords } from "@/lib/counter/shown-unit"
import type { LineItemForCost } from "@/lib/invoice-line-shape"
import { conversionForLine, SKU_CONVERSION_SELECT, type SkuConversion } from "@/lib/sku-conversion"

/** The ingredient behind a bill line, with the conversions its costs use. */
export interface BillItem {
  recipeUnit: string | null
  skuMatches: readonly SkuConversion[]
}

/** The ingredient columns a bill line is said with, newest conversion first as costing reads them. */
export const BILL_ITEM_SELECT = {
  id: true,
  name: true,
  recipeUnit: true,
  skuMatches: { orderBy: [{ confirmedAt: "desc" as const }, { id: "desc" as const }], select: SKU_CONVERSION_SELECT },
}

export type BillLine = LineItemForCost & { sku: string | null; productName: string }

/** A line's amount and cost in recipe units, exactly as costing converts it; null when it can't be. */
export function billReading(line: BillLine, vendorName: string, item: BillItem | null): { cost: number; qty: number } | null {
  if (!item?.recipeUnit || !(Math.abs(line.quantity) > 0)) return null
  // The date only places a reading on a price history; it plays no part here.
  return pricedReadingOf(
    { ...line, invoice: { invoiceDate: new Date(0) } },
    item.recipeUnit,
    conversionForLine(line, vendorName, item.recipeUnit, item.skuMatches),
  )
}

/** "240 lb", "8 cases", "6": what the bill prints, with its code as a word. */
export const billQty = (quantity: number, unit: string | null): string =>
  plainUnits(`${quantity.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${(unit ?? "").toLowerCase()}`.trim())

/** "$3.65 a lb", "$39.36 a case", "$0.12 each". */
export function billPrice(price: number, unit: string | null): string {
  const word = unitWord(unit)
  return word === "" ? unitCost(price) : word === "each" ? `${unitCost(price)} each` : `${unitCost(price)} a ${word}`
}

const BOXES = new Set(["case", "box", "bucket"])

/** The bill is already written in boxes, by code ("CS") or word ("case"). */
export const isBoxUnit = (unit: string | null): boolean => BOXES.has(unitWord(unit))

/**
 * A bill line as a person says it: "8 cases", "$109.50 a case", with what the
 * bill prints ("240 lb", "$3.65 a lb") beside it. A bill already written in
 * cases keeps its own count, and so does a line that can't be converted, or
 * less than one box.
 */
export function billLineWords(
  line: BillLine,
  reading: { cost: number; qty: number } | null,
  pack: { unit: DisplayUnit; box: DisplayUnit | null } | null,
): { qty: string; price: string; printed: { qty: string; price: string } | null } {
  const own = { qty: billQty(line.quantity, line.unit), price: billPrice(line.unitPrice, line.unit) }
  const box = pack?.box ?? null
  if (!reading || !pack || !box || isBoxUnit(line.unit) || reading.qty < box.per * 0.98) return { ...own, printed: null }
  const qty = boughtWords(reading.qty, pack.unit, box)
  return { qty, price: priceWords(reading.cost, box), printed: qty === own.qty ? null : own }
}

/** "24 × 500 ml", "4 × 5 lb", "25 lb": the size a vendor prints for one case. Null when none is printed. */
export function packWords(packSize: number | null, unitSize: number | null, uom: string | null): string | null {
  if (packSize === null && unitSize === null) return null
  const one = unitSize === null ? null : `${num(unitSize)} ${unitWord(uom)}`.trim()
  if (one === null) return `${num(packSize!)} in a case`
  return packSize === null || packSize === 1 ? one : `${num(packSize)} × ${one}`
}
