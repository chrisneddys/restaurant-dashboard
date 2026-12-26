import { readClosedAhead, withoutClosedDays } from "@/lib/counter/adapters/closed-ahead"
import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { batchedStoreRows } from "@/lib/counter/store-batch"
import { batchedDayRows } from "@/lib/counter/day-batch"
import { loadItemMappings } from "./store-inventory-context"
import {
  loadRecipeGraph,
  walkRecipeForIngredientSync,
  RecipeWalkCycleError,
  type RecipeGraph,
} from "./recipe-walk"

/**
 * Forecast-shaped depletion — the missing half of the reorder math.
 *
 * ## What was wrong with the number this replaces
 *
 * `computeDailyDepletionRate` returns a FLAT trailing mean: the last fourteen
 * days of theoretical usage divided by fourteen. `computeReorderRecommendation`
 * then divides on-hand by that scalar to get days of cover. Which means a
 * Rams-game Friday and a wet Tuesday consume stock at exactly the same rate,
 * and the one week of the year the kitchen is busiest is the week the cover
 * figure is most wrong — in the direction that runs the restaurant out.
 *
 * That is not a modelling gap. Every input for the correct number is already
 * on file and has been for months:
 *
 *   - `ForecastMenuItem` — daily predicted quantity per (store, item), with
 *     conformal P10/P90 and a MinTrace-reconciled variant, written nightly by
 *     `ml/run_nightly.py`.
 *   - `OtterItemMapping` — the item's recipe. (`otterItemSkuId` carries the
 *     Otter item NAME, not a synthetic sku; `food-cost-forecast-actions.ts`
 *     joins on exactly this pair and is the precedent copied here.)
 *   - `walkRecipeForIngredientSync` — the recipe forest exploded to canonical
 *     ingredients in recipe units, cycle-safe, against one preloaded graph.
 *
 * So this module is a JOIN, not a model. It asks the demand forecast the
 * question inventory needed answering all along: not "how much of this do we
 * get through on an average day", but "how much of this does *the week that is
 * actually coming* get through, day by day".
 *
 * ## Newest generation only
 *
 * `ForecastMenuItem` is append-only across model generations, the same trap
 * `newestGenerationPerDay` guards on the revenue side. Summing every row for a
 * date multiplies demand by however many times the nightly has run over it.
 * Deduped here on (store, sku, date) by `generatedAt`.
 *
 * ## Tenancy
 *
 * `accountId` is the boundary. The ingredient read filters on it directly and
 * the recipe graph is loaded for that account; `storeIds` must already have
 * been resolved through `resolveStoreContext` by the caller.
 */

/** One day of predicted consumption for one ingredient, in recipe units. */
interface ForecastDepletionDay {
  /** ISO day, UTC. */
  date: string
  qty: number
}

interface ForecastDepletionResult {
  ingredientId: string
  recipeUnit: string
  /** Ordered from the window's first day forward. One entry per day asked for. */
  days: ForecastDepletionDay[]
  /** Σ days[].qty. */
  totalQty: number
  /** totalQty / days.length — the flat rate this window IMPLIES, for comparison. */
  meanPerDay: number
  /**
   * True when at least one forecast row could not be exploded: no recipe
   * mapping for the item, or a cycle in the recipe graph. The figure is then a
   * floor rather than an estimate, and a caller that shows it should say so.
   */
  partial: boolean
}

const MS_PER_DAY = 24 * 60 * 60 * 1000

