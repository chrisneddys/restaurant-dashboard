"use server"

import { revalidatePath } from "next/cache"
import { acceptClusterMatch } from "@/lib/counter/actions/ingredient-match"
import { getAuthScope } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import { vendorMatchKey } from "@/lib/vendor-normalize"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"

/** The most lines one click sends: a look-alike is a handful of spellings and stores. */
const MAX_LINES = 50

/**
 * The Matcher's one write: the owner clicked "Link" on a look-alike vendor.
 *
 * It is the review inbox's accept, `acceptClusterMatch`, and nothing else, so
 * the vendor-code memory behaves exactly as it does there: `confirmSkuMatch`
 * learns the (vendor, item code) match or, for a line with no code, the
 * store's name alias, backfills every unlinked line that carries it, and
 * re-derives the item's cost. That function is also the tenancy check: it
 * reads the session's `accountId`, refuses a line that is not on one of this
 * account's invoices, and refuses an item that is not this account's.
 *
 * Nothing calls this without a click. The page proposes; a held or question
 * look-alike only reaches here after a second, explicit confirm that states
 * the problem.
 *
 * One revalidate for the Matcher's own two routes, after every line is done
 * (`confirmSkuMatch` revalidates Ingredients, Catalog and Recipes itself, as it
 * does for the inbox).
 */
export async function linkMatcherLines(input: {
  itemId: string
  lineIds: string[]
}): Promise<{ ok: true; linked: number } | { ok: false; error: string }> {
  const lineIds = [...new Set(input.lineIds.filter((id) => typeof id === "string" && id.length > 0))]
  if (typeof input.itemId !== "string" || input.itemId === "") return { ok: false, error: "No item picked." }
  if (lineIds.length === 0) return { ok: false, error: "Nothing to link." }
  if (lineIds.length > MAX_LINES) return { ok: false, error: "Too many lines in one click." }

  const result = await acceptClusterMatch({ lineIds, canonicalIngredientId: input.itemId })
  if (!result.ok) return result
  revalidatePath("/dashboard/admin/monitoring/agents/matcher")
  revalidatePath("/m/monitoring/agents/matcher")
  return { ok: true, linked: result.backfilled }
}

/**
 * Undo one automatic link (the Matcher's or the auto-match ladder's): the
 * lines it linked go back to unlinked, the vendor code or store name alias it
 * learned for that item is forgotten, the item's cost is re-derived, and the
 * decision is marked UNDONE, which both automatic runs treat as a standing
 * "no" for that product and item. An item the Matcher created is kept: it may
 * already be in a recipe or a count.
 *
 * Tenancy: the decision, the lines and the learned rows are all filtered by
 * the session's `accountId`.
 */
export async function undoAutoLink(input: {
  decisionId: string
}): Promise<{ ok: true; unlinked: number } | { ok: false; error: string }> {
  if (typeof input.decisionId !== "string" || input.decisionId === "") return { ok: false, error: "Nothing to undo." }
  const scope = await getAuthScope()
  if (!scope) return { ok: false, error: "Sign in again." }
  const { accountId } = scope

  const d = await prisma.ingredientMatchDecision.findFirst({
    where: { id: input.decisionId, accountId, status: "APPLIED" },
    select: { id: true, sku: true, vendorName: true, productName: true, canonicalIngredientId: true, linkedLineItemIds: true },
  })
  if (!d) return { ok: false, error: "That link is already undone." }

  let unlinked = 0
  await prisma.$transaction(async (tx) => {
    const res = await tx.invoiceLineItem.updateMany({
      where: { id: { in: d.linkedLineItemIds }, canonicalIngredientId: d.canonicalIngredientId, invoice: { accountId } },
      data: { canonicalIngredientId: null, matchSource: null, matchedAt: null },
    })
    unlinked = res.count
    if (d.sku) {
      await tx.ingredientSkuMatch.deleteMany({
        where: { accountId, vendorKey: vendorMatchKey(d.vendorName), sku: d.sku, canonicalIngredientId: d.canonicalIngredientId },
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
    await tx.ingredientMatchDecision.update({ where: { id: d.id }, data: { status: "UNDONE" } })
  })
  try {
    await recomputeCanonicalCost(d.canonicalIngredientId)
  } catch (e) {
    console.warn("[matcher] cost re-derive after undo failed:", e)
  }
  revalidatePath("/dashboard/admin/monitoring/agents/matcher")
  revalidatePath("/m/monitoring/agents/matcher")
  return { ok: true, unlinked }
}
