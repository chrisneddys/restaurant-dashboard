import { prisma } from "@/lib/prisma"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { REFUSED } from "@/lib/ingredient-refusals"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/**
 * Take one automatic link back: a person's Undo, or the Matcher finding that
 * its own rules no longer allow it (matcher-run.ts).
 *
 * The lines it linked go back to unlinked, with the later bills the code it
 * learned linked after it; that code (or the store name alias) is forgotten;
 * the item's cost is re-derived; and the decision is marked UNDONE, a standing
 * "no" for that product and item. A line a person has since linked by hand is
 * left alone. Returns the number of lines unlinked, or null when there is no
 * such live link on this account.
 */
export async function withdrawAutoLink(accountId: string, decisionId: string): Promise<number | null> {
  const d = await prisma.ingredientMatchDecision.findFirst({
    where: { id: decisionId, accountId, status: "APPLIED" },
    select: { id: true, sku: true, vendorName: true, productName: true, canonicalIngredientId: true, linkedLineItemIds: true, createdAt: true },
  })
  if (!d) return null
  const vendorKey = vendorMatchKey(d.vendorName)

  const unlinked = await prisma.$transaction(async (tx) => {
    let lineIds = d.linkedLineItemIds
    if (d.sku) {
      // Later bills carry the mistake too: the learned code linked them.
      const later = await tx.invoiceLineItem.findMany({
        where: { sku: d.sku, matchSource: "sku", matchedAt: { gte: d.createdAt }, canonicalIngredientId: d.canonicalIngredientId, invoice: { accountId } },
        select: { id: true, invoice: { select: { vendorName: true } } },
      })
      lineIds = [...new Set([...lineIds, ...later.filter((l) => vendorMatchKey(l.invoice.vendorName) === vendorKey).map((l) => l.id)])]
    }
    const res = await tx.invoiceLineItem.updateMany({
      where: {
        id: { in: lineIds },
        canonicalIngredientId: d.canonicalIngredientId,
        OR: [{ matchSource: null }, { matchSource: { not: "manual" } }],
        invoice: { accountId },
      },
      data: { canonicalIngredientId: null, matchSource: null, matchedAt: null },
    })
    if (d.sku) {
      await tx.ingredientSkuMatch.deleteMany({
        where: { accountId, vendorKey, sku: d.sku, canonicalIngredientId: d.canonicalIngredientId },
      })
    } else {
      // Only the stores this decision's own lines were billed to: the same
      // name taught by hand at another store is not this decision's to forget.
      const stores = await tx.invoiceLineItem.findMany({
        where: { id: { in: d.linkedLineItemIds }, invoice: { accountId } },
        select: { invoice: { select: { storeId: true } } },
      })
      const storeIds = [...new Set(stores.map((l) => l.invoice.storeId).filter((id): id is string => id !== null))]
      await tx.ingredientAlias.deleteMany({
        where: { rawName: d.productName, canonicalIngredientId: d.canonicalIngredientId, storeId: { in: storeIds }, store: { accountId } },
      })
    }
    await tx.ingredientMatchDecision.update({ where: { id: d.id }, data: { status: REFUSED, undoneAt: new Date() } })
    return res.count
  })
  try {
    await recomputeCanonicalCost(d.canonicalIngredientId)
  } catch (e) {
    console.warn("[matcher] cost re-derive after undo failed:", e)
  }
  return unlinked
}
