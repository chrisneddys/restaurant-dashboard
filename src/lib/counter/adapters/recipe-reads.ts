import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { savedAccountRead } from "@/lib/cache/saved-account-read"
import { savedRangeRead, savedSpan } from "@/lib/counter/adapters/saved-range-read"
import { decodeSaved, encodeSaved } from "@/lib/counter/adapters/ingredient-saved-json"
import { getItemEconomics, rollUpByRecipe } from "@/lib/counter/item-economics"
import { splitReach } from "@/lib/counter/ingredient-reach"
import { batchRecipeCosts, type RecipeCostResult } from "@/lib/recipe-cost"

/**
 * One recipe's page (`adapters/recipe.ts`): its reads, shared within a
 * request and saved across requests.
 *
 * ## The shape before
 *
 * The recipe's row was read twice in a row (the masthead's name, then the top
 * of the loader), and every view costed every recipe on the account
 * (`batchRecipeCosts`, a 0.5 s `Recipe.findMany`) and re-read the pantry, the
 * other recipes, the POS names, the unbought-ingredient spend, the booked-cost
 * trend and the range's economics — none of it saved.
 *
 * ## The shape now
 *
 * | payload                      | tables                                        | version                        |
 * |------------------------------|-----------------------------------------------|--------------------------------|
 * | row                          | Recipe                                        | global generation              |
 * | fold (account-wide)          | Recipe, RecipeIngredient, CanonicalIngredient | global generation              |
 * |                              | (+ the canonical costs: IngredientSkuMatch,   |                                |
 * |                              | IngredientAlias, Invoice, InvoiceLineItem,    |                                |
 * |                              | Store), OtterItemMapping, OtterSubItemMapping |                                |
 * | trend (stores, end day)      | DailyCogsItem                                 | the trend's days' version      |
 * | economics (stores, range)    | DailyCogsItem, Store, the order feed          | the range's version            |
 * |                              | (`getItemDiscounts`)                          |                                |
 *
 * Every writer of the fold's tables writes through the hooked Prisma client
 * outside `withScopedWrites`: the recipe editor's actions (`upsertRecipe` in
 * an interactive transaction, whose commit is covered by the hook's `after`
 * bump; `confirmRecipe`, `deleteRecipe`), the mapping actions, and the
 * canonical-cost writers listed in `canonical-cost-batch.ts`. So an edit on
 * this page shows on the next render. `DailyCogsItem` is written by the COGS
 * sweep (scoped: it bumps the days it wrote) and by a recompute (unscoped:
 * the generation); the order feed by the hourly sync (scoped) and the manual
 * syncs (unscoped). Hence `savedRangeRead` for those two, which reads both.
 *
 * ## This recipe's walk is not in the fold
 *
 * `walked` is taken from `batchRecipeCosts` when the fold is handed out, not
 * saved inside it. That function saves the whole account's walk under the
 * same generation, and it is what fills in a cost dated "now" (a canonical
 * with neither an invoice line nor a `costUpdatedAt`, which the builder prints
 * as the price's age, "today") at hand-out time. A copy frozen in the fold
 * would have to redo that; reading the shared answer cannot get it wrong.
 */

/* -- the row ------------------------------------------------------------ */

/** The saved row's name in its key. Bump with any change to the select. */
export const RECIPE_ROW_LOAD = "recipe-row:v1"

export interface RecipeRow {
  id: string
  itemName: string
  category: string
  servingSize: number
  notes: string | null
  isSellable: boolean
  isConfirmed: boolean
  foodCostOverride: number | null
  yieldUnit: string | null
}

/** The recipe's row, or null when it is not this account's — one read per request. */
export const readRecipeRow = cache(async (accountId: string, recipeId: string): Promise<RecipeRow | null> => {
  const saved = await savedAccountRead(`${RECIPE_ROW_LOAD}:${recipeId}`, accountId, async () =>
    encodeSaved({
      row: await prisma.recipe.findFirst({
        where: { id: recipeId, accountId },
        select: {
          id: true, itemName: true, category: true, servingSize: true, notes: true,
          isSellable: true, isConfirmed: true, foodCostOverride: true, yieldUnit: true,
        },
      }),
    }),
  )
  return decodeSaved<{ row: RecipeRow | null }>(saved).row
})

/* -- the fold: account-wide --------------------------------------------- */

/** The saved fold's name in its key. Bump with any change to `RecipeFold`. */
export const RECIPE_FOLD_LOAD = "recipe-fold:v2"

export interface RecipeFold {
  /** This recipe's walk; null when the walk left it out (a cycle). */
  walked: RecipeCostResult | null
  /** Every OTHER recipe's per-serving cost, for those the walk costed. */
  componentCost: Array<[string, number]>
  /** Recipes reachable from this one through its components, itself included. */
  reachable: string[]
  /** Recipes that use this one as a component, in the walk's order. */
  usedIn: Array<{ id: string; name: string }>
  canonicals: Array<{
    id: string
    name: string
    category: string | null
    recipeUnit: string | null
    costPerRecipeUnit: number | null
  }>
  allRecipes: Array<{ id: string; itemName: string; yieldUnit: string | null; category: string }>
  posItems: Array<{ name: string; stores: number }>
  posSubItems: Array<{ name: string; stores: number }>
  /** Ingredients bought that reach no recipe: the supplies half. */
  packaging: { n: number; spend: number }
}

