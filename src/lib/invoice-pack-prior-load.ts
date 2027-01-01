import { prisma } from "@/lib/prisma"
import {
  buildPackShapePriors,
  groupPackHistory,
  priorKey,
  withoutMisreads,
  type PackShapePrior,
  type PriorShapeRow,
  type SavedCase,
} from "@/lib/invoice-pack-prior"
import { caseOf } from "@/lib/counter/shown-unit"
import { disputedLineNumbers, isLinePriceable, PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"

export interface PackHistory {
  /** Packs sure enough to correct a line from. */
  priors: Map<string, PackShapePrior>
  /** The bills behind them, and the ones too few to be sure, for `packDoubt`. */
  history: Map<string, PriorShapeRow[]>
  /** What the owner saved a case of each item as, for `packDoubt`. */
  saved: Map<string, SavedCase>
}

/**
 * The case size saved for the item behind each vendor code: the biggest box on
 * Sizes & list, or the item's own case size when it is not on that list. A
 * list with no size on its case says nothing, and neither does a code whose
 * links point at items with different cases.
 */
async function loadSavedCases(accountId: string, skus: string[]): Promise<Map<string, SavedCase>> {
  const links = await prisma.ingredientSkuMatch.findMany({
    where: { accountId, sku: { in: skus } },
    select: {
      vendorName: true,
      sku: true,
      canonicalIngredient: {
        select: {
          recipeUnit: true,
          recipeUnitsPerCase: true,
          countItems: { where: { active: true }, select: { layers: true } },
        },
      },
    },
  })
  const saved = new Map<string, SavedCase>()
  const unsure = new Set<string>()
  for (const { vendorName, sku, canonicalIngredient: item } of links) {
    const key = priorKey(vendorName, sku)
    if (!key || !item.recipeUnit) continue
    const amount = item.countItems.length > 0
      ? (caseOf({ recipeUnit: item.recipeUnit, layers: item.countItems.map((c) => c.layers) as never })?.per ?? null)
      : item.recipeUnitsPerCase
    if (amount === null || !(amount > 0)) continue
    const had = saved.get(key)
    if (had && (had.amount !== amount || had.unit !== item.recipeUnit)) unsure.add(key)
    saved.set(key, { amount, unit: item.recipeUnit })
  }
  for (const key of unsure) saved.delete(key)
  return saved
}

/**
 * The pack-shape history and priors for these SKUs on this account, from verified lines
 * only: lines on MATCHED or APPROVED invoices that the sync did not itself
 * mark as unverifiable. A shape the sync could not check must never become
 * the history the next delivery is checked against — three of them would
 * otherwise turn a misread into the "accepted" shape. The one exception is a
 * line held only because an earlier bill disagreed: it is kept, marked
 * `disputed`, so a second bill reading the same can settle it.
 *
 * Shared by the sync route and `scripts/reverify-review-invoices.ts`, so the
 * two judge an invoice against the same history.
 */
export async function loadPackHistory(accountId: string, skus: string[]): Promise<PackHistory> {
  if (skus.length === 0) return { priors: new Map(), history: new Map(), saved: new Map() }
  const savedCases = loadSavedCases(accountId, skus)
  savedCases.catch(() => {})
  const rows = await prisma.invoiceLineItem.findMany({
    where: {
      sku: { in: skus },
      invoice: { accountId, status: { in: [...PRICED_INVOICE_STATUSES] } },
    },
    select: {
      lineNumber: true,
      sku: true,
      productName: true,
      category: true,
      unit: true,
      packSize: true,
      unitSize: true,
      unitSizeUom: true,
      unitPrice: true,
      invoice: { select: { vendorName: true, status: true, reviewReasons: true } },
    },
  })
  const saved = await savedCases
  const history = withoutMisreads(rows.flatMap((r): PriorShapeRow[] => {
    const priceable = isLinePriceable(r.invoice, r.lineNumber)
    if (!priceable && !disputedLineNumbers(r.invoice.reviewReasons).has(r.lineNumber)) return []
    return [
      {
        vendorName: r.invoice.vendorName,
        sku: r.sku,
        productName: r.productName,
        category: r.category,
        unit: r.unit,
        packSize: r.packSize,
        unitSize: r.unitSize,
        unitSizeUom: r.unitSizeUom,
        approved: r.invoice.status === "APPROVED",
        unitPrice: r.unitPrice,
        ...(priceable ? {} : { disputed: true }),
      },
    ]
  }), saved)
  return { priors: buildPackShapePriors(history), history: groupPackHistory(history), saved }
}
