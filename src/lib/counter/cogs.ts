import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { PACKAGING_CATEGORY, PACKAGING_IN_FOOD_COST } from "@/lib/counter/food-cost-scope"
import { getScopedStores } from "@/lib/account-stores"
import { cached, monthTags, stableKey } from "@/lib/cache/cached"
import { rangeTtl } from "@/lib/cache/range"
import { rangeScopedTags } from "@/lib/cache/closed-range"
import { toQueryBounds, type DateRange } from "@/lib/counter/date-range"
import { getItemEconomics } from "@/lib/counter/item-economics"

/**
 * The cost of goods for a window: its category split, and the items losing
 * the most against plan.
 *
 * ## C-R1 — the central ruling, and the one this whole module exists for
 *
 * `DailyCogsItem` carries a `salesRevenue` column sitting right beside
 * `lineCost`. Dividing one by the other is the obvious move and it is WRONG
 * for the page's headline figure. Measured on the live database, window
 * 2026-08-20 … 26, Hollywood:
 *
 *   cost $14,008 / `DailyCogsItem.salesRevenue` summed ($66,985)  = 20.91%
 *   cost $14,008 / the statement's Total Sales ($49,389)          = 28.36%
 *
 * The Analytics store page already ships 27.8% for that same week, off the
 * statement's own COGS rollup line. A COGS page built on the obvious column
 * would print 20.9% while a page three clicks away prints 27.8% — seven and
 * a half points apart, both labelled "food cost". This project has fixed the
 * identical defect four times in two days (the labour percent, the SPLH
 * denominator, a twelve-week trend, a strip caption) — it is the defect
 * family this codebase is most prone to, and food cost IS this page.
 *
 * **So: `sales` is a PARAMETER.** `cogsWindow` and `loadCogs` take it in,
 * off the statement the adapter already loaded (`TOTAL_SALES_CODE` on the
 * P&L, the same figure `statement.ts` reads and `labor-week.ts`'s
 * `salesByDay`/`weeklyTotalSales` already follow this exact contract for).
 * `DailyCogsItem.salesRevenue` is NEVER a denominator for the window's
 * `foodPct` — not summed, not read — anywhere in this module. A loader that
 * derived its own sales from the cost table would be a second answer to a
 * question the page already answered, and it would be the WRONG answer by
 * 7.5 points, not a rounding difference.
 *
 * **This does not apply to a single item's own `foodPct`.** `CogsItem`
 * ranks individual menu items against each other, and there is no
 * statement-level "Total Sales" for one item to divide by — the statement
 * has exactly one Total Sales line, for the whole store. An item's own
 * `salesRevenue` (its menu revenue) is the only revenue figure that exists
 * at item grain, so `cogsItem` uses it on purpose. The ruling above is about
 * the WINDOW'S headline percentage — the number printed once, in one place,
 * that must agree with the same window's figure on the Analytics page — not
 * about a per-item ranking metric that has no statement counterpart to
 * agree or disagree with.
 *
 * ## The restaurant is UNDER plan — this inverts the prototype's whole frame
 *
 * `Store.targetCogsPct` is 30 for Hollywood; the measured statement-basis
 * food cost is 28.36%. `againstPlan` is **-1.64** — negative, meaning inside
 * plan, which is the good direction here. The prototype this page is modeled
 * on assumes an overshoot ("the red is the overshoot, not the measure") and
 * a table of "items costing the most against plan" — built for a restaurant
 * running OVER. Ours runs under. Signs are never made absolute anywhere in
 * this module: a negative `againstPlan` must stay negative all the way to
 * the caller, or "under plan" silently becomes indistinguishable from "over
 * plan by the same amount".
 *
 * ## Nulls
 *
 * - `CogsWindow.foodPct` is `null` with no sales — never `0` (a percent of
 *   zero or negative sales is not a food-cost percentage, it is a division
 *   nobody asked for; `> 0`, not `!== 0`, guards the same way
 *   `labor-week.ts`'s `pctOfSales` does).
 * - `CogsItem.foodPct` is `null` with no revenue AND with no cost. "Zero" is
 *   not a fallback value here — a real menu item never truly costs nothing
 *   to make, so a `0` in this column would be read as "this item is free",
 *   which is not a claim this module is in a position to make from a
 *   missing or zeroed-out cost row. Only a genuinely positive cost over a
 *   genuinely positive revenue produces a percentage.
 * - `CogsItem.againstPlan` is `null` whenever `foodPct` or `plan` is
 *   unknown — never computed against a stand-in plan.
 * - `CogsItem.lost` is `null` for any item at or under plan. `rankByLoss`
 *   drops those items entirely rather than ranking them at `0`, which would
 *   put "exactly on plan" ahead of "no data" in a sorted list for no reason
 *   tied to either one.
 *
 * ## Scoping
 *
 * Stores are resolved through `accountId` FIRST — `prisma.store.findMany({
 * where: { accountId, isActive: true, ...(storeId ? { id: storeId } : {}) }
 * })` — exactly as `channel-mix.ts` and `labor-week.ts` do: without it,
 * `storeId: null` means every store in the database, not every store on
 * this account. This module deliberately does NOT import `@/lib/auth` —
 * that pulls `@/lib/prisma` in at MODULE LOAD, which throws without
 * `DATABASE_URL` and takes every importer down with it, tests included. The
 * page already has an `accountId` from its own session lookup.
 *
 * `plan` is `Store.targetCogsPct` when every selected store agrees on one
 * value, `null` otherwise — the same `agreedTarget` rule `targets.ts` uses
 * for the strip meter, for the identical reason: a plan drawn from two
 * stores' average is a number no operator ever set.
 *
 * ## The food cost TOTAL is the statement's, and the parts follow its rule
 *
 * `cost` is not summed here. It is the statement's own food cost (`cogsValue`
 * of the daily statement the adapter loads for the sales), handed in beside
 * `sales`, so the P&L, Menu profit, this page and the assistant print one
 * figure: food cost per store-day summed in the database as exact decimals
 * (`loadDailyFoodCost` in pnl-actions). This module used to add every row's
 * `lineCost` in JS in `findMany` order, UNMAPPED rows included and with no
 * account join, so its total could differ from the statement's in the last
 * bits and by any cost an UNMAPPED row carried (none, measured 2026-12-11:
 * no UNMAPPED row in the table has ever carried a cost).
 *
 * The parts this page has and the statement does not come from grouped
 * reads. The item list is `getItemEconomics`, the one per-item owner. The
 * category split and the line counts are one grouped query under the
 * statement's row rule: the account's stores (`storeId` AND a join on
 * "Store" by `accountId`), the range's days, Packaging out while
 * `PACKAGING_IN_FOOD_COST` is false, and, for every dollar of food cost, not
 * UNMAPPED. Each category's sum is `::numeric` (exact, whatever order
 * Postgres meets the rows in) and the categories come back in a fixed order,
 * so every fold after it adds the same numbers in the same order. UNMAPPED
 * rows still count as lines (`unmappedLines`) and still list their item with
 * no cost, as they did; they add no dollars to a category, the same way they
 * add none to the total. The day-by-day line is the statement's own COGS row,
 * read by the adapter, not a second sum.
 */

