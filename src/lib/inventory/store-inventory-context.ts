import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { anchorLineWhere } from "./anchor-line"
import {
  loadRecipeGraph,
  walkRecipeForIngredientSync,
  type RecipeGraph,
} from "./recipe-walk"
import {
  depletionWindow,
  MS_PER_DAY,
  sumDeliveries,
  sumDepletion,
  type DeliveryLine,
  type SoldItem,
} from "./usage-math"
import type { RunningOnHandResult } from "./running-on-hand"

/**
 * Trailing-average daily depletion in `recipeUnit / day`. Its per-ingredient
 * loader (`computeDailyDepletionRate`, `depletion-rate.ts`) had no callers
 * left and was deleted on 2026-11-20; the batched maths below is the one copy.
 */
export interface DailyDepletionRateResult {
  asOf: Date
  storeId: string
  ingredientId: string
  windowStart: Date
  windowDays: number
  depletionQty: number
  ratePerDay: number
}

/**
 * Store-wide prefetch for the inventory dashboard.
 *
 * `computeRunningOnHand` and `computeDailyDepletionRate` each issue their own
 * queries per ingredient, and several of those queries (menu-item sales, item→
 * recipe mappings, the recipe tree) are identical for every ingredient at a
 * store. Called in a loop over a 76-item pantry that was ~760 round-trips to
 * render one page. This loads the same inputs once — six queries total — and
 * the readers below run the same arithmetic against them, sharing the pure
 * helpers in `usage-math.ts` so the two paths cannot drift.
 */

const DEFAULT_LOOKBACK_DAYS = 14

export interface StoreInventoryContext {
  storeId: string
  asOf: Date
  lookbackDays: number
  recipeGraph: RecipeGraph
  recipeByItemName: Map<string, string>
  /**
   * Menu-item sales after `salesCutoff` (all of them when there is no
   * cutoff) and at or before `asOf`, ascending by date.
   */
  sales: Array<SoldItem & { date: Date }>
  /**
   * Every sale at or before this, summed per item into `salesBefore` instead
   * of read day by day. It is the earliest date any reader below starts from
   * (the oldest last count, or the depletion lookback), so only an ingredient
   * that was never counted reaches back past it. Absent on a hand-built
   * context, where `sales` holds everything.
   */
  salesCutoff?: Date
  salesBefore?: SoldItem[]
  /** Latest COMPLETED count per ingredient. */
  lastCountByIngredient: Map<string, { qtyInRecipeUnit: number; countedAt: Date }>
  /** Matched invoice lines at or before `asOf`, grouped by ingredient. */
  deliveriesByIngredient: Map<string, Array<DeliveryLine & { invoiceDate: Date }>>
  /** Adjustments at or before `asOf`, grouped by ingredient. */
  adjustmentsByIngredient: Map<string, Array<{ qty: number; occurredAt: Date }>>
}

/**
 * A store's mappings, invoice lines, adjustments and finished-count lines:
 * everything a context reads that does not depend on `asOf`, once per render.
 *
 * One Inventory page view builds a context per store for To order (as of
 * now) and another for Not accounted for (as of the store's last count), and
 * each built its own copy of these four reads: on 2026-12-09 that was half of
 * the 84 queries `/m/count` made, all of them returning rows another call in
 * the same render had already read. `loadStoreInventoryContext` now reads
 * them here and applies its own `asOf` in JS, the same `<=` the queries
 * applied, so every figure is the one the per-call reads gave.
 *
 * React `cache` memoizes for one server render only. Outside a render (the
 * count actions, the calibration job) it is a plain call per context, the
 * same four reads as before.
 *
 * Draft orders also hand the count lines and adjustments to the store's item
 * flow (`loadItemFlows`' `known`), which would otherwise read the same rows
 * again; `stockCountId` and `reason` are selected for it. Filters by
 * `storeId` alone: a caller checks the store is in the account first.
 */
export const loadStoreRows = cache(async (storeId: string) => {
  const [mappings, countLines, deliveryLines, adjustments] = await Promise.all([
    prisma.otterItemMapping.findMany({
      where: { storeId },
      select: { otterItemName: true, recipeId: true },
    }),
    // Newest first: `lastCountByIngredient` and the sales cutoff take the
    // first line per ingredient as its last count.
    prisma.stockCountLine.findMany({
      where: {
        ...anchorLineWhere,
        stockCount: { storeId, status: "COMPLETED" },
      },
      select: {
        stockCountId: true,
        canonicalIngredientId: true,
        qtyInRecipeUnit: true,
        stockCount: { select: { countedAt: true } },
      },
      orderBy: { stockCount: { countedAt: "desc" } },
    }),
    prisma.invoiceLineItem.findMany({
      where: {
        canonicalIngredientId: { not: null },
        invoice: { storeId },
      },
      select: {
        canonicalIngredientId: true,
        quantity: true,
        unit: true,
        invoice: { select: { invoiceDate: true } },
      },
    }),
    prisma.inventoryAdjustment.findMany({
      where: { storeId },
      select: { canonicalIngredientId: true, reason: true, qty: true, occurredAt: true },
    }),
  ])
  return { mappings, countLines, deliveryLines, adjustments }
})