/** As saved: everything but this recipe's walk (see the module comment). */
type SavedFold = Omit<RecipeFold, "walked">

async function readFold(
  accountId: string,
  recipeId: string,
  costsP: Promise<Map<string, RecipeCostResult>>,
): Promise<SavedFold> {
  const [costs, canonicals, allRecipes, posItems, posSubItems, orphanSupplies] = await Promise.all([
    costsP,
    prisma.canonicalIngredient.findMany({
      where: { accountId },
      select: { id: true, name: true, category: true, recipeUnit: true, costPerRecipeUnit: true },
      orderBy: { name: "asc" },
    }),
    prisma.recipe.findMany({
      where: { accountId, id: { not: recipeId } },
      select: { id: true, itemName: true, yieldUnit: true, category: true },
      orderBy: { itemName: "asc" },
    }),
    // The account boundary through the recipe: a mapping is read only for a
    // recipe that is this account's.
    prisma.$queryRaw<Array<{ name: string; stores: number }>>`
      SELECT m."otterItemName" AS name, COUNT(DISTINCT m."storeId")::int AS stores
      FROM "OtterItemMapping" m JOIN "Recipe" r ON r.id = m."recipeId"
      WHERE m."recipeId" = ${recipeId} AND r."accountId" = ${accountId}
      GROUP BY 1 ORDER BY 2 DESC, 1`,
    prisma.$queryRaw<Array<{ name: string; stores: number }>>`
      SELECT m."otterSubItemName" AS name, COUNT(DISTINCT m."storeId")::int AS stores
      FROM "OtterSubItemMapping" m JOIN "Recipe" r ON r.id = m."recipeId"
      WHERE m."recipeId" = ${recipeId} AND r."accountId" = ${accountId}
      GROUP BY 1 ORDER BY 2 DESC, 1`,
    prisma.$queryRaw<Array<{ id: string; name: string; category: string | null; spend: number }>>`
      SELECT ci.id, ci.name, ci.category, COALESCE(SUM(li."extendedPrice"), 0)::float AS spend
      FROM "CanonicalIngredient" ci
      LEFT JOIN "InvoiceLineItem" li ON li."canonicalIngredientId" = ci.id
      WHERE ci."accountId" = ${accountId}
        AND NOT EXISTS (
          SELECT 1 FROM "RecipeIngredient" ri WHERE ri."canonicalIngredientId" = ci.id
        )
      GROUP BY ci.id`,
  ])

  const reach = splitReach(orphanSupplies)

  // Sub-recipes that would NOT make a cycle. A recipe already reachable from
  // this one cannot also contain it, and `upsertRecipe` would reject the save
  // — better to leave it out of the picker than to offer a choice that throws.
  const reachable = new Set<string>()
  const mark = (id: string) => {
    if (reachable.has(id)) return
    reachable.add(id)
    for (const l of costs.get(id)?.lines ?? []) if (l.kind === "component") mark(l.refId)
  }
  mark(recipeId)

  // Who would break if this recipe were deleted. `deleteRecipe` refuses when
  // anything uses it as a component, so the page says so up front instead of
  // offering a button that always throws.
  const usedIn: Array<{ id: string; name: string }> = []
  for (const [id, result] of costs) {
    if (id === recipeId) continue
    if (result.lines.some((l) => l.kind === "component" && l.refId === recipeId)) {
      usedIn.push({ id, name: result.itemName })
    }
  }

  const componentCost: Array<[string, number]> = []
  for (const r of allRecipes) {
    const sub = costs.get(r.id)
    if (sub) componentCost.push([r.id, sub.totalCost])
  }

  return {
    componentCost,
    reachable: [...reachable],
    usedIn,
    canonicals,
    allRecipes,
    posItems,
    posSubItems,
    packaging: { n: reach.supplies.n, spend: reach.supplies.spend },
  }
}

const foldThisRequest = cache(async (accountId: string, recipeId: string): Promise<RecipeFold> => {
  // Both under the same generation, read side by side; a miss of the fold
  // folds the same walk it hands out (read only, and encoded before this
  // returns).
  const costsP = batchRecipeCosts(accountId)
  const [saved, costs] = await Promise.all([
    savedAccountRead(`${RECIPE_FOLD_LOAD}:${recipeId}`, accountId, async () =>
      encodeSaved(await readFold(accountId, recipeId, costsP)),
    ),
    costsP,
  ])
  // `walked` first, where `RecipeFold` and the fold before it put it.
  return { walked: costs.get(recipeId) ?? null, ...decodeSaved<SavedFold>(saved) }
})