export interface CogsCategory {
  category: string
  cost: number
  /** Share of the window's category cost, 0..100. Categories sum to 100. */
  share: number
}

export interface CogsItem {
  itemName: string
  /** Booked cost on the item's COSTED rows (`item-economics.ts`). */
  cost: number
  /** What those costed rows COLLECTED, after discounts. */
  revenue: number
  /** Every unit sold. */
  units: number
  /** This item's cost over what IT collected, 0..100. `null` with no revenue
   *  OR no cost — see the module note on why a zero cost is never printed
   *  as a real percentage. */
  foodPct: number | null
  /** Points above the plan, or `null` where either side is unknown. */
  againstPlan: number | null
  /** What the overshoot costs, in dollars. `null` when inside plan. */
  lost: number | null
}

/**
 * One calendar day's food cost, keyed `YYYY-MM-DD`.
 *
 * Read by the adapter off the daily statement's own COGS row (`costByDayOf`
 * in `adapters/cogs.ts`), keyed by the range's own calendar exactly as
 * `salesByDayOf` keys that statement's sales, so each day of the plan chart
 * is the statement's cost over the statement's sales. A day with no cost
 * rows reads $0 there, as it does on the P&L; the chart has always drawn a
 * missing day as 0.
 */
export interface CogsDay {
  /** `YYYY-MM-DD`. */
  day: string
  cost: number
}

