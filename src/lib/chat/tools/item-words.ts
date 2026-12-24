import { inUnit } from "@/lib/counter/inventory-plain"
import { plainName } from "@/lib/counter/plain-names"
import { pricedReadingOf, type PriceLine } from "@/lib/counter/price-move"
import { recipeUnitWords } from "@/lib/counter/shown-unit"
import type { UnitOf } from "@/lib/counter/adapters/shown-units"
import type { DisplayUnit } from "@/lib/counter/inventory-plain"
import { conversionForLine, SKU_CONVERSION_SELECT, type SkuConversion } from "@/lib/sku-conversion"
import type { ChatToolContext } from "./types"

/** What Ask calls an item and the unit it prices it in: the Ingredients page's own. */

/** The name people say, with the vendor's wording beside it when that differs. */
export function itemNames(raw: string): { name: string; invoiceName?: string } {
  const name = plainName(raw)
  return name.toLowerCase() === raw.trim().toLowerCase() ? { name } : { name, invoiceName: raw }
}

/** The invoice line columns a price is worked out from. */
export const PRICE_LINE_SELECT = {
  sku: true,
  productName: true,
  quantity: true,
  unit: true,
  packSize: true,
  unitSize: true,
  unitSizeUom: true,
  unitPrice: true,
  extendedPrice: true,
  invoice: { select: { vendorName: true, invoiceDate: true } },
} as const

/** The ingredient columns a line's price is converted with. */
export const PRICED_ITEM_SELECT = {
  id: true,
  name: true,
  recipeUnit: true,
  skuMatches: {
    orderBy: [{ confirmedAt: "desc" as const }, { id: "desc" as const }],
    select: SKU_CONVERSION_SELECT,
  },
}

type PricedItem = { id: string; name: string; recipeUnit: string | null; skuMatches?: SkuConversion[] }

/**
 * A bill line's price per shown unit ("a sleeve"), so a case on one bill and a
 * pound on the next can be compared. Null when the bill gives no size to
 * convert by: such a price is left out, never mixed in.
 */
export function linePrice(
  line: PriceLine & { invoice: { vendorName: string } },
  item: PricedItem,
  unit: DisplayUnit | null,
): number | null {
  if (!item.recipeUnit || !unit) return null
  const conversion = conversionForLine(line, line.invoice.vendorName, item.recipeUnit, item.skuMatches ?? [])
  const reading = pricedReadingOf(line, item.recipeUnit, conversion)
  return reading === null ? null : reading.cost * unit.per
}

/** The unit an item is priced in, or null when it has no recipe unit yet. */
export function unitFor(item: PricedItem, unitOf: UnitOf): DisplayUnit | null {
  return item.recipeUnit ? unitOf({ id: item.id, name: item.name, recipeUnit: item.recipeUnit }) : null
}

/** A logged amount as people say it: "2 sleeves", but "3 slices" when it is under a tenth of one. */
export function loggedAmount(qty: number, unit: DisplayUnit, item: { name: string; recipeUnit: string }): { qty: number; unit: string } {
  const small = Math.abs(qty / unit.per) < 0.1
  const u = small ? recipeUnitWords(item) : unit
  const n = small ? qty : inUnit(qty, u)
  return { qty: n, unit: Math.abs(n) === 1 ? u.one : u.noun }
}

/** Every item whose plain name holds what was asked, for a search the stored names found nothing for. */
export async function idsCalled(ctx: ChatToolContext, matches: (plain: string) => boolean): Promise<string[]> {
  const all = await ctx.prisma.canonicalIngredient.findMany({ where: { accountId: ctx.accountId }, select: { id: true, name: true } })
  return all.filter((c) => matches(plainName(c.name).toLowerCase())).map((c) => c.id)
}
