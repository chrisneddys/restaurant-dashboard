import type { Prisma } from "@/generated/prisma/client"

/**
 * A new store sells the same menu, and Otter gives an add-on the same code at
 * every store, so it starts with the recipe links its account already made.
 * Without them every topping there costs $0 until someone links it again.
 * Where two stores disagree, the link confirmed last wins.
 */
export async function copyRecipeLinks(
  tx: Pick<Prisma.TransactionClient, "otterItemMapping" | "otterSubItemMapping">,
  { accountId, storeId }: { accountId: string; storeId: string },
): Promise<void> {
  const from = {
    where: { store: { accountId }, recipe: { accountId }, storeId: { not: storeId } },
    orderBy: { confirmedAt: "desc" },
  } as const
  const [items, addOns] = await Promise.all([
    tx.otterItemMapping.findMany({ ...from, select: { otterItemName: true, skuId: true, recipeId: true } }),
    tx.otterSubItemMapping.findMany({ ...from, select: { skuId: true, otterSubItemName: true, recipeId: true } }),
  ])
  // `skipDuplicates` keeps the first row of each name or code: the newest.
  await tx.otterItemMapping.createMany({ data: items.map((m) => ({ ...m, storeId })), skipDuplicates: true })
  await tx.otterSubItemMapping.createMany({ data: addOns.map((m) => ({ ...m, storeId })), skipDuplicates: true })
}
