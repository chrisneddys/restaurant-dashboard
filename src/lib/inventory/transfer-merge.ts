import type { Prisma } from "@/generated/prisma/client"

/**
 * Moves between stores follow an ingredient that is merged into another one
 * (`mergeCanonicalIngredients`, and the SKU dedupe script that inlines it).
 *
 *  - `StockTransfer` is `onDelete: Restrict`: left on the source, the merge's
 *    delete would fail, and a move must not vanish with its item anyway. Every
 *    one is re-pointed at the target.
 *  - `StockTransferDismissal` (a "Did this move?" answered No) is unique on
 *    (from, to, ingredient, week). Where the target already holds the same
 *    answer, the source's copy is deleted rather than break that key; the
 *    rest are re-pointed. Target wins, as with SKU matches and aliases.
 *
 * Runs inside the caller's transaction, before the source is deleted.
 */
export async function moveTransfersToIngredient(
  tx: Pick<Prisma.TransactionClient, "stockTransfer" | "stockTransferDismissal">,
  sourceId: string,
  targetId: string,
): Promise<{ transfers: number; dismissals: number }> {
  const transfers = await tx.stockTransfer.updateMany({
    where: { canonicalIngredientId: sourceId },
    data: { canonicalIngredientId: targetId },
  })
  const keyOf = (d: { fromStoreId: string; toStoreId: string; weekKey: string }) => `${d.fromStoreId}|${d.toStoreId}|${d.weekKey}`
  const held = new Set(
    (
      await tx.stockTransferDismissal.findMany({
        where: { canonicalIngredientId: targetId },
        select: { fromStoreId: true, toStoreId: true, weekKey: true },
      })
    ).map(keyOf),
  )
  const source = await tx.stockTransferDismissal.findMany({
    where: { canonicalIngredientId: sourceId },
    select: { id: true, fromStoreId: true, toStoreId: true, weekKey: true },
  })
  const colliding = source.filter((d) => held.has(keyOf(d))).map((d) => d.id)
  if (colliding.length > 0) await tx.stockTransferDismissal.deleteMany({ where: { id: { in: colliding } } })
  const dismissals = await tx.stockTransferDismissal.updateMany({
    where: { canonicalIngredientId: sourceId },
    data: { canonicalIngredientId: targetId },
  })
  return { transfers: transfers.count, dismissals: dismissals.count }
}
