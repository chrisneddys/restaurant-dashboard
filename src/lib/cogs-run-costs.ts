import { prisma } from "@/lib/prisma"
import { getCanonicalIngredientCost, loadCostReads } from "@/lib/canonical-ingredients"
import { RECIPE_COST_SELECT, type RecipeCostIO } from "@/lib/recipe-cost"

type IngredientCost = Awaited<ReturnType<typeof getCanonicalIngredientCost>>

/** Recipes and ingredient prices for one food cost run: one store, every day up to `lastDay`. */
export interface RunCosts {
  /** The same answer as `getCanonicalIngredientCost(id, day, { storeId })`. */
  costOf(canonicalIngredientId: string, day: Date): Promise<IngredientCost>
  /** What `computeRecipeCost` walks for one day. */
  ioFor(day: Date): RecipeCostIO
}

/**
 * Read recipes, prices and bills once for the run. Until 2026-12-30 every dish
 * asked the database for each of its ingredients again, every day: the job had
 * grown to a minute per store (#552). The pricing rules are untouched; only
 * where the rows come from changed, and each (ingredient, day) is decided once.
 *
 * Throws when a read fails, which fails the run: never a day booked at $0 (#446).
 */
export async function loadRunCosts(input: {
  accountId: string
  storeId: string
  lastDay: Date
}): Promise<RunCosts> {
  const { accountId, storeId, lastDay } = input
  const [reads, recipes] = await Promise.all([
    loadCostReads(accountId, lastDay),
    prisma.recipe.findMany({ where: { accountId }, select: RECIPE_COST_SELECT }),
  ])
  const recipeById = new Map(recipes.map((r) => [r.id, r]))
  const decided = new Map<string, Promise<IngredientCost>>()

  const costOf: RunCosts["costOf"] = (id, day) => {
    const key = `${id}|${day.toISOString()}`
    let cost = decided.get(key)
    if (!cost) decided.set(key, (cost = getCanonicalIngredientCost(id, day, { storeId, reads })))
    return cost
  }

  return {
    costOf,
    ioFor: (day) => ({
      loadRecipe: (id) => recipeById.get(id) ?? null,
      resolveCost: (id) => costOf(id, day),
    }),
  }
}
