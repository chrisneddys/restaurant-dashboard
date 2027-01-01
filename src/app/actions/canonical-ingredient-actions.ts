// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import "server-only"
import { revalidatePath } from "next/cache"
import { bustTags } from "@/lib/cache/cached"
import { getAuthScope } from "@/lib/auth-scope"
import { prisma } from "@/lib/prisma"
import { typedCostError } from "@/lib/cost-input"
import { assertIngredientUnitChangeSafe } from "@/lib/recipe-validation"
import { syncCanonicalEmbedding } from "@/lib/ingredient-embedding-sync"
import { moveNotBuying } from "@/lib/inventory/not-buying"
import { moveTransfersToIngredient } from "@/lib/inventory/transfer-merge"

/**
 * Every desk page that reads a canonical ingredient or its cost: the
 * ingredient list, every recipe that costs off it, and the catalogue's
 * margins (left out when nothing that costs a plate changed).
 */
async function revalidateIngredientPages(
  accountId: string,
  { catalog = true }: { catalog?: boolean } = {},
) {
  // The saved price moves (`loadPriceMoves`) read an ingredient's unit, its
  // pack and which invoice lines it owns.
  await bustTags(["invoices", `account:${accountId}`])
  revalidatePath("/dashboard/ingredients")
  revalidatePath("/dashboard/recipes")
  if (catalog) revalidatePath("/dashboard/menu/catalog")
}

/**
 * Update the "recipe unit + cost per unit" fields on a canonical. Setting any
 * of these flags the canonical as manually edited (`costSource = "manual"`,
 * `costUpdatedAt = now`). Also lets the user toggle `costLocked` to block
 * future invoice-derived overrides.
 *
 * Pass `null` to clear a field.
 */
export async function updateCanonicalCost(input: {
  canonicalIngredientId: string
  recipeUnit?: string | null
  costPerRecipeUnit?: number | null
  costLocked?: boolean
}): Promise<void> {
  const scope = await getAuthScope()
  if (!scope) throw new Error("Not authenticated")
  const { accountId } = scope

  if (input.costPerRecipeUnit !== undefined && input.costPerRecipeUnit !== null) {
    // Negative, NaN/Infinity and absurd costs are refused (`cost-input.ts`).
    const costError = typedCostError(input.costPerRecipeUnit)
    if (costError) throw new Error(costError)
  }

  const existing = await prisma.canonicalIngredient.findFirst({
    where: { id: input.canonicalIngredientId, accountId },
    select: { id: true, name: true, recipeUnit: true, costPerRecipeUnit: true, costSource: true },
  })
  if (!existing) throw new Error("Canonical ingredient not found")
  if (input.recipeUnit !== undefined) {
    await assertIngredientUnitChangeSafe(existing, input.recipeUnit, accountId, prisma)
  }

  const data: {
    recipeUnit?: string | null
    costPerRecipeUnit?: number | null
    costSource?: "manual"
    costLocked?: boolean
    costUpdatedAt?: Date
  } = {}

  const touchedCost =
    input.recipeUnit !== undefined || input.costPerRecipeUnit !== undefined
  if (input.recipeUnit !== undefined) data.recipeUnit = input.recipeUnit
  if (input.costPerRecipeUnit !== undefined) {
    data.costPerRecipeUnit = input.costPerRecipeUnit
  }
  // `costUpdatedAt` is the day a typed price starts from, so saving the same
  // typed price again (the lock and unlock buttons send it too) must not move it.
  const now = input.costPerRecipeUnit === undefined ? existing.costPerRecipeUnit : input.costPerRecipeUnit
  const was = existing.costPerRecipeUnit
  const samePrice = now === was || (now != null && was != null && Math.abs(now - was) <= Math.abs(was) * 1e-6)
  const sameTyped =
    existing.costSource === "manual" &&
    samePrice &&
    (input.recipeUnit === undefined || input.recipeUnit === existing.recipeUnit)
  if (touchedCost && !sameTyped) {
    data.costSource = "manual"
    data.costUpdatedAt = new Date()
  }
  if (input.costLocked !== undefined) data.costLocked = input.costLocked

  if (Object.keys(data).length === 0) return

  await prisma.canonicalIngredient.update({
    where: { id: input.canonicalIngredientId },
    data,
  })

  await revalidateIngredientPages(accountId)
}

/**
 * Merge `sourceId` into `targetId`. Re-parents every table that FK's onto
 * CanonicalIngredient, then deletes the source. Target wins on unique-key
 * collisions (SKU match rules, per-store aliases, "Did this move?" answers).
 * StockTransfer, RecipeIngredient and IngredientMatchDecision must all be
 * re-parented before delete because their FKs are `onDelete: Restrict` — the
 * last also carries the
 * match/undo audit trail, which must survive the merge intact.
 */