/**
 * The invoices that have not reached the cost above — `Invoice.status`
 * `REVIEW`.
 *
 * DELIBERATELY NOT BOUNDED BY THE PAGE'S RANGE. An invoice sitting in review
 * is a backlog, not a reading of a window: it is money the ingredient prices
 * behind `lineCost` have not seen yet, whenever it arrived. Scoping it to a
 * seven-day range would print "0 waiting" on a page whose costs are stale by
 * a month of unposted paper. Measured 2026-08-27: 13 invoices worth $19,627
 * across the whole table, against the prototype's invented "3 · $2,140".
 *
 * `oldest` is the earliest `invoiceDate` among them, so the caller can say
 * how long the backlog has been standing rather than only how big it is.
 */
export interface UnpostedInvoices {
  count: number
  /** Sum of `totalAmount`. Returns and credit memos are stored negative and net out here. */
  total: number
  oldest: Date | null
}

export interface CogsWindow {
  cost: number
  /** THE STATEMENT'S Total Sales. Never `DailyCogsItem.salesRevenue` (C-R1). */
  sales: number
  /** `cost / sales * 100`. `null` with no sales — never `0`. */
  foodPct: number | null
  plan: number | null
  /** `foodPct - plan`; negative is inside plan, which is where this store sits. */
  againstPlan: number | null
  categories: CogsCategory[]
  /** Lines whose cost is an understatement — `partialCost`. */
  partialLines: number
  unmappedLines: number
}

function sum(values: number[]): number {
  return values.reduce((a, b) => a + b, 0)
}

/** `cost / sales * 100`, `null` with no positive sales — never `0`. */
function pctOfSales(cost: number, sales: number): number | null {
  return sales > 0 ? (cost / sales) * 100 : null
}

/**
 * An item's own food-cost ratio, 0..100. `null` unless BOTH sides are
 * genuinely positive — see the module note: a zeroed-out or missing cost is
 * never printed as "0% food cost", because that reads as "this item costs
 * nothing to make", which a missing cost row is not evidence of.
 */
function itemFoodPct(cost: number, revenue: number): number | null {
  return cost > 0 && revenue > 0 ? (cost / revenue) * 100 : null
}

/** `foodPct - plan`, `null` when either side is unknown. Never absolute-valued. */
function pointsAbovePlan(foodPct: number | null, plan: number | null): number | null {
  return foodPct === null || plan === null ? null : foodPct - plan
}

/**
 * The dollar cost of an overshoot: `againstPlan` points of `revenue`.
 * `null` at or under plan (`againstPlan <= 0`) — an item inside plan has not
 * "lost" a negative amount, it has lost nothing, which is a `null`, not a
 * negative dollar figure nobody would read as a loss.
 */
function overageDollars(againstPlan: number | null, revenue: number): number | null {
  return againstPlan === null || againstPlan <= 0 ? null : (againstPlan / 100) * revenue
}

/**
 * The window: total cost against the statement's sales, the category split,
 * and the plan comparison. Pure — every dollar figure is handed in by the
 * caller (`loadCogs`), which is what keeps this testable without mocking
 * Prisma (this task's rule).
 */
export function cogsWindow(input: {
  cost: number
  /** THE STATEMENT'S Total Sales (C-R1) — see the module note. */
  sales: number
  plan: number | null
  categories: Array<{ category: string; cost: number }>
  partialLines: number
  unmappedLines: number
}): CogsWindow {
  const foodPct = pctOfSales(input.cost, input.sales)
  const againstPlan = pointsAbovePlan(foodPct, input.plan)

  const totalCategoryCost = sum(input.categories.map((c) => c.cost))
  const categories: CogsCategory[] = [...input.categories]
    .sort((a, b) => b.cost - a.cost)
    .map((c) => ({
      category: c.category,
      cost: c.cost,
      share: totalCategoryCost > 0 ? (c.cost / totalCategoryCost) * 100 : 0,
    }))

  return {
    cost: input.cost,
    sales: input.sales,
    foodPct,
    plan: input.plan,
    againstPlan,
    categories,
    partialLines: input.partialLines,
    unmappedLines: input.unmappedLines,
  }
}

