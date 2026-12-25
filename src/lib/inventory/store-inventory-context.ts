import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { batchedStoreRows } from "@/lib/counter/store-batch"
import { WINDOW_MS } from "@/lib/counter/day-batch"
import { Prisma } from "@/generated/prisma/client"
import { anchorLineWhere, UNCONVERTED_UNIT } from "./anchor-line"
import { countDayStamp } from "./count-week"
import { countMark, lastCounts, rowsAfter, salesFloorOf, type LastCount } from "./last-count"
import {
  loadRecipeGraph,
  walkRecipeForIngredientSync,
  type RecipeGraph,
} from "./recipe-walk"
import {
  depletionWindow,
  MS_PER_DAY,
  deliveryMisread,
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
interface DailyDepletionRateResult {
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
  lastCountByIngredient: Map<string, LastCount>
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
  const parts = storeRowParts(accountId, storeId)
  const [mappings, countLines, deliveryLines, adjustments] = await Promise.all([
    parts.mappings,
    parts.countLines,
    parts.deliveryLines,
    parts.adjustments,
  ])
  return { mappings, countLines, deliveryLines, adjustments }
})

/**
 * `loadStoreRows`' four reads, each its own promise, once per render (the
 * same reads `loadStoreRows` awaits): a context starts its sales from the
 * count lines alone, so it does not wait for the store's invoice lines (every
 * line it was ever billed, the slowest of the four) before it can ask.
 */
