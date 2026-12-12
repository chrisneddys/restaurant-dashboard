import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { batchedStoreRows } from "@/lib/counter/store-batch"
import { WINDOW_MS } from "@/lib/counter/day-batch"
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
 * again; `stockCountId` and `reason` are selected for it. Every read filters
 * by the account (`store: { accountId }`) as well as by the store, so a store
 * id from another account reads nothing, whatever the caller checked first.
 */
export const loadStoreRows = cache(async (accountId: string, storeId: string) => {
  const [mappings, countLines, deliveryLines, adjustments] = await Promise.all([
    loadItemMappings(accountId, [storeId]).then((rows) =>
      rows.map((r) => ({ otterItemName: r.otterItemName, recipeId: r.recipeId })),
    ),
    // Newest first: `lastCountByIngredient` and the sales cutoff take the
    // first line per ingredient as its last count.
    shared(accountId, storeId, "count-lines", (r) => r.stockCount.storeId, (ids: string[]) =>
      prisma.stockCountLine.findMany({
        where: {
          ...anchorLineWhere,
          stockCount: { storeId: storeIn(ids), status: "COMPLETED", store: { accountId } },
        },
        select: {
          stockCountId: true,
          canonicalIngredientId: true,
          qtyInRecipeUnit: true,
          stockCount: { select: { countedAt: true, storeId: true } },
        },
        orderBy: { stockCount: { countedAt: "desc" } },
      }),
    ).then((rows) =>
      rows.map((r) => ({
        stockCountId: r.stockCountId,
        canonicalIngredientId: r.canonicalIngredientId,
        qtyInRecipeUnit: r.qtyInRecipeUnit,
        stockCount: { countedAt: r.stockCount.countedAt },
      })),
    ),
    shared(accountId, storeId, "invoice-lines", (r) => r.invoice.storeId ?? "", (ids: string[]) =>
      prisma.invoiceLineItem.findMany({
        where: {
          canonicalIngredientId: { not: null },
          invoice: { storeId: storeIn(ids), store: { accountId } },
        },
        select: {
          canonicalIngredientId: true,
          quantity: true,
          unit: true,
          invoice: { select: { invoiceDate: true, storeId: true } },
        },
      }),
    ).then((rows) =>
      rows.map((r) => ({
        canonicalIngredientId: r.canonicalIngredientId,
        quantity: r.quantity,
        unit: r.unit,
        invoice: { invoiceDate: r.invoice.invoiceDate },
      })),
    ),
    shared(accountId, storeId, "adjustments", (r) => r.storeId, (ids: string[]) =>
      prisma.inventoryAdjustment.findMany({
        where: { storeId: storeIn(ids), store: { accountId } },
        select: { storeId: true, canonicalIngredientId: true, reason: true, qty: true, occurredAt: true },
      }),
    ).then((rows) =>
      rows.map((r) => ({ canonicalIngredientId: r.canonicalIngredientId, reason: r.reason, qty: r.qty, occurredAt: r.occurredAt })),
    ),
  ])
  return { mappings, countLines, deliveryLines, adjustments }
})

/*
 * Every store's rows in ONE read per table.
 *
 * Inventory's home drafts an order for each store, and Decisions' run-out
 * builds a context for each store, all in one render: each store read the
 * same four tables for its own id, so three stores made twelve reads of rows
 * a single `storeId IN (...)` read returns. `batchedStoreRows` reads the
 * stores asked for in the same few milliseconds together and gives each
 * caller only its own store's rows, in the order the read returned them
 * (the count lines are still newest first). A store read alone, and any
 * call outside a render, is the same one-store query as before.
 */
function shared<Row>(
  accountId: string,
  storeId: string,
  table: string,
  storeOf: (row: Row) => string,
  load: (ids: string[]) => Promise<Row[]>,
): Promise<Row[]> {
  return batchedStoreRows({ group: `inventory-store-rows|${table}|${accountId}`, storeIds: [storeId], storeOf, load })
}

/** One store's id as it always was; several as an `IN`. */
function storeIn(ids: string[]): string | { in: string[] } {
  return ids.length === 1 ? ids[0]! : { in: ids }
}

/**
 * The stores' menu item → recipe links, one read per render for every store
 * any caller asks about: `loadStoreRows` (on hand) and
 * `computeForecastShapedDepletion` (the forecast) read the same rows of the
 * same table, and the food-cost forecast reads them for its stores. Filters by
 * the account as well as the stores.
 */
export function loadItemMappings(
  accountId: string,
  storeIds: string[],
): Promise<Array<{ storeId: string; otterItemName: string; recipeId: string }>> {
  return batchedStoreRows({
    group: `inventory-store-rows|item-mappings|${accountId}`,
    storeIds,
    storeOf: (r) => r.storeId,
    load: (ids: string[]) =>
      prisma.otterItemMapping.findMany({
        where: { storeId: storeIn(ids), store: { accountId } },
        select: { storeId: true, otterItemName: true, recipeId: true },
      }),
  })
}

type SalesAsk = { accountId: string; storeId: string; cutoff: Date; asOf: Date }
type SoldRow = { date: Date; itemName: string; fpQuantitySold: number; tpQuantitySold: number }
type SoldBefore = { itemName: string; fpQuantitySold: number | null; tpQuantitySold: number | null }
type SalesSplit = { recent: SoldRow[]; before: SoldBefore[] }

/**
 * A context's sales: day by day after its cutoff up to its `asOf`, and every
 * older sale summed per item. One store alone (and any call outside a
 * render) reads the two queries it always did.
 */