/**
 * One item, off its own aggregated cost/revenue/units. Not in the brief's
 * export list, but pulled out and exported for the same reason
 * `labor-week.ts` exports `laborRole`: assertion 5 ("an item with revenue
 * and no cost yields `foodPct: null`, never `0`") is otherwise untestable
 * under this task's rule that `loadCogs` is not unit-tested and Prisma is
 * not mocked.
 */
export function cogsItem(input: {
  itemName: string
  cost: number
  revenue: number
  units: number
  plan: number | null
}): CogsItem {
  const foodPct = itemFoodPct(input.cost, input.revenue)
  const againstPlan = pointsAbovePlan(foodPct, input.plan)
  const lost = overageDollars(againstPlan, input.revenue)

  return {
    itemName: input.itemName,
    cost: input.cost,
    revenue: input.revenue,
    units: input.units,
    foodPct,
    againstPlan,
    lost,
  }
}

/**
 * The items losing the most against a plan, largest `lost` first.
 *
 * Recomputes `againstPlan`/`lost` from each item's own `foodPct` against
 * THIS `plan` argument, rather than trusting whatever `againstPlan`/`lost`
 * the item already carries. That is deliberate, not redundant: `cogsItem`'s
 * own `plan` can be `null` (no agreed plan across the selected stores) even
 * though a caller here has a concrete number to rank against, and a second
 * `loadCogs` caller could reasonably want the SAME items array ranked
 * against a different plan than the one baked into it. Recomputing here
 * keeps `rankByLoss` self-sufficient rather than silently returning `[]`
 * whenever the items array happened to be built with `plan: null`.
 *
 * Items at or under plan are dropped — `lost: null` — never ranked as `0`;
 * see the module note on why `0` is never a stand-in for "no loss".
 */
export function rankByLoss(items: CogsItem[], plan: number): CogsItem[] {
  return items
    .map((item) => {
      const againstPlan = pointsAbovePlan(item.foodPct, plan)
      const lost = overageDollars(againstPlan, item.revenue)
      return { ...item, againstPlan, lost }
    })
    .filter((item): item is CogsItem & { lost: number } => item.lost !== null)
    .sort((a, b) => b.lost - a.lost)
}

/**
 * The account-wide food-cost plan, when the selected stores agree on one —
 * the identical rule `targets.ts`'s (unexported) `agreedTarget` uses, and
 * for the identical reason: a plan drawn from two stores' average (28% and
 * 31% averaging to 29.5%) is a number no operator ever set. Not imported
 * from `targets.ts` because that helper is module-private; three lines
 * duplicated here is cheaper than exporting it across a module boundary for
 * a single caller.
 */
function agreedPlan(values: Array<number | null>): number | null {
  const set = new Set(values.filter((v): v is number => v != null))
  return set.size === 1 ? [...set][0] : null
}

/**
 * The range's cost of goods, queried.
 *
 * Two grouped reads, run together: the category split and line counts
 * under the statement's row rule, and the item list from `getItemEconomics`
 * (see the module note). The total is the statement's, handed in.
 */
