// Re-derives a canonical ingredient's `costPerRecipeUnit` from the latest
// matched invoice line item. Pure line-item math lives in
// `@/lib/invoice-line-shape` so it can be unit-tested without Prisma.

import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { isLinePriceable, PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"
import {
  COST_HISTORY_WINDOW,
  deriveCostFromLineItem,
  selectNonSpikeCostIndex,
} from "@/lib/invoice-line-shape"

export {
  deriveCostFromLineItem,
}

type RecomputeResult =
  | { status: "updated"; before: number | null; after: number; unit: string }
  | { status: "unchanged"; reason: "locked" | "no-recipe-unit" | "no-match" | "no-derive" | "same-value" }

type DeriveResult =
  | {
      status: "derived"
      before: number | null
      after: number
      unit: string
      /** A newer reading was refused as more than 5x off the trusted price. */
      rejectedSpike: boolean
    }
  | { status: "unchanged"; reason: "locked" | "no-recipe-unit" | "no-match" | "no-derive" }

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
    orderBy: { invoice: { invoiceDate: "desc" } },
    take: COST_HISTORY_WINDOW,
    select: {
      id: true,
      lineNumber: true,
      quantity: true,
      unit: true,
      packSize: true,
      unitSize: true,
      unitSizeUom: true,
      unitPrice: true,
      extendedPrice: true,
      invoice: { select: { vendorName: true, status: true, reviewReasons: true } },
    },
  })
  const lines = fetched.filter((l) => isLinePriceable(l.invoice, l.lineNumber))
  if (lines.length === 0) return { status: "unchanged", reason: "no-match" }

  // Per-ingredient conversion stored on the SKU match (future use for weird units).
  const vendorMatch = await prisma.ingredientSkuMatch.findFirst({
    where: { canonicalIngredientId: canonicalId },
    // The most recently confirmed match wins, as on the read paths. This is
    // `SKU_MATCH_ORDER` from `@/lib/canonical-ingredients`, written out because
    // that module imports this one. Without an order, which match's conversion
    // the stored cost used was whatever row Postgres returned first.
    orderBy: [{ confirmedAt: "desc" }, { id: "desc" }],
    select: { conversionFactor: true, fromUnit: true, toUnit: true },
  })
  const conv = vendorMatch
    ? {
        conversionFactor: vendorMatch.conversionFactor,
        fromUnit: vendorMatch.fromUnit,
        toUnit: vendorMatch.toUnit,
      }
    : undefined

  const resolved = lines
    .map((line) => ({
      line,
      cost: deriveCostFromLineItem(line, canonical.recipeUnit!, conv),
    }))
    .filter((r): r is { line: (typeof lines)[number]; cost: number } => r.cost != null)
  if (resolved.length === 0) return { status: "unchanged", reason: "no-derive" }

  const { index, rejectedSpike } = selectNonSpikeCostIndex(
    resolved.map((r) => r.cost)
  )
  const derived = resolved[index].cost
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
