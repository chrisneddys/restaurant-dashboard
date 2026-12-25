import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { REFUSED } from "@/lib/ingredient-refusals"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/**
 * The old item's cost once a line is gone, or its bill's status changed. If no
 * bill of its own is left (only set-aside ones, or none), the price on file
 * came from a bill the owner refused or from another product: it is cleared,
 * so recipes say the cost is missing and not a wrong one. A bill waiting for a
 * look keeps the price until it is decided. A typed or locked price stays.
 *
 * `refused`: the bill was just set aside. The bills that still count either
 * priced nothing or do not convert, so the price cannot be theirs: it goes,
 * whatever other bills carry the item.
 */
export async function recostAfterUnlink(accountId: string, itemId: string, { refused = false } = {}): Promise<void> {
  const r = await recomputeCanonicalCost(itemId)
  if (r.status !== "unchanged" || !(r.reason === "no-match" || (refused && r.reason === "no-derive"))) return
  if (!refused && await prisma.invoiceLineItem.findFirst({ where: { canonicalIngredientId: itemId, invoice: { accountId, status: { not: "REJECTED" } } }, select: { id: true } })) return
  await prisma.canonicalIngredient.updateMany({
    where: { id: itemId, accountId, costLocked: false, costSource: "invoice" },
    data: { costPerRecipeUnit: null, costUpdatedAt: new Date() },
  })
}

/** How many items are re-priced side by side after one bill changes. */
const RECOST_AT_ONCE = 5

/**
 * Re-prices every item on one bill after something decided whether, or how,
 * the bill counts (approved, set aside, sent back for a look, turned into a
 * credit). Food cost reads the bills themselves; recipes and menu read the
 * price stored on the item, so without this the two disagree. One item that
 * fails is logged and does not stop the rest: the decision is already saved.
 */
export async function recostInvoiceItems(accountId: string, invoiceId: string): Promise<void> {
  const lines = await prisma.invoiceLineItem.findMany({
    where: { invoiceId, invoice: { accountId }, canonicalIngredientId: { not: null } },
    distinct: ["canonicalIngredientId"],
    select: { canonicalIngredientId: true, invoice: { select: { status: true } } },
  })
  const refused = lines[0]?.invoice.status === "REJECTED"
  const ids = [...new Set(lines.map((l) => l.canonicalIngredientId).filter((id): id is string => id !== null))]
  for (let i = 0; i < ids.length; i += RECOST_AT_ONCE) {
    await Promise.all(
      ids.slice(i, i + RECOST_AT_ONCE).map((id) =>
        recostAfterUnlink(accountId, id, { refused }).catch((err) => logger.error("[invoice-cost] an item's price was not updated after its bill changed", err)),
      ),
    )
  }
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