export async function loadCogs(input: {
  range: DateRange
  storeId: string | null
  accountId: string
  /** THE STATEMENT'S Total Sales, off the statement the adapter already
   *  loaded (C-R1). Never derived here from `DailyCogsItem`. May be a
   *  promise: the fold does not read it, so the page can start this load
   *  before its statement arrives and read the cost rows alongside it. */
  sales: number | Promise<number>
  /** THE STATEMENT'S food cost (`cogsValue`) for the same range and stores,
   *  off the same statement as `sales`. Never re-summed here: see the module
   *  note. A promise for the same reason `sales` may be one. */
  cost: number | Promise<number>
}): Promise<{ window: CogsWindow; items: CogsItem[] }> {
  const { range, storeId, accountId } = input
  const { startDate, endDate } = toQueryBounds(range)

  const stores = await getScopedStores(accountId, storeId ?? null)
  // A storeId that is not on this account resolves to no stores, not to the
  // whole account (same rule as `loadChannelMix`/`loadLaborWeek`).
  if (stores.length === 0) {
    const [sales, cost] = await Promise.all([input.sales, input.cost])
    return {
      window: cogsWindow({
        cost,
        sales,
        plan: null,
        categories: [],
        partialLines: 0,
        unmappedLines: 0,
      }),
      items: [],
    }
  }
  const storeIds = stores.map((s) => s.id)
  const plan = agreedPlan(stores.map((s) => s.targetCogsPct))

  // The FOLD is what is cached, never the rows: a `DailyCogsItem.date` is a
  // `Date` and the fold reads it with `toISOString()`, which a string back
  // from Redis does not have. Every field of the fold is a string, a number or
  // null, so it round-trips exactly.
  //
  // `sales` is deliberately OUTSIDE the key. It is a float from the statement
  // and only `cogsWindow` reads it, so folding it in would mint a fresh key
  // every time the statement moved by a cent and cache nothing while today is
  // open. `plan` IS in the key: `targetCogsPct` is an owner-edited setting
  // that shapes every item's `againstPlan`, and a setting edit should show on
  // the next load, not after a TTL.
  const fold = await cached(
    // `v2`: the item list became after-discount (`item-economics.ts`), and a
    // fold cached under the old shape must not be served as the new one.
    // `v3`: the fold is grouped `::numeric` sums under the statement's row
    // rule and no longer carries the total or the days (the statement does),
    // so a v2 entry is neither the same shape nor the same figures.
    `counter:cogs:v3:${stableKey({
      account: accountId,
      ids: [...storeIds].sort(),
      from: startDate,
      to: endDate,
      plan,
    })}`,
    rangeTtl(endDate),
    // `cogs` is what `recomputeDailyCogsForRange` busts; the month tags let a
    // recompute of last month leave this month's window alone.
    rangeScopedTags(startDate, endDate, ["cogs", ...monthTags(startDate, endDate)]),
    () => foldCogsRows({ accountId, storeIds, startDate, endDate, plan }),
  )

  const [sales, cost] = await Promise.all([input.sales, input.cost])
  const window = cogsWindow({
    cost,
    sales,
    plan,
    categories: fold.categories,
    partialLines: fold.partialLines,
    unmappedLines: fold.unmappedLines,
  })

  return { window, items: fold.items }
}

/**
 * One menu category's food cost and line counts, as the grouped read returns
 * it: the cost is a numeric sum sent as text and read with `Number()`, one
 * rounding per category and nothing that depends on row order.
 */
export interface CogsCategoryRow {
  category: string
  /** `lineCost` on the category's food-cost rows: not UNMAPPED. */
  cost: string
  /** Lines (store-day-item rows) of every status. */
  lines: number
  /** Of those, UNMAPPED. */
  unmapped: number
  /** Of those, marked `partialCost`. */
  partial: number
}

/**
 * The category split and the line counts, under the statement's row rule
 * (see the module note): one row per menu category, in a fixed order
 * (category text compared bytewise). Exported for the tests' stand-in.
 */
export function cogsCategoriesSql(input: {
  accountId: string
  storeIds: string[]
  first: string
  last: string
}): Prisma.Sql {
  const { accountId, storeIds, first, last } = input
  return Prisma.sql`
    SELECT d."category" AS "category",
           COALESCE(SUM(d."lineCost"::numeric) FILTER (WHERE d."status" <> 'UNMAPPED'), 0)::text AS "cost",
           COUNT(*)::int AS "lines",
           (COUNT(*) FILTER (WHERE d."status" = 'UNMAPPED'))::int AS "unmapped",
           (COUNT(*) FILTER (WHERE d."partialCost"))::int AS "partial"
    FROM "DailyCogsItem" d
    JOIN "Store" s ON s."id" = d."storeId"
    WHERE d."storeId" = ANY(${storeIds}::text[])
      AND s."accountId" = ${accountId}
      AND d."date" >= ${first}::date
      AND d."date" <= ${last}::date
      ${PACKAGING_IN_FOOD_COST ? Prisma.empty : Prisma.sql`AND d."category" <> ${PACKAGING_CATEGORY}`}
    GROUP BY d."category"
    ORDER BY d."category" COLLATE "C"`
}