function readSalesAlone(ask: SalesAsk): Promise<SalesSplit> {
  return Promise.all([
    prisma.otterMenuItem.findMany({
      where: { storeId: ask.storeId, store: { accountId: ask.accountId }, date: { gt: ask.cutoff, lte: ask.asOf } },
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
      where: { storeId: ask.storeId, store: { accountId: ask.accountId }, date: { lte: ask.cutoff } },
      _sum: { fpQuantitySold: true, tpQuantitySold: true },
    }),
  ]).then(([recent, before]) => ({
    recent,
    before: before.map((b) => ({
      itemName: b.itemName,
      fpQuantitySold: b._sum.fpQuantitySold,
      tpQuantitySold: b._sum.tpQuantitySold,
    })),
  }))
}

interface SalesWaiter {
  ask: SalesAsk
  resolve: (split: SalesSplit) => void
  reject: (err: unknown) => void
}

const salesQueueThisRequest = cache((): { open: SalesWaiter[] | null } => ({ open: null }))

/**
 * Every context built in the same few milliseconds of one render reads its
 * sales in ONE pair of queries: Inventory's home builds a context per store
 * for its drafts, Decisions' run-out one per store, and each read the same
 * table for its own store and dates (six queries for three stores).
 *
 * The day-by-day rows are one `findMany` over each context's own
 * `(store, after cutoff, up to asOf)` stretch, `OR`ed, and each context keeps
 * the rows inside its stretch, in the order the read returned them (by date,
 * as before). The older sums are one `groupBy` per store and item over each
 * store's `date <= cutoff`: the same rows summed by the database, split back
 * per store. Two contexts of ONE store with different cutoffs cannot share a
 * sum, so they go to separate `groupBy`s (run together).
 *
 * The `@db.Date` column against a timestamp bound: a date `d` (UTC midnight)
 * is after a cutoff `c`, and at or before `asOf`, by the same test in JS as in
 * SQL, so cutting the shared rows by the bounds keeps exactly the rows each
 * context's own query kept.
 */
function readSales(ask: SalesAsk): Promise<SalesSplit> {
  const queue = salesQueueThisRequest()
  // Outside a render `cache` keeps nothing, and every call is its own read.
  if (queue !== salesQueueThisRequest()) return readSalesAlone(ask)
  let open = queue.open
  if (open === null) {
    const waiters: SalesWaiter[] = []
    open = waiters
    queue.open = waiters
    setTimeout(() => {
      if (queue.open === waiters) queue.open = null
      flushSales(waiters)
    }, WINDOW_MS)
  }
  const waiters = open
  return new Promise<SalesSplit>((resolve, reject) => waiters.push({ ask, resolve, reject }))
}

function flushSales(waiters: SalesWaiter[]): void {
  const settle = (p: Promise<SalesSplit[]>) =>
    p.then(
      (splits) => waiters.forEach((w, i) => w.resolve(splits[i]!)),
      (err) => waiters.forEach((w) => w.reject(err)),
    )
  if (waiters.length === 1) {
    settle(Promise.resolve().then(() => readSalesAlone(waiters[0]!.ask)).then((s) => [s]))
    return
  }
  settle(Promise.resolve().then(() => readSalesTogether(waiters.map((w) => w.ask))))
}

async function readSalesTogether(asks: SalesAsk[]): Promise<SalesSplit[]> {
  // Rounds of asks with one cutoff per store, so a store's older sales are one sum.
  const rounds: Array<Map<string, { cutoff: Date; accountId: string }>> = []
  const roundOf: number[] = []
  for (const a of asks) {
    let at = rounds.findIndex((r) => !r.has(a.storeId) || r.get(a.storeId)!.cutoff.getTime() === a.cutoff.getTime())
    if (at < 0) {
      at = rounds.length
      rounds.push(new Map())
    }
    rounds[at]!.set(a.storeId, { cutoff: a.cutoff, accountId: a.accountId })
    roundOf.push(at)
  }
  const [recent, sums] = await Promise.all([
    prisma.otterMenuItem.findMany({
      where: { OR: asks.map((a) => ({ storeId: a.storeId, store: { accountId: a.accountId }, date: { gt: a.cutoff, lte: a.asOf } })) },
      select: {
        storeId: true,
        date: true,
        itemName: true,
        fpQuantitySold: true,
        tpQuantitySold: true,
      },
      orderBy: { date: "asc" },
    }),
    Promise.all(
      rounds.map((r) =>
        prisma.otterMenuItem.groupBy({
          by: ["storeId", "itemName"],
          where: { OR: [...r].map(([storeId, { cutoff, accountId }]) => ({ storeId, store: { accountId }, date: { lte: cutoff } })) },
          _sum: { fpQuantitySold: true, tpQuantitySold: true },
        }),
      ),
    ),
  ])
  return asks.map((a, i) => ({
    recent: recent
      .filter((r) => r.storeId === a.storeId && r.date > a.cutoff && r.date <= a.asOf)
      .map((r) => ({ date: r.date, itemName: r.itemName, fpQuantitySold: r.fpQuantitySold, tpQuantitySold: r.tpQuantitySold })),
    before: sums[roundOf[i]!]!
      .filter((b) => b.storeId === a.storeId)
      .map((b) => ({ itemName: b.itemName, fpQuantitySold: b._sum.fpQuantitySold, tpQuantitySold: b._sum.tpQuantitySold })),
  }))
}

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
  const rowsRead = loadStoreRows(input.accountId, input.storeId)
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
    const { recent, before } = await readSales({ accountId: input.accountId, storeId: input.storeId, cutoff, asOf })
    return { cutoff, recent, before }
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
