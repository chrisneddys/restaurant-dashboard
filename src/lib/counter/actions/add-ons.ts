"use server"

import { revalidatePath } from "next/cache"
import { upsertRecipe } from "@/app/actions/recipe-actions"
import { getAuthScope } from "@/lib/auth-scope"
import { getAccountStores } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"

/**
 * Tie an add-on the register rings to a recipe, so food cost counts it.
 *
 * It only ever adds: an add-on that already has a recipe at a store keeps it
 * (`skipDuplicates` on the store + code key), so this can fill a gap and never
 * repoint one. The code is checked against this account's own orders first.
 */
type Choice =
  | { recipeId: string }
  /** Start a recipe named after it, to fill in next. */
  | { start: "recipe" }
  /** Nothing goes on the plate ("Light salt"): a recipe that costs $0, set by hand. */
  | { start: "nothing" }

export async function setAddOnRecipe(skuId: string, choice: Choice): Promise<{ ok: true; recipeId: string } | { ok: false; error: string }> {
  try {
    const scope = await getAuthScope()
    if (!scope) return { ok: false, error: "You're signed out. Sign in again and save." }
    const { accountId } = scope
    const [stores, rung] = await Promise.all([
      getAccountStores(accountId),
      prisma.otterOrderSubItem.findFirst({
        where: { skuId: String(skuId), orderItem: { order: { store: { accountId } } } },
        select: { name: true },
        orderBy: { id: "desc" },
      }),
    ])
    if (!rung || stores.length === 0) return { ok: false, error: "That add-on is not on any of your orders." }

    // The name add-on recipes on this account already carry ("Mod: Extra Crispy").
    const itemName = `Mod: ${rung.name.trim().replace(/^mod:\s*/i, "")}`
    let recipeId: string
    if ("recipeId" in choice) {
      const recipe = await prisma.recipe.findFirst({ where: { id: String(choice.recipeId), accountId }, select: { id: true } })
      if (!recipe) return { ok: false, error: "That recipe no longer exists." }
      recipeId = recipe.id
    } else {
      const same = await prisma.recipe.findFirst({ where: { accountId, itemName, category: "Modifier" }, select: { id: true } })
      if (same && choice.start === "nothing") {
        return { ok: false, error: "A recipe with that name already exists. Pick it from the list instead." }
      }
      recipeId =
        same?.id ??
        (
          await upsertRecipe({
            itemName,
            category: "Modifier",
            servingSize: 1,
            yieldUnit: null,
            isSellable: false,
            notes: null,
            foodCostOverride: choice.start === "nothing" ? 0 : null,
            ingredients: [],
          })
        ).id
    }

    await prisma.otterSubItemMapping.createMany({
      data: stores.map((s) => ({ storeId: s.id, skuId: String(skuId), otterSubItemName: rung.name.trim(), recipeId })),
      skipDuplicates: true,
    })
    revalidatePath("/dashboard/menu", "layout")
    revalidatePath("/m/menu", "layout")
    return { ok: true, recipeId }
  } catch (err) {
    console.error("[add-ons.action]", err)
    return { ok: false, error: "Couldn't save. Try again." }
  }
}