/** The account-wide half of the page, one per request (`getRecipeName` starts it). */
export function loadRecipeFold(accountId: string, recipeId: string): Promise<RecipeFold> {
  return foldThisRequest(accountId, recipeId)
}

/** Start the fold without waiting; the loader reports any failure. */
export function prefetchRecipeFold(accountId: string, recipeId: string): void {
  foldThisRequest(accountId, recipeId).catch(() => {})
}

/* -- the trend and the economics: by days ------------------------------- */

/** The saved trend's name in its key. Bump with any change to its rows. */
export const RECIPE_TREND_LOAD = "recipe-trend:v1"

export interface RecipeTrendDay {
  date: string
  cost: number | null
  qty: number
  partial: boolean
}

/**
 * The booked plate cost by day, the `days` days to the range's end, at these
 * stores. Scoped by store, like the economics beside it. At "All stores" the
 * clause is NOT a no-op: `getScopedStores` drops inactive stores, so a closed
 * location's days drop out of this average — the same set the economics use,
 * so the chart and the strip agree.
 */
export async function loadRecipeTrend(input: {
  accountId: string
  recipeId: string
  storeIds: string[]
  endDate: Date
  days: number
}): Promise<RecipeTrendDay[]> {
  const { accountId, recipeId, storeIds, endDate, days } = input
  if (storeIds.length === 0) return []
  // The SQL's window is `endDate::date` back `days - 1` days, by the UTC day
  // of `endDate` (a `Date` bound against `@db.Date`); the span names the same
  // days, which is what `savedSpan` keys on.
  const to = new Date(`${endDate.toISOString().slice(0, 10)}T00:00:00.000Z`)
  const from = new Date(to.getTime() - (days - 1) * 86_400_000)
  const saved = await savedRangeRead(
    RECIPE_TREND_LOAD,
    { a: accountId, r: recipeId, s: [...storeIds].sort(), e: endDate.toISOString(), n: days },
    savedSpan(from, to),
    async () => {
      const rows = await prisma.$queryRaw<Array<{ d: Date; unit_cost: number | null; qty: number; partial: boolean }>>`
            SELECT date AS d, AVG("unitCost")::float AS unit_cost,
                   SUM("qtySold")::int AS qty, BOOL_OR("partialCost") AS partial
            FROM "DailyCogsItem"
            WHERE "recipeId" = ${recipeId}
              AND "storeId" = ANY(${storeIds})
              AND date >= (${endDate}::date - MAKE_INTERVAL(days => ${days - 1}))
              AND date <= ${endDate}::date
            GROUP BY 1 ORDER BY 1`
      return encodeSaved({
        rows: rows.map((t) => ({
          date: t.d.toISOString().slice(0, 10),
          cost: t.unit_cost,
          qty: t.qty,
          partial: t.partial,
        })),
      })
    },
  )
  return decodeSaved<{ rows: RecipeTrendDay[] }>(saved).rows
}

/** The saved economics' name in its key. Bump with any change to `RecipeEconomicsFold`. */
export const RECIPE_ECONOMICS_LOAD = "recipe-economics:v1"

/** The five figures the page prints from `item-economics.ts`'s roll-up for this recipe. */
export interface RecipeEconomicsFold {
  units: number
  collected: number
  collectedUnitPrice: number | null
  plateCost: number | null
  marginPct: number | null
}

/**
 * Sold, collected, booked plate cost and margin — the shared definition
 * (`getItemEconomics`, rolled up by recipe), the same figures the Recipes
 * catalogue and the Menu items row print. Null when the recipe did not sell.
 */
export async function loadRecipeEconomics(input: {
  accountId: string
  recipeId: string
  storeIds: string[]
  startDate: Date
  endDate: Date
}): Promise<RecipeEconomicsFold | null> {
  const { accountId, recipeId, storeIds, startDate, endDate } = input
  const read = async () => {
    const sold = await getItemEconomics({ accountId, storeIds, startDate, endDate })
    const econ = rollUpByRecipe(sold.items.values()).get(recipeId) ?? null
    const fold: { econ: RecipeEconomicsFold | null } = {
      econ: econ && {
        units: econ.units,
        collected: econ.collected,
        collectedUnitPrice: econ.collectedUnitPrice,
        plateCost: econ.plateCost,
        marginPct: econ.marginPct,
      },
    }
    return encodeSaved(fold)
  }
  // No stores: `getItemEconomics` answers empty without a query. Not saved.
  if (storeIds.length === 0) return decodeSaved<{ econ: RecipeEconomicsFold | null }>(await read()).econ
  const saved = await savedRangeRead(
    RECIPE_ECONOMICS_LOAD,
    { a: accountId, r: recipeId, s: [...storeIds].sort(), w: [startDate.toISOString(), endDate.toISOString()] },
    savedSpan(startDate, endDate),
    read,
  )
  return decodeSaved<{ econ: RecipeEconomicsFold | null }>(saved).econ
}