export async function mergeCanonicalIngredients(input: {
  sourceId: string
  targetId: string
}): Promise<{
  lineItems: number
  aliases: number
  skuMatches: number
  recipeUses: number
  matchDecisions: number
}> {
  const scope = await getAuthScope()
  if (!scope) throw new Error("Not authenticated")
  const { accountId } = scope

  if (input.sourceId === input.targetId) {
    throw new Error("Cannot merge an ingredient into itself")
  }

  const [source, target] = await Promise.all([
    prisma.canonicalIngredient.findUnique({ where: { id: input.sourceId } }),
    prisma.canonicalIngredient.findUnique({ where: { id: input.targetId } }),
  ])
  if (!source || !target) throw new Error("Ingredient not found")
  if (source.accountId !== accountId || target.accountId !== accountId) {
    throw new Error("Not authorized")
  }

  const result = await prisma.$transaction(async (tx) => {
    const recipeUses = await tx.recipeIngredient.updateMany({
      where: { canonicalIngredientId: input.sourceId },
      data: { canonicalIngredientId: input.targetId },
    })

    const lineItems = await tx.invoiceLineItem.updateMany({
      where: { canonicalIngredientId: input.sourceId },
      data: { canonicalIngredientId: input.targetId },
    })

    const targetSkuKeys = new Set(
      (
        await tx.ingredientSkuMatch.findMany({
          where: { canonicalIngredientId: input.targetId },
          select: { vendorName: true, sku: true },
        })
      ).map((m) => `${m.vendorName}::${m.sku}`)
    )
    const sourceSkuRows = await tx.ingredientSkuMatch.findMany({
      where: { canonicalIngredientId: input.sourceId },
      select: { id: true, vendorName: true, sku: true },
    })
    const collidingSkuIds = sourceSkuRows
      .filter((m) => targetSkuKeys.has(`${m.vendorName}::${m.sku}`))
      .map((m) => m.id)
    if (collidingSkuIds.length > 0) {
      await tx.ingredientSkuMatch.deleteMany({
        where: { id: { in: collidingSkuIds } },
      })
    }
    const skuMatches = await tx.ingredientSkuMatch.updateMany({
      where: { canonicalIngredientId: input.sourceId },
      data: { canonicalIngredientId: input.targetId },
    })

    const targetAliasKeys = new Set(
      (
        await tx.ingredientAlias.findMany({
          where: { canonicalIngredientId: input.targetId },
          select: { storeId: true, rawName: true },
        })
      ).map((a) => `${a.storeId}::${a.rawName}`)
    )
    const sourceAliasRows = await tx.ingredientAlias.findMany({
      where: { canonicalIngredientId: input.sourceId },
      select: { id: true, storeId: true, rawName: true },
    })
    const collidingAliasIds = sourceAliasRows
      .filter((a) => targetAliasKeys.has(`${a.storeId}::${a.rawName}`))
      .map((a) => a.id)
    if (collidingAliasIds.length > 0) {
      await tx.ingredientAlias.deleteMany({
        where: { id: { in: collidingAliasIds } },
      })
    }
    const aliases = await tx.ingredientAlias.updateMany({
      where: { canonicalIngredientId: input.sourceId },
      data: { canonicalIngredientId: input.targetId },
    })

    // Re-parent the audit/undo trail too, or `canonicalIngredient.delete`
    // below fails against its `onDelete: Restrict` FK — and, worse, if it
    // didn't fail, the source's decision rows (including any UNDONE
    // suppression records) would be silently lost on cascade.
    const matchDecisions = await tx.ingredientMatchDecision.updateMany({
      where: { canonicalIngredientId: input.sourceId },
      data: { canonicalIngredientId: input.targetId },
    })

    // Orders sent hold the item's id in their lines.
    await tx.$executeRaw`UPDATE "SentOrder" SET "lines" = replace("lines"::text, ${input.sourceId}, ${input.targetId})::jsonb WHERE "accountId" = ${accountId} AND "lines"::text LIKE ${`%${input.sourceId}%`}`

    // Moves between stores (`onDelete: Restrict`) and the "Did this move?"
    // No answers, target winning on the answer's unique key.
    await moveTransfersToIngredient(tx, input.sourceId, input.targetId)
    await moveNotBuying(tx, input.sourceId, input.targetId)

    await tx.canonicalIngredient.delete({ where: { id: input.sourceId } })

    return {
      lineItems: lineItems.count,
      aliases: aliases.count,
      skuMatches: skuMatches.count,
      recipeUses: recipeUses.count,
      matchDecisions: matchDecisions.count,
    }
  })

  // The target just absorbed the source's aliases, and
  // buildCanonicalIngredientText folds alias rawNames into the embedded text
  // — so the target's existing vector now describes a narrower ingredient
  // than the one that exists. Refresh it outside the transaction: a stale
  // vector is a degraded match, but a failed embed must not roll back a
  // completed merge. (The source's own embedding row goes with it via the
  // CanonicalIngredientEmbedding cascade.)
  await syncCanonicalEmbedding(input.targetId)

  await revalidateIngredientPages(accountId)
  return result
}
