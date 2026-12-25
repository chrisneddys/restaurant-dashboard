import { prisma } from "@/lib/prisma"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { REFUSED } from "@/lib/ingredient-refusals"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/**
 * The old item's cost once the line is gone. If that line was its only bill,
 * the price on file came from another product: it is cleared, so recipes say
 * the cost is missing and not a wrong one. A typed or locked price stays.
 */
export async function recostAfterUnlink(accountId: string, itemId: string): Promise<void> {
  const r = await recomputeCanonicalCost(itemId)
  if (r.status !== "unchanged" || r.reason !== "no-match") return
  if (await prisma.invoiceLineItem.findFirst({ where: { canonicalIngredientId: itemId, invoice: { accountId } }, select: { id: true } })) return
  await prisma.canonicalIngredient.updateMany({
    where: { id: itemId, accountId, costLocked: false, costSource: "invoice" },
    data: { costPerRecipeUnit: null, costUpdatedAt: new Date() },
  })
}

/**
 * Take one automatic link back: a person's Undo, or the Matcher finding that
 * its own rules no longer allow it (matcher-run.ts).
 *
 * The lines it linked go back to unlinked, with the later bills the code it
 * learned linked after it; that code (or the store name alias) is forgotten;
 * the item's cost is re-derived; and the decision is marked UNDONE, a standing
 * "no" for that product and item. Returns the number of lines unlinked, or null when there is no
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
    // Only the stores this decision's own lines were billed to: the same name
    // taught by hand at another store is not this decision's to forget.
    let storeIds: string[] = []
    if (!d.sku) {
      const stores = await tx.invoiceLineItem.findMany({
        where: { id: { in: d.linkedLineItemIds }, invoice: { accountId } },
        select: { invoice: { select: { storeId: true } } },
      })
      storeIds = [...new Set(stores.map((l) => l.invoice.storeId).filter((id): id is string => id !== null))]
    }
    // Later bills carry the mistake too: the code or name it learned linked them.
    const later = await tx.invoiceLineItem.findMany({
      where: {
        matchedAt: { gte: d.createdAt },
        canonicalIngredientId: d.canonicalIngredientId,
        ...(d.sku
          ? { sku: d.sku, matchSource: "sku", invoice: { accountId } }
          : { productName: { equals: d.productName, mode: "insensitive" as const }, matchSource: "alias", invoice: { accountId, storeId: { in: storeIds } } }),
      },
      select: { id: true, invoice: { select: { vendorName: true } } },
    })
    const lineIds = [...new Set([...d.linkedLineItemIds, ...later.filter((l) => vendorMatchKey(l.invoice.vendorName) === vendorKey).map((l) => l.id)])]
    const res = await tx.invoiceLineItem.updateMany({
      where: {
        id: { in: lineIds },
        canonicalIngredientId: d.canonicalIngredientId,
        invoice: { accountId },
      },
      data: { canonicalIngredientId: null, matchSource: null, matchedAt: null },
    })
    if (d.sku) {
      await tx.ingredientSkuMatch.deleteMany({
        where: { accountId, vendorKey, sku: d.sku, canonicalIngredientId: d.canonicalIngredientId },
      })
    } else {
      await tx.ingredientAlias.deleteMany({
        where: { rawName: d.productName, canonicalIngredientId: d.canonicalIngredientId, storeId: { in: storeIds }, store: { accountId } },
      })
    }
    await tx.ingredientMatchDecision.update({ where: { id: d.id }, data: { status: REFUSED, undoneAt: new Date() } })
    return res.count
  })
  try {
    await recostAfterUnlink(accountId, d.canonicalIngredientId)
  } catch (e) {
    console.warn("[matcher] cost re-derive after undo failed:", e)
  }
  return unlinked
}