/** The category rows, folded: pure, so the same rows give the same figures on every read. */
export function foldCogsCategories(rows: CogsCategoryRow[]): {
  categories: Array<{ category: string; cost: number }>
  partialLines: number
  unmappedLines: number
} {
  let partialLines = 0
  let unmappedLines = 0
  const categories = rows.map((r) => {
    partialLines += Number(r.partial)
    unmappedLines += Number(r.unmapped)
    return { category: r.category, cost: Number(r.cost) }
  })
  return { categories, partialLines, unmappedLines }
}

/** The grouped reads and the folds over them — everything the statement does not carry. */
async function foldCogsRows(input: {
  accountId: string
  storeIds: string[]
  startDate: Date
  endDate: Date
  plan: number | null
}): Promise<{
  /** Raw per-category food cost; `cogsWindow` derives each `share` from it. */
  categories: Array<{ category: string; cost: number }>
  partialLines: number
  unmappedLines: number
  items: CogsItem[]
}> {
  const { accountId, storeIds, startDate, endDate, plan } = input

  const [categoryRows, economics] = await Promise.all([
    // Whole days, as `@db.Date` reads them: the same days the statement's
    // food line reads for these bounds (`dbDay`, never local getters).
    prisma.$queryRaw<CogsCategoryRow[]>(
      cogsCategoriesSql({
        accountId,
        storeIds,
        first: startDate.toISOString().slice(0, 10),
        last: endDate.toISOString().slice(0, 10),
      }),
    ),
    // The item list is THE per-item owner (`item-economics.ts`), the same
    // call Menu items, the menu pages and the assistant read: an item's food
    // cost is its BOOKED cost over what it COLLECTED once the deals came off,
    // COSTED rows only, summed there as exact numeric in a stated order. On
    // the rung-up price a buy-one-get-one read half its real food cost and
    // never reached this ranking. Packaging is not an item and is not listed.
    getItemEconomics({ accountId, storeIds, startDate, endDate }),
  ])

  const items = [...economics.items.values()].map((e) =>
    cogsItem({
      itemName: e.itemName,
      cost: e.costed?.cost ?? 0,
      revenue: e.costed?.collected ?? 0,
      units: e.units,
      plan,
    }),
  )

  return { ...foldCogsCategories(categoryRows), items }
}

/**
 * The unposted-invoice backlog (C-R6). One aggregate, account-scoped first
 * for the same reason `loadCogs` resolves stores before it reads a cost row.
 *
 * A `storeId` narrows to that store's invoices. `Invoice.storeId` is
 * nullable, so an invoice the sync could not attribute to a store is counted
 * on the group page and not on any store page — which is the truthful
 * answer, and the caller's `meta` says so rather than quietly folding
 * unattributed paper into whichever store the reader happens to be on.
 */
export async function loadUnpostedInvoices(input: {
  storeId: string | null
  accountId: string
}): Promise<UnpostedInvoices> {
  const { storeId, accountId } = input

  const where = {
    accountId,
    status: "REVIEW" as const,
    ...(storeId ? { storeId } : {}),
  }

  // One aggregate: the count, the total and the oldest invoice date. The
  // oldest was its own `findFirst` (`invoiceDate: { not: null }`, ascending);
  // `MIN` skips nulls and is null when no row has a date, which is the same
  // answer from the same rows in one round trip.
  const agg = await prisma.invoice.aggregate({
    where,
    _count: { _all: true },
    _sum: { totalAmount: true },
    _min: { invoiceDate: true },
  })

  return {
    count: agg._count._all,
    total: agg._sum.totalAmount ?? 0,
    oldest: agg._min.invoiceDate ?? null,
  }
}