export async function loadStoreInventoryContext(input: {
  storeId: string
  accountId: string
  asOf?: Date
  lookbackDays?: number
  /**
   * Read sales day by day from no later than this. For a caller that swaps
   * in counts older than the store's last ones (draft orders' "Skip this
   * week's count"): their starts can fall before the cutoff this function
   * would pick, and the readers below refuse a start before the cutoff.
   */
  earliestStart?: Date
}): Promise<StoreInventoryContext> {
  const asOf = input.asOf ?? new Date()
  const lookbackDays = input.lookbackDays ?? DEFAULT_LOOKBACK_DAYS

  // The store's rows that do not depend on `asOf`, read once per render and
  // cut to `asOf` here, exactly as the `lte: asOf` filters used to cut them.
  const rowsRead = loadStoreRows(input.storeId)
  const countLinesRead = rowsRead.then((r) => r.countLines.filter((l) => l.stockCount.countedAt <= asOf))

  // Sales were read day by day back to the store's first order (about 10k
  // rows a store, 272 ms on the live database) although every reader starts
  // at a count or at the lookback. Read day by day only from the earliest of
  // those, and sum everything older per item in the database: a reader that
  // reaches back further (an ingredient never counted) adds the sums, so
  // every figure is the one the full read gave.
  const salesRead = countLinesRead.then(async (lines) => {
    const lookbackStart = new Date(asOf.getTime() - lookbackDays * MS_PER_DAY)
    // The oldest LAST count: lines arrive newest first, so the first line per
    // ingredient is its last count (as `lastCountByIngredient` takes it).
    let cutoff = input.earliestStart && input.earliestStart < lookbackStart ? input.earliestStart : lookbackStart
    const seen = new Set<string>()
    for (const line of lines) {
      if (!line.canonicalIngredientId || seen.has(line.canonicalIngredientId)) continue
      seen.add(line.canonicalIngredientId)
      if (line.stockCount.countedAt < cutoff) cutoff = line.stockCount.countedAt
    }
    const [recent, before] = await Promise.all([
      prisma.otterMenuItem.findMany({
        where: { storeId: input.storeId, date: { gt: cutoff, lte: asOf } },
        select: {
          date: true,
          itemName: true,
          fpQuantitySold: true,
          tpQuantitySold: true,
        },
        orderBy: { date: "asc" },
      }),
      prisma.otterMenuItem.groupBy({
        by: ["itemName"],
        where: { storeId: input.storeId, date: { lte: cutoff } },
        _sum: { fpQuantitySold: true, tpQuantitySold: true },
      }),
    ])
    return {
      cutoff,
      recent,
      before: before.map((b) => ({
        itemName: b.itemName,
        fpQuantitySold: b._sum.fpQuantitySold,
        tpQuantitySold: b._sum.tpQuantitySold,
      })),
    }
  })

  const [recipeGraph, mappings, salesSplit, countLines, deliveryLines, adjustments] =
    await Promise.all([
      loadRecipeGraph(input.accountId),
      rowsRead.then((r) => r.mappings),
      salesRead,
      countLinesRead,
      rowsRead.then((r) =>
        r.deliveryLines.filter((l) => l.invoice.invoiceDate !== null && l.invoice.invoiceDate <= asOf),
      ),
      rowsRead.then((r) => r.adjustments.filter((a) => a.occurredAt <= asOf)),
    ])

  // countLines arrives newest-first, so the first row per ingredient wins —
  // the same row `findFirst` + `orderBy countedAt desc` would have returned.
  const lastCountByIngredient = new Map<
    string,
    { qtyInRecipeUnit: number; countedAt: Date }
  >()
  for (const line of countLines) {
    if (!line.canonicalIngredientId) continue
    if (lastCountByIngredient.has(line.canonicalIngredientId)) continue
    lastCountByIngredient.set(line.canonicalIngredientId, {
      qtyInRecipeUnit: line.qtyInRecipeUnit,
      countedAt: line.stockCount.countedAt,
    })
  }

  const deliveriesByIngredient = new Map<
    string,
    Array<DeliveryLine & { invoiceDate: Date }>
  >()
  for (const line of deliveryLines) {
    // An invoice with no date can't be placed relative to a count anchor, and
    // the per-ingredient query filtered on `invoiceDate` too, so it would have
    // been excluded there as well.
    if (!line.canonicalIngredientId || !line.invoice.invoiceDate) continue
    const bucket = deliveriesByIngredient.get(line.canonicalIngredientId) ?? []
    bucket.push({
      quantity: line.quantity,
      unit: line.unit,
      invoiceDate: line.invoice.invoiceDate,
    })
    deliveriesByIngredient.set(line.canonicalIngredientId, bucket)
  }

  const adjustmentsByIngredient = new Map<
    string,
    Array<{ qty: number; occurredAt: Date }>
  >()
  for (const adj of adjustments) {
    if (!adj.canonicalIngredientId) continue
    const bucket = adjustmentsByIngredient.get(adj.canonicalIngredientId) ?? []
    bucket.push({ qty: adj.qty, occurredAt: adj.occurredAt })
    adjustmentsByIngredient.set(adj.canonicalIngredientId, bucket)
  }

  return {
    storeId: input.storeId,
    asOf,
    lookbackDays,
    recipeGraph,
    recipeByItemName: new Map(mappings.map((m) => [m.otterItemName, m.recipeId])),
    sales: salesSplit.recent,
    salesCutoff: salesSplit.cutoff,
    salesBefore: salesSplit.before,
    lastCountByIngredient,
    deliveriesByIngredient,
    adjustmentsByIngredient,
  }
}