const storeRowParts = cache((accountId: string, storeId: string) => {
  const mappings = loadItemMappings(accountId, [storeId]).then((rows) =>
    rows.map((r) => ({ otterItemName: r.otterItemName, recipeId: r.recipeId })),
  )
  // Newest first: `lastCountByIngredient` and the sales cutoff take the
  // first line per ingredient as its last count.
  const countLines = shared(accountId, storeId, "count-lines", (r) => r.stockCount.storeId, (ids: string[]) =>
    prisma.stockCountLine.findMany({
      where: {
        ...anchorLineWhere,
        stockCount: { storeId: storeIn(ids), status: "COMPLETED", store: { accountId } },
      },
      select: {
        stockCountId: true,
        canonicalIngredientId: true,
        qtyInRecipeUnit: true,
        updatedAt: true,
        stockCount: { select: { countedAt: true, completedAt: true, storeId: true } },
      },
      orderBy: { stockCount: { countedAt: "desc" } },
    }),
  ).then((rows) =>
    rows.map((r) => ({
      stockCountId: r.stockCountId,
      canonicalIngredientId: r.canonicalIngredientId,
      qtyInRecipeUnit: r.qtyInRecipeUnit,
      updatedAt: r.updatedAt,
      stockCount: { countedAt: r.stockCount.countedAt, completedAt: r.stockCount.completedAt },
    })),
  )
  const deliveryLines = shared(accountId, storeId, "invoice-lines", (r) => r.invoice.storeId ?? "", (ids: string[]) =>
    prisma.invoiceLineItem.findMany({
      where: {
        canonicalIngredientId: { not: null },
        // Set aside by the owner or the sync: not a delivery, as in `purchases.ts`.
        invoice: { storeId: storeIn(ids), store: { accountId }, status: { not: "REJECTED" } },
      },
      select: {
        canonicalIngredientId: true,
        quantity: true,
        unit: true,
        unitPrice: true,
        extendedPrice: true,
        invoice: { select: { invoiceDate: true, storeId: true, status: true } },
      },
    }),
  ).then((rows) =>
    rows.map((r) => ({
      canonicalIngredientId: r.canonicalIngredientId,
      quantity: r.quantity,
      unit: r.unit,
      misread: deliveryMisread(r, r.invoice.status),
      invoice: { invoiceDate: r.invoice.invoiceDate },
    })),
  )
  const adjustments = shared(accountId, storeId, "adjustments", (r) => r.storeId, (ids: string[]) =>
    prisma.inventoryAdjustment.findMany({
      where: { storeId: storeIn(ids), store: { accountId } },
      select: { storeId: true, canonicalIngredientId: true, reason: true, qty: true, occurredAt: true },
    }),
  ).then((rows) =>
    rows.map((r) => ({ canonicalIngredientId: r.canonicalIngredientId, reason: r.reason, qty: r.qty, occurredAt: r.occurredAt })),
  )
  // Each is awaited by whoever asks for it; a part nobody has awaited yet
  // must not report its failure as unhandled meanwhile.
  for (const p of [mappings, countLines, deliveryLines, adjustments]) p.catch(() => {})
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

/** A context's sales asked for before its cutoff is known: the cutoff is worked out in the read. */
type OpenSalesAsk = { accountId: string; storeId: string; asOf: Date; floor: Date }
/** The read's answer, with the cutoff it worked out. */
type CutSales = SalesSplit & { cutoff: Date }

interface SalesWaiter {
  ask: OpenSalesAsk
  resolve: (split: CutSales) => void
  reject: (err: unknown) => void
}

const salesQueueThisRequest = cache((): { open: SalesWaiter[] | null } => ({ open: null }))

/**
 * A context's sales, asked for the moment the context is: inside a render,
 * every context asked for in the same few milliseconds is read in ONE pair
 * of queries (Inventory's home builds a context per store for its drafts,
 * Decisions' run-out one per store), and none of them waits for its store's
 * count lines first. Null outside a render: the caller reads as it always
 * did, once it has its cutoff (`readSalesAlone`).
 *
 * The cutoff (`floor`, or the oldest last count when that is older) used to
 * be worked out from the count lines in JS and only then could the sales be
 * asked for: a second round trip after the first wave, on every Inventory
 * and Decisions view. The read works it out itself from the same lines
 * (`readSalesCut`), and the context checks it against its own (see there).
 */
function readSalesEarly(ask: OpenSalesAsk): Promise<CutSales> | null {
  const queue = salesQueueThisRequest()
  // Outside a render `cache` keeps nothing.
  if (queue !== salesQueueThisRequest()) return null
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
  return new Promise<CutSales>((resolve, reject) => waiters.push({ ask, resolve, reject }))
}

function flushSales(waiters: SalesWaiter[]): void {
  Promise.resolve()
    .then(() => readSalesCut(waiters.map((w) => w.ask)))
    .then(
      (splits) => waiters.forEach((w, i) => w.resolve(splits[i]!)),
      (err) => waiters.forEach((w) => w.reject(err)),
    )
}

// The column goes in as an identifier, as `adapters/bought-vs-sold.ts` does.
const accountColumn = Prisma.raw('"accountId"')

/**
 * Several contexts' sales in two reads, each context a row `k` of a
 * `VALUES` list (its account, store, `asOf` and floor). Its cutoff is worked
 * out in the read exactly as `loadStoreInventoryContext` works it out from
 * the count lines: the floor, or the day of the oldest of the store's
 * per-ingredient last counts (`salesFloorOf`) when that is older. Those are the lines `loadStoreRows` reads
 * (finished counts of the store, in the account, `anchorLineWhere`), cut to
 * `countedAt <= asOf` as the context cuts them; a line's last count is the
 * newest count it is on. Then, per context:
 *
 *  - day by day: the store's menu-item rows dated after the cutoff and at or
 *    before `asOf`, by date, as `readSalesAlone`'s `findMany`;
 *  - older: those dated at or before the cutoff, summed per item, as its
 *    `groupBy`. Every context gets its cutoff back, with or without sums.
 *
 * Every read is filtered by the account through `"Store"`. The `@db.Date`
 * column is compared with the timestamp bounds as Prisma's own query
 * compares them. Exported for the test.
 */
export async function readSalesCut(asks: OpenSalesAsk[]): Promise<CutSales[]> {
  const values = Prisma.join(
    asks.map(
      (a, k) =>
        Prisma.sql`(${k}::int, ${a.accountId}::text, ${a.storeId}::text, ${a.asOf}::timestamp, ${a.floor}::timestamp)`,
    ),
  )
  const cut = Prisma.sql`WITH a(k, acct, store_id, as_of, floor) AS (VALUES ${values}),
    cut AS (
      SELECT a.k, a.acct, a.store_id, a.as_of,
        LEAST(a.floor, (
          SELECT date_trunc('day', MIN(x.last_at) - interval '12 hours') FROM (
            SELECT MAX(c."countedAt") AS last_at
            FROM "StockCountLine" l
            JOIN "StockCount" c ON c."id" = l."stockCountId"
            JOIN "Store" st ON st."id" = c."storeId"
            WHERE c."storeId" = a.store_id
              AND st.${accountColumn} = a.acct
              AND c."status" = 'COMPLETED'
              AND c."countedAt" <= a.as_of
              AND (l."nativeUnit" IS NULL OR l."nativeUnit" <> ${UNCONVERTED_UNIT})
            GROUP BY l."canonicalIngredientId"
          ) x
        )) AS cutoff
      FROM a
    )`
  type RecentRow = SoldRow & { k: number }
  type BeforeRow = { k: number; cutoff: Date; itemName: string | null; fpQuantitySold: number | null; tpQuantitySold: number | null }
  const [recent, before] = await Promise.all([
    prisma.$queryRaw<RecentRow[]>`${cut}
      SELECT cut.k, m."date", m."itemName", m."fpQuantitySold", m."tpQuantitySold"
      FROM cut
      JOIN "OtterMenuItem" m ON m."storeId" = cut.store_id AND m."date" > cut.cutoff AND m."date" <= cut.as_of
      JOIN "Store" s ON s."id" = m."storeId" AND s.${accountColumn} = cut.acct
      ORDER BY m."date"`,
    prisma.$queryRaw<BeforeRow[]>`${cut}
      SELECT cut.k, cut.cutoff, g."itemName", g."fpQuantitySold", g."tpQuantitySold"
      FROM cut
      LEFT JOIN LATERAL (
        SELECT m."itemName", SUM(m."fpQuantitySold") AS "fpQuantitySold", SUM(m."tpQuantitySold") AS "tpQuantitySold"
        FROM "OtterMenuItem" m
        JOIN "Store" s ON s."id" = m."storeId" AND s.${accountColumn} = cut.acct
        WHERE m."storeId" = cut.store_id AND m."date" <= cut.cutoff
        GROUP BY m."itemName"
      ) g ON true`,
  ])
  return asks.map((_, k) => {
    const mine = before.filter((r) => Number(r.k) === k)
    return {
      cutoff: mine[0]!.cutoff,
      recent: recent
        .filter((r) => Number(r.k) === k)
        .map((r) => ({ date: r.date, itemName: r.itemName, fpQuantitySold: r.fpQuantitySold, tpQuantitySold: r.tpQuantitySold })),
      before: mine
        .filter((r) => r.itemName !== null)
        .map((r) => ({ itemName: r.itemName!, fpQuantitySold: r.fpQuantitySold, tpQuantitySold: r.tpQuantitySold })),
    }
  })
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
  // Each part as it arrives: the sales below wait for the count lines only.
  const rowsRead = storeRowParts(input.accountId, input.storeId)
  const countLinesRead = rowsRead.countLines.then((lines) => lines.filter((l) => l.stockCount.countedAt <= asOf))

  // Sales were read day by day back to the store's first order (about 10k
  // rows a store, 272 ms on the live database) although every reader starts
  // at a count or at the lookback. Read day by day only from the earliest of
  // those, and sum everything older per item in the database: a reader that
  // reaches back further (an ingredient never counted) adds the sums, so
  // every figure is the one the full read gave.
  const lookbackStart = new Date(asOf.getTime() - lookbackDays * MS_PER_DAY)
  const floor = input.earliestStart && input.earliestStart < lookbackStart ? input.earliestStart : lookbackStart
  // In a render the sales are asked for now, with the count lines rather
  // than after them; the read works the cutoff out for itself.
  const early = readSalesEarly({ accountId: input.accountId, storeId: input.storeId, asOf, floor })
  early?.catch(() => {})
  const salesRead = countLinesRead.then(async (lines) => {
    // The oldest LAST count: lines arrive newest first, so the first line per
    // ingredient is its last count (as `lastCountByIngredient` takes it).
    let cutoff = floor
    const seen = new Set<string>()
    for (const line of lines) {
      if (!line.canonicalIngredientId || seen.has(line.canonicalIngredientId)) continue
      seen.add(line.canonicalIngredientId)
      const from = salesFloorOf(line.stockCount.countedAt)
      if (from < cutoff) cutoff = from
    }
    if (early) {
      const got = await early
      // The read's cutoff is this one unless a count was finished between
      // the two reads; then the sales are read again from this one, so the
      // sales always start where these count lines say.
      if (got.cutoff.getTime() === cutoff.getTime()) return { cutoff, recent: got.recent, before: got.before }
    }
    const { recent, before } = await readSalesAlone({ accountId: input.accountId, storeId: input.storeId, cutoff, asOf })
    return { cutoff, recent, before }
  })

  const [recipeGraph, mappings, salesSplit, countLines, deliveryLines, adjustments] =
    await Promise.all([
      loadRecipeGraph(input.accountId),
      rowsRead.mappings,
      salesRead,
      countLinesRead,
      rowsRead.deliveryLines.then((lines) =>
        lines.filter((l) => l.invoice.invoiceDate !== null && l.invoice.invoiceDate <= asOf),
      ),
      rowsRead.adjustments.then((adjs) => adjs.filter((a) => a.occurredAt <= asOf)),
    ])

  const lastCountByIngredient = lastCounts(countLines)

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
      misread: line.misread,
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
 * Sales dated after `since`, up to the day `asOf` is in. A `since` before the cutoff (only an ingredient
 * with no count: its start is the epoch) also takes the per-item sums of
 * everything up to the cutoff, which is every sale it would have read.
 */
function salesAfter(ctx: StoreInventoryContext, since: Date): SoldItem[] {
  const upTo = countDayStamp(ctx.asOf)
  const recent = ctx.sales.filter((s) => s.date > since && s.date <= upTo)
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
  const since = rowsAfter(lastCount)
  const upTo = countDayStamp(ctx.asOf)

  const { deliveriesQty, partial } = sumDeliveries(
    (ctx.deliveriesByIngredient.get(ingredient.id) ?? []).filter(
      (l) => l.invoiceDate > since && l.invoiceDate <= upTo,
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
    salesAfter(ctx, since),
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
    .filter((a) => !lastCount || a.occurredAt > countMark(lastCount))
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
  const lastCount = ctx.lastCountByIngredient.get(ingredient.id)
  const lastCountAt = lastCount ? countMark(lastCount) : null
  const { windowStart, windowDays } = depletionWindow(
    ctx.asOf,
    lastCountAt,
    ctx.lookbackDays,
  )

  const depletionQty = sumDepletion(
    // A window that starts at the count takes the days after the count's own.
    salesAfter(ctx, lastCount && windowStart === lastCountAt ? rowsAfter(lastCount) : windowStart),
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
