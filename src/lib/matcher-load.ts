// The Matcher's reads: every item, the last 120 days of linked and unlinked
// invoice lines, the auto-match ladder's suggestions, and the proposals built
// from them. Shared by the Matcher page's adapter and the automatic Matcher
// run (matcher-run.ts), so the page shows exactly what the run acts on.
//
// Every query is filtered by `accountId` (the tenancy boundary).

import { prisma } from "@/lib/prisma"
import { priceMoveWindows } from "@/lib/counter/price-move"
import { namesConflict } from "@/lib/product-name-conflict"
import { proposeMatches, type MatcherItem, type MatcherLine, type Proposals } from "@/lib/counter/matcher"

export const LINE_SELECT = {
  id: true,
  canonicalIngredientId: true,
  sku: true,
  productName: true,
  quantity: true,
  unit: true,
  packSize: true,
  unitSize: true,
  unitSizeUom: true,
  unitPrice: true,
  extendedPrice: true,
  invoice: { select: { invoiceDate: true, vendorName: true, storeId: true } },
} as const

export interface MatcherInputs {
  items: MatcherItem[]
  linked: MatcherLine[]
  unlinked: MatcherLine[]
  proposals: Proposals
  /** Ladder group keys that carry a suggestion for one of this account's items. */
  suggestedKeys: Set<string>
  day: Date
}

export async function loadMatcherInputs(accountId: string, today: Date): Promise<MatcherInputs> {

  const { day, since, volumeSince } = priceMoveWindows(today)
  const [canonicals, windowLines, suggestions] = await Promise.all([
    prisma.canonicalIngredient.findMany({
      where: { accountId },
      select: {
        id: true,
        name: true,
        category: true,
        recipeUnit: true,
        // The conversion booked costs apply: the newest link that converts anything.
        skuMatches: { orderBy: [{ confirmedAt: "desc" }, { id: "desc" }], select: { conversionFactor: true, fromUnit: true, toUnit: true } },
      },
    }),
    // ONE read of the window's lines, split on `canonicalIngredientId` below:
    // the linked and unlinked reads had the same filters and columns, and each
    // dragged its own copy of the invoice join.
    prisma.invoiceLineItem.findMany({
      where: {
        quantity: { not: 0 },
        // A refused or duplicate copy never teaches a link or a price.
        invoice: { accountId, status: { not: "REJECTED" }, invoiceDate: { gte: since, lte: day } },
      },
      select: LINE_SELECT,
    }),
    prisma.ingredientMatchDecision.findMany({
      where: { accountId, status: "SUGGESTED", canonicalIngredient: { accountId } },
      select: { groupKey: true, sku: true, canonicalIngredientId: true, confidence: true, layer: true },
    }),
  ])

  const linked = windowLines.filter((l) => l.canonicalIngredientId !== null)
  const unlinked = windowLines.filter((l) => l.canonicalIngredientId === null)

  const items: MatcherItem[] = canonicals.map((c) => {
    const m = c.skuMatches?.find((x) => x.conversionFactor !== 1) ?? c.skuMatches?.[0]
    return {
      id: c.id,
      name: c.name,
      category: c.category,
      recipeUnit: c.recipeUnit,
      conversion: m ? { conversionFactor: m.conversionFactor, fromUnit: m.fromUnit, toUnit: m.toUnit } : undefined,
    }
  })
  const proposals = proposeMatches({
    items,
    linked,
    unlinked,
    suggestions: suggestions.map((s) => ({ groupKey: s.groupKey, sku: s.sku, canonicalIngredientId: s.canonicalIngredientId, score: s.confidence, layer: s.layer })),
    volumeSince,
    conflict: namesConflict,
  })
  return { items, linked, unlinked, proposals, suggestedKeys: new Set(suggestions.map((s) => s.groupKey)), day }
}