function ymd(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/**
 * Predicted consumption per ingredient per day over a forward window.
 *
 * Returns a map keyed by ingredient id. An ingredient with no forecast demand
 * still gets an entry — a row of zeroes and `totalQty: 0` — because "nothing
 * predicted" and "not asked about" are different answers and the caller has to
 * be able to tell them apart.
 */
export async function computeForecastShapedDepletion(input: {
  accountId: string
  storeIds: string[]
  ingredientIds: string[]
  /** First day of the window, inclusive. Truncated to a UTC day. */
  from: Date
  /** How many days forward, inclusive of `from`. */
  days: number
  /**
   * Rows the caller already read in this request, so they are not read again:
   * the account's ingredients (already filtered by `accountId`; only those in
   * `ingredientIds` are used) and the stores' item→recipe links (every link
   * of every store in `storeIds`). Absent: read here, as before.
   */
  known?: {
    ingredients: ReadonlyArray<{ id: string; recipeUnit: string | null }>
    mappings: ReadonlyArray<{ storeId: string; otterItemName: string; recipeId: string }>
    /**
     * The stores' forecast rows, read before the window was known
     * (`readForecastRows`) over a span that holds it: only rows of
     * `storeIds` dated inside the window are used, the rows the read here
     * would have returned, in the order the wider read gave them.
     */
    forecastRows?: Promise<ForecastRow[]>
  }
}): Promise<Map<string, ForecastDepletionResult>> {
  const out = new Map<string, ForecastDepletionResult>()
  if (input.ingredientIds.length === 0 || input.storeIds.length === 0 || input.days <= 0) {
    return out
  }

  const start = new Date(Date.UTC(
    input.from.getUTCFullYear(),
    input.from.getUTCMonth(),
    input.from.getUTCDate(),
  ))
  const end = new Date(start.getTime() + input.days * MS_PER_DAY)
  const dayKeys: string[] = []
  for (let i = 0; i < input.days; i++) {
    dayKeys.push(ymd(new Date(start.getTime() + i * MS_PER_DAY)))
  }

  const known = input.known
  const wanted = known ? new Set(input.ingredientIds) : null
  const [ingredients, forecastRows, mappings, graph] = await Promise.all([
    known
      ? known.ingredients.filter((i) => wanted!.has(i.id))
      : accountIngredientUnits(input.accountId).then((rows) => {
          // The tenancy boundary. An ingredient id from a query string reaches
          // this function untrusted; reading only the account's own ingredients
          // (`accountId`) is what makes the id safe rather than the caller's
          // promise about where it came from.
          const ids = new Set(input.ingredientIds)
          return rows.filter((r) => ids.has(r.id))
        }),
    known?.forecastRows
      ? known.forecastRows.then((rows) => {
          // `forecastDate` is a @db.Date (UTC midnight) and `start`/`end` are
          // UTC midnights, so this is the read's own `gte`/`lt`.
          const mine = new Set(input.storeIds)
          return rows.filter((r) => mine.has(r.storeId) && r.forecastDate >= start && r.forecastDate < end)
        })
      : readForecastRows(input.accountId, input.storeIds, start, end),
    // The same links `loadStoreRows` reads for on hand: one read of them.
    known ? known.mappings : loadItemMappings(input.accountId, input.storeIds),
    loadRecipeGraph(input.accountId),
  ])

  for (const ing of ingredients) {
    out.set(ing.id, {
      ingredientId: ing.id,
      recipeUnit: ing.recipeUnit ?? "",
      days: dayKeys.map((date) => ({ date, qty: 0 })),
      totalQty: 0,
      meanPerDay: 0,
      partial: false,
    })
  }
  if (out.size === 0) return out

  // Newest generation per (store, sku, date). See the file note.
  type Row = (typeof forecastRows)[number]
  const newest = new Map<string, Row>()
  for (const r of forecastRows) {
    const key = `${r.storeId}|${r.otterItemSkuId}|${ymd(r.forecastDate)}`
    const prior = newest.get(key)
    if (!prior || r.generatedAt > prior.generatedAt) newest.set(key, r)
  }

  // Per-store, because the same Otter item name can map to different recipes
  // in different kitchens.
  const recipeByStoreItem = new Map<string, string>()
  for (const m of mappings) {
    recipeByStoreItem.set(`${m.storeId}|${m.otterItemName}`, m.recipeId)
  }

  const dayIndex = new Map(dayKeys.map((k, i) => [k, i]))
  const perServing = new Map<string, number>()

  for (const row of newest.values()) {
    const idx = dayIndex.get(ymd(row.forecastDate))
    if (idx === undefined) continue
    const recipeId = row.otterItemSkuId
      ? recipeByStoreItem.get(`${row.storeId}|${row.otterItemSkuId}`)
      : undefined
    if (!recipeId) {
      // An unmapped item is demand we cannot explode. Every ingredient's
      // figure is a floor while one exists, so all of them are marked.
      for (const r of out.values()) r.partial = true
      continue
    }
    for (const result of out.values()) {
      const cacheKey = `${recipeId}|${result.ingredientId}`
      let per = perServing.get(cacheKey)
      if (per === undefined) {
        per = walkSafe(graph, recipeId, result.ingredientId, result.recipeUnit, result)
        perServing.set(cacheKey, per)
      }
      if (per === 0) continue
      result.days[idx].qty += per * row.predictedQty
    }
  }

  for (const result of out.values()) {
    result.totalQty = result.days.reduce((s, d) => s + d.qty, 0)
    result.meanPerDay = result.totalQty / result.days.length
  }
  return out
}

/** One forecast row, as `computeForecastShapedDepletion` reads it. */
export type ForecastRow = {
  storeId: string
  otterItemSkuId: string
  forecastDate: Date
  predictedQty: number
  generatedAt: Date
}

/**
 * A forecast row with the band and reconciliation columns as well: what
 * Decisions' food-cost forecast reads (`getFoodCostForecast`). Every read of
 * this table here selects these, so that forecast's week (always inside
 * run-out's fortnight on Decisions) is cut from run-out's read instead of
 * being a second read of the same stores and days.
 */
export type ForecastRowWithBands = ForecastRow & {
  p10: number | null
  p90: number | null
  reconciledQty: number | null
  reconciledAt: Date | null
}

const MENU_FORECAST_DAY_MS = 86_400_000

/**
 * The stores' menu item forecast dated `[start, end)` (UTC days), filtered
 * by the account as well as the stores.
 *
 * Every store's forecast for a window in one read per render: run-out asks
 * store by store, and each store read this table for its own id.
 * `batchedStoreRows` gives each call only its own stores' rows; then
 * `batchedDayRows` gives a window inside one already read (the food-cost
 * forecast's week inside run-out's fortnight) its days of that read. Exported
 * so a caller that knows the window only later (draft orders starts it the
 * day after today once today's sales are in) can start the read with the page
 * and hand it in as `known.forecastRows`, over a span that holds the window.
 *
 * `forecastDate` is a `@db.Date`, which Postgres compares by the bound's UTC
 * day, so `gte: start, lt: end` keeps exactly the UTC days
 * `[day(start), day(end) - 1]`; that is the range handed to the day batcher.
 */
export async function readForecastRows(
  accountId: string,
  storeIds: string[],
  start: Date,
  end: Date,
): Promise<ForecastRowWithBands[]> {
  const first = start.toISOString().slice(0, 10)
  const endDay = Date.parse(`${end.toISOString().slice(0, 10)}T00:00:00.000Z`)
  const last = new Date(endDay - MENU_FORECAST_DAY_MS).toISOString().slice(0, 10)
  if (first > last) return []
  const rows = batchedStoreRows({
    group: `forecast-depletion|${accountId}|${first}|${last}`,
    storeIds,
    storeOf: (r) => r.storeId,
    load: (ids: string[]) =>
      batchedDayRows({
        group: `forecast-menu-days|${accountId}|${[...ids].sort().join(",")}`,
        range: { first, last },
        dayOf: (r: ForecastRowWithBands) => r.forecastDate.toISOString().slice(0, 10),
        load: (r) =>
          prisma.forecastMenuItem.findMany({
            where: {
              storeId: { in: ids },
              store: { accountId },
              forecastDate: {
                gte: new Date(`${r.first}T00:00:00.000Z`),
                lte: new Date(`${r.last}T00:00:00.000Z`),
              },
            },
            select: {
              storeId: true,
              otterItemSkuId: true,
              forecastDate: true,
              predictedQty: true,
              generatedAt: true,
              p10: true,
              p90: true,
              reconciledQty: true,
              reconciledAt: true,
            },
          }),
      }),
  })
  return withoutClosedDays(await rows, await readClosedAhead(accountId))
}

/**
 * The account's ingredients and their recipe units, once per render: run-out
 * asks for every store's forecast with the same ingredient list, and each
 * call read these rows again. Each call keeps only the ids it asked for.
 */
const accountIngredientUnits = cache((accountId: string) =>
  prisma.canonicalIngredient.findMany({
    where: { accountId },
    select: { id: true, recipeUnit: true },
  }),
)

/** A cycle is a data defect, not a crash: the ingredient reports partial. */
function walkSafe(
  graph: RecipeGraph,
  recipeId: string,
  ingredientId: string,
  recipeUnit: string,
  result: ForecastDepletionResult,
): number {
  try {
    return walkRecipeForIngredientSync(graph, recipeId, ingredientId, recipeUnit)
  } catch (e) {
    if (e instanceof RecipeWalkCycleError) {
      result.partial = true
      return 0
    }
    throw e
  }
}

interface CoverFromSeries {
  /**
   * Days of cover, fractional. `null` when the series consumes nothing at all
   * and no tail rate is known — an ingredient nothing on the menu uses has no
   * cover figure, and printing "∞ days" would be a claim about the future.
   */
  coverDays: number | null
  /** True when on-hand survives the whole forecast window and the tail is an extrapolation. */
  beyondHorizon: boolean
}

/**
 * Days of cover against a DAY-BY-DAY demand series rather than a scalar rate.
 *
 * This is the whole point of the module: the same on-hand quantity buys fewer
 * days when the busy days come first. Stock is drawn down day by day and the
 * crossing is interpolated inside the day it happens, so an ingredient that
 * runs out at lunch on the fourth day reads 3.4 days, not 4.
 *
 * Past the end of the forecast horizon there is nothing left to shape the
 * demand with, so the remainder is extrapolated at `tailRate` — normally the
 * window's own mean. That part is flagged: it is the old flat assumption, and
 * a caller that draws a marker for it should draw it differently.
 */
export function coverDaysFromSeries(
  onHand: number,
  series: number[],
  tailRate: number,
): CoverFromSeries {
  if (onHand <= 0) return { coverDays: 0, beyondHorizon: false }

  let remaining = onHand
  for (let i = 0; i < series.length; i++) {
    const demand = series[i]
    if (demand <= 0) continue
    if (remaining <= demand) {
      // Interpolate inside the day. `remaining / demand` is the fraction of
      // that day's trade the stock covers.
      return { coverDays: i + remaining / demand, beyondHorizon: false }
    }
    remaining -= demand
  }

  if (tailRate <= 0) return { coverDays: null, beyondHorizon: true }
  return { coverDays: series.length + remaining / tailRate, beyondHorizon: true }
}
