import { prisma } from "@/lib/prisma"
import { buildPackShapePriors, groupPackHistory, type PackShapePrior, type PriorShapeRow } from "@/lib/invoice-pack-prior"
import { disputedLineNumbers, isLinePriceable, PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"

export interface PackHistory {
  /** Packs sure enough to correct a line from. */
  priors: Map<string, PackShapePrior>
  /** The bills behind them, and the ones too few to be sure, for `packDoubt`. */
  history: Map<string, PriorShapeRow[]>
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
  if (skus.length === 0) return { priors: new Map(), history: new Map() }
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
  const history: PriorShapeRow[] = rows.flatMap((r) => {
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
  })
  return { priors: buildPackShapePriors(history), history: groupPackHistory(history) }
}
