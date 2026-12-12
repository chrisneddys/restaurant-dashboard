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
  const { accountId } = scope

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

/* ─────────────────────────────── sub-items (modifiers) ─────────────────────────────── */

