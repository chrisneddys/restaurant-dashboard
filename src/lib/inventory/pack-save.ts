import "server-only"
import { revalidatePath } from "next/cache"
import { bustTags } from "@/lib/cache/cached"
import { followedFactor, type PackCopies } from "@/lib/counter/pack-copies"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { prisma } from "@/lib/prisma"

/**
 * Carries a Sizes & list edit to the older columns that keep a copy, in one
 * transaction, then works the item's price out again from its newest bill.
 * Saved past costs are not touched here. True when the price moved.
 */
export async function savePackCopies(accountId: string, ingredientId: string, copies: PackCopies): Promise<boolean> {
  if (copies.recipeUnitsPerCase === null && copies.factors.length === 0) return false
  const links =
    copies.factors.length === 0
      ? []
      : await prisma.ingredientSkuMatch.findMany({
          where: { accountId, canonicalIngredientId: ingredientId },
          select: { id: true, fromUnit: true, conversionFactor: true },
        })
  const follow = links.flatMap((l) => {
    const to = followedFactor(l, copies.factors)
    return to === null ? [] : [prisma.ingredientSkuMatch.updateMany({ where: { id: l.id, accountId }, data: { conversionFactor: to } })]
  })
  await prisma.$transaction([
    ...follow,
    ...(copies.recipeUnitsPerCase === null
      ? []
      : [
          prisma.canonicalIngredient.updateMany({
            where: { id: ingredientId, accountId },
            data: { recipeUnitsPerCase: copies.recipeUnitsPerCase, ...(copies.innerPacksPerCase === null ? {} : { innerPacksPerCase: copies.innerPacksPerCase }) },
          }),
        ]),
  ])
  const cost = await recomputeCanonicalCost(ingredientId).catch((err) => {
    console.error("[pack] price not worked out again", err)
    return null
  })
  // The saved price moves read an item's pack; every plate reads its price.
  await bustTags(["invoices", `account:${accountId}`])
  for (const path of ["/dashboard/ingredients", "/dashboard/recipes", "/dashboard/menu/catalog"]) revalidatePath(path)
  return cost?.status === "updated"
}
