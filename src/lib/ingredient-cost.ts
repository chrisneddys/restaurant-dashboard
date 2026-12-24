// Re-derives a canonical ingredient's `costPerRecipeUnit` from the latest
// matched invoice line item. Pure line-item math lives in
// `@/lib/invoice-line-shape` so it can be unit-tested without Prisma.

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { typedPriceDay } from "@/lib/typed-price"
import { isLinePriceable, PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"
import {
  COST_HISTORY_WINDOW,
  deriveCostFromLineItem,
  selectNonSpikeCostIndex,
} from "@/lib/invoice-line-shape"
import { INVOICE_LINE_ORDER } from "@/lib/invoice-line-order"
import { conversionForLine, SKU_CONVERSION_SELECT } from "@/lib/sku-conversion"

export {
  deriveCostFromLineItem,
}

type RecomputeResult =
  | { status: "updated"; before: number | null; after: number; unit: string }
  | { status: "unchanged"; reason: "locked" | "no-recipe-unit" | "no-match" | "no-derive" | "typed" | "same-value" }

type DeriveResult =
  | {
      status: "derived"
      before: number | null
      after: number
      unit: string
      /** A newer reading was refused as more than 5x off the trusted price. */
      rejectedSpike: boolean
    }
  | { status: "unchanged"; reason: "locked" | "no-recipe-unit" | "no-match" | "no-derive" | "typed" }

/**
 * What `recomputeCanonicalCost` would store, without storing it — so the
 * re-verify script can show a dry run of every price it would move.
 *
 * Reads only lines that may price an ingredient (`isLinePriceable`): lines on
 * MATCHED or APPROVED invoices that the sync did not mark unverifiable. A
 * REVIEW, PENDING or REJECTED invoice never sets the stored price.
 */
export async function deriveCanonicalCost(canonicalId: string): Promise<DeriveResult> {
  const canonical = await prisma.canonicalIngredient.findUnique({
    where: { id: canonicalId },
    select: {
      id: true,
      recipeUnit: true,
      costPerRecipeUnit: true,
      costLocked: true,
      costSource: true,
      costUpdatedAt: true,
      _count: { select: { recipeIngredients: true } },
    },
  })
  if (!canonical) return { status: "unchanged", reason: "no-match" }
  if (canonical.costLocked) return { status: "unchanged", reason: "locked" }
  if (!canonical.recipeUnit) return { status: "unchanged", reason: "no-recipe-unit" }

  // A window of recent matched lines (newest first), not just the latest, so
  // the spike guard has price history. Returns (negative qty) are eligible —
  // they still establish a unit price for the ingredient.
  const fetched = await prisma.invoiceLineItem.findMany({
    where: {
      canonicalIngredientId: canonicalId,
      quantity: { not: 0 },
      invoice: { status: { in: [...PRICED_INVOICE_STATUSES] } },
    },
    orderBy: INVOICE_LINE_ORDER,
    take: COST_HISTORY_WINDOW,
    select: {
      id: true,
      sku: true,
      lineNumber: true,
      quantity: true,
      unit: true,
      packSize: true,
      unitSize: true,
      unitSizeUom: true,
      unitPrice: true,
      extendedPrice: true,
      invoice: { select: { invoiceDate: true, vendorName: true, status: true, reviewReasons: true } },
    },
  })
  // Set only while a typed price is actually on file ("manual" also marks a row
  // whose unit was set and price left blank: any bill may price that one).
  const typedDay =
    canonical.costSource === "manual" && canonical.costPerRecipeUnit != null
      ? typedPriceDay(canonical.costUpdatedAt)
      : null
  // An undated bill sorts first and can't be said to come after a typed price.
  const lines = fetched.filter(
    (l) => isLinePriceable(l.invoice, l.lineNumber) && (!typedDay || l.invoice.invoiceDate != null),
  )
  if (lines.length === 0) return { status: "unchanged", reason: "no-match" }

  // The conversions taught on each vendor's link; every line takes its own
  // vendor's (`conversionForLine`), as on the read paths.
  const matches = await prisma.ingredientSkuMatch.findMany({
    where: { canonicalIngredientId: canonicalId },
    // `SKU_MATCH_ORDER` from `@/lib/canonical-ingredients`, written out because
    // that module imports this one.
    orderBy: [{ confirmedAt: "desc" }, { id: "desc" }],
    select: SKU_CONVERSION_SELECT,
  })

  const resolved = lines
    .map((line) => ({
      line,
      cost: deriveCostFromLineItem(
        line,
        canonical.recipeUnit!,
        conversionForLine(line, line.invoice.vendorName, canonical.recipeUnit, matches),
      ),
    }))
    .filter((r): r is { line: (typeof lines)[number]; cost: number } => r.cost != null)
  if (resolved.length === 0) {
    // It had an invoice price, recipes use it, and now not one line converts:
    // the recipes keep the old price while per-day food cost books nothing.
    // Say so; that is how cheese went a month at $0.
    if (
      canonical.costPerRecipeUnit != null &&
      canonical.costSource === "invoice" &&
      canonical._count?.recipeIngredients > 0
    ) {
      logger.error(
        "[ingredient-cost] an ingredient with a price no longer converts to its recipe unit",
        new Error(`canonical ${canonicalId}: ${lines.length} priced lines, none reaches ${canonical.recipeUnit}`),
      )
    }
    return { status: "unchanged", reason: "no-derive" }
  }

  const { index, rejectedSpike } = selectNonSpikeCostIndex(
    resolved.map((r) => r.cost)
  )
  const derived = resolved[index].cost
  // The owner's typed price gives way to the NEXT bill, never to one they
  // already had when they typed it (relinking an old line used to undo it).
  const billDate = resolved[index].line.invoice.invoiceDate
  if (typedDay && (!billDate || billDate.toISOString().slice(0, 10) <= typedDay)) {
    return { status: "unchanged", reason: "typed" }
  }
  if (rejectedSpike) {
    logger.warn(
      `[cost-guard] canonical ${canonicalId}: rejected spiked invoice cost ` +
        `$${resolved[0].cost.toFixed(2)} (line ${resolved[0].line.id}); ` +
        `storing $${derived.toFixed(2)} from an earlier in-tolerance line instead`
    )
  }

  return {
    status: "derived",
    before: canonical.costPerRecipeUnit,
    after: derived,
    unit: canonical.recipeUnit,
    rejectedSpike,
  }
}

/**
 * Recompute a canonical ingredient's `costPerRecipeUnit` from its verified
 * invoice lines (`deriveCanonicalCost`).
 *
 * - Skips if `costLocked` is true.
 * - Skips if the canonical has no `recipeUnit` set (we don't know what to convert to).
 * - Skips if no verified line item exists yet.
 * - Otherwise updates cost + costSource="invoice" + costUpdatedAt=now.
 */
export async function recomputeCanonicalCost(
  canonicalId: string
): Promise<RecomputeResult> {
  const d = await deriveCanonicalCost(canonicalId)
  if (d.status === "unchanged") return d
  // Avoid a spurious update when the value rounds to the same dollars.
  if (d.before != null && Math.abs(d.before - d.after) < 1e-6) {
    return { status: "unchanged", reason: "same-value" }
  }

  await prisma.canonicalIngredient.update({
    where: { id: canonicalId },
    data: {
      costPerRecipeUnit: d.after,
      costSource: "invoice",
      costUpdatedAt: new Date(),
    },
  })

  return { status: "updated", before: d.before, after: d.after, unit: d.unit }
}
