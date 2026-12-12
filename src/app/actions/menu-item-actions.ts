// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import "server-only"
import { getAuthScope } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import { getAccountStoreRows } from "@/lib/account-stores"
import { revalidatePath } from "next/cache"

/**
 * A POS item mapped to (or off) a recipe moves the catalogue's mapped column
 * and margins, the recipes' sold counts, and the ingredient usage behind them.
 */
function revalidateMappingPages() {
  revalidatePath("/dashboard/menu/catalog")
  revalidatePath("/dashboard/ingredients")
  revalidatePath("/dashboard/recipes")
}

export async function mapOtterItemToRecipe(input: {
  otterItemName: string
  recipeId: string
}): Promise<void> {
  const scope = await getAuthScope()
  if (!scope) throw new Error("Not authenticated")
  const { ownerId, accountId } = scope

  // The one store query a request makes — `@/lib/account-stores`. This caller
  // counts inactive stores too, which is why the shared query does not filter.
  const stores = await getAccountStoreRows(accountId)
  const recipe = await prisma.recipe.findFirst({
    where: { id: input.recipeId, accountId },
    select: { id: true },
  })
  if (!recipe) throw new Error("Recipe not found")

  await prisma.$transaction(
    stores.map((s) =>
      prisma.otterItemMapping.upsert({
        where: {
          storeId_otterItemName: {
            storeId: s.id,
            otterItemName: input.otterItemName,
          },
        },
        create: {
          storeId: s.id,
          otterItemName: input.otterItemName,
          recipeId: input.recipeId,
        },
        update: { recipeId: input.recipeId, confirmedAt: new Date() },
      })
    )
  )

  void stores
  revalidateMappingPages()
}

/**
 * Bulk-confirm a list of (POS item → recipe) mappings in one round trip.
 * Used by the "Confirm N high-confidence matches" topbar action on
 * /dashboard/recipes when ML's top suggestion is high-confidence (≥0.75).
 *
 * Mirrors `mapOtterItemToRecipe`: validates every recipe is in the caller's
 * account, then upserts an OtterItemMapping for every (store × pair). One
 * transaction so the operator either gets all-or-nothing — partial commits
 * would make the post-action P&L count untrustworthy.
 */
export async function mapOtterItemsBatch(
  pairs: { otterItemName: string; recipeId: string }[]
): Promise<{ mapped: number }> {
  const scope = await getAuthScope()
  if (!scope) throw new Error("Not authenticated")
  const { accountId } = scope

  if (pairs.length === 0) return { mapped: 0 }

  // The one store query a request makes — `@/lib/account-stores`. This caller
  // counts inactive stores too, which is why the shared query does not filter.
  const stores = await getAccountStoreRows(accountId)
  if (stores.length === 0) return { mapped: 0 }

  const recipeIds = Array.from(new Set(pairs.map((p) => p.recipeId)))
  const validRecipes = await prisma.recipe.findMany({
    where: { id: { in: recipeIds }, accountId },
    select: { id: true },
  })
  const validIds = new Set(validRecipes.map((r) => r.id))
  const filtered = pairs.filter((p) => validIds.has(p.recipeId))
  if (filtered.length === 0) return { mapped: 0 }

  await prisma.$transaction(
    filtered.flatMap((p) =>
      stores.map((s) =>
        prisma.otterItemMapping.upsert({
          where: {
            storeId_otterItemName: {
              storeId: s.id,
              otterItemName: p.otterItemName,
            },
          },
          create: {
            storeId: s.id,
            otterItemName: p.otterItemName,
            recipeId: p.recipeId,
          },
          update: { recipeId: p.recipeId, confirmedAt: new Date() },
        })
      )
    )
  )

  revalidateMappingPages()
  return { mapped: filtered.length }
}

/* ─────────────────────────────── sub-items (modifiers) ─────────────────────────────── */

