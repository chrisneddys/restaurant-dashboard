import "server-only"
import { revalidatePath } from "next/cache"
import type { Prisma } from "@/generated/prisma/client"
import { bustTags } from "@/lib/cache/cached"
import { followedFactor, type PackCopies } from "@/lib/counter/pack-copies"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { prisma } from "@/lib/prisma"

/**
 * Saves a Items & sizes edit (`listWrites`) and the older columns that keep a
 * copy of it, all or nothing, then works the item's price out again from its
 * newest bill unless the owner typed the price. Saved past costs are not
 * touched. True when the price moved.
 */
export async function savePack(
  accountId: string,
  ingredientId: string,
  copies: PackCopies,
  listWrites: Prisma.PrismaPromise<unknown>[],
): Promise<boolean> {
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
  if (copies.recipeUnitsPerCase !== null) {
    follow.push(
      prisma.canonicalIngredient.updateMany({
        where: { id: ingredientId, accountId },
        data: { recipeUnitsPerCase: copies.recipeUnitsPerCase, ...(copies.innerPacksPerCase === null ? {} : { innerPacksPerCase: copies.innerPacksPerCase }) },
      }),
    )
  }
  await prisma.$transaction([...listWrites, ...follow])

  let moved = false
  if (follow.length > 0) {
    const typed = await prisma.canonicalIngredient.findFirst({ where: { id: ingredientId, accountId }, select: { costSource: true } })
    if (typed?.costSource !== "manual") {
      const cost = await recomputeCanonicalCost(ingredientId).catch((err) => {
        console.error("[pack] price not worked out again", err)
        return null
      })
      moved = cost?.status === "updated"
    }
  }
  // Every page says prices in these boxes, so they are read again even when only the word changed.
  await bustTags(["invoices", `account:${accountId}`])
  for (const path of ["/dashboard/ingredients", "/dashboard/recipes", "/dashboard/menu/catalog"]) revalidatePath(path)
  return moved
}