/**
 * Sales dated after `since`. A `since` before the cutoff (only an ingredient
 * with no count: its start is the epoch) also takes the per-item sums of
 * everything up to the cutoff, which is every sale it would have read.
 */
function salesAfter(ctx: StoreInventoryContext, since: Date): SoldItem[] {
  const recent = ctx.sales.filter((s) => s.date > since)
  if (!ctx.salesCutoff || since >= ctx.salesCutoff) return recent
  if (since.getTime() > 0) {
    // Not reachable from the readers here: the cutoff is the oldest start.
    throw new Error("store-inventory-context: a start before the sales cutoff that is not the epoch")
  }
  return [...(ctx.salesBefore ?? []), ...recent]
}

export interface ContextIngredient {
  id: string
  name: string
  recipeUnit: string | null
  /**
   * The pack definition, all four fields optional so a caller that has none
   * still type-checks — but a caller that omits them gets the pre-2026-08-28
   * behaviour, where every case-priced delivery was dropped. See
   * `convertDelivered` in `usage-math.ts`.
   */
  caseUnit?: string | null
  recipeUnitsPerCase?: number | null
  innerPackUnit?: string | null
  innerPacksPerCase?: number | null
}

/** Batched twin of `computeRunningOnHand` — same maths, no queries. */
export function runningOnHandFromContext(
  ctx: StoreInventoryContext,
  ingredient: ContextIngredient,
): RunningOnHandResult {
  const recipeUnit = ingredient.recipeUnit ?? ""
  const lastCount = ctx.lastCountByIngredient.get(ingredient.id)
  const baseQty = lastCount?.qtyInRecipeUnit ?? 0
  const baseAt = lastCount?.countedAt ?? null
  const sinceFilter = baseAt ?? new Date(0)

  const { deliveriesQty, partial } = sumDeliveries(
    (ctx.deliveriesByIngredient.get(ingredient.id) ?? []).filter(
      (l) => l.invoiceDate >= sinceFilter,
    ),
    recipeUnit,
    {
      caseUnit: ingredient.caseUnit ?? null,
      recipeUnitsPerCase: ingredient.recipeUnitsPerCase ?? null,
      innerPackUnit: ingredient.innerPackUnit ?? null,
      innerPacksPerCase: ingredient.innerPacksPerCase ?? null,
    },
  )

  const depletionQty = sumDepletion(
    salesAfter(ctx, sinceFilter),
    ctx.recipeByItemName,
    (recipeId) =>
      walkRecipeForIngredientSync(
        ctx.recipeGraph,
        recipeId,
        ingredient.id,
        recipeUnit,
      ),
  )

  const adjustmentsQty = (ctx.adjustmentsByIngredient.get(ingredient.id) ?? [])
    .filter((a) => a.occurredAt > sinceFilter)
    .reduce((sum, a) => sum + a.qty, 0)

  return {
    asOf: ctx.asOf,
    storeId: ctx.storeId,
    ingredientId: ingredient.id,
    ingredientName: ingredient.name,
    recipeUnit,
    baseQty,
    baseAt,
    deliveriesQty,
    depletionQty,
    adjustmentsQty,
    onHand: baseQty + deliveriesQty - depletionQty - adjustmentsQty,
    partial,
  }
}

/** Batched twin of `computeDailyDepletionRate` — same maths, no queries. */
export function dailyDepletionRateFromContext(
  ctx: StoreInventoryContext,
  ingredient: ContextIngredient,
): DailyDepletionRateResult {
  const recipeUnit = ingredient.recipeUnit ?? ""
  const lastCountAt = ctx.lastCountByIngredient.get(ingredient.id)?.countedAt ?? null
  const { windowStart, windowDays } = depletionWindow(
    ctx.asOf,
    lastCountAt,
    ctx.lookbackDays,
  )

  const depletionQty = sumDepletion(
    salesAfter(ctx, windowStart),
    ctx.recipeByItemName,
    (recipeId) =>
      walkRecipeForIngredientSync(
        ctx.recipeGraph,
        recipeId,
        ingredient.id,
        recipeUnit,
      ),
  )

  return {
    asOf: ctx.asOf,
    storeId: ctx.storeId,
    ingredientId: ingredient.id,
    windowStart,
    windowDays,
    depletionQty,
    ratePerDay: depletionQty / windowDays,
  }
}
