import { Prisma, type PrismaClient } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { PACKAGING_CATEGORY } from "@/lib/counter/food-cost-scope"
import { utcDay } from "@/lib/counter/day-batch"
import { batchedWindows } from "@/lib/counter/window-batch"
import { blendedMargin } from "@/lib/counter/blended-margin"
import {
  DEAL_THRESHOLD,
  discountShare,
  getItemDiscounts,
  type ItemDiscountEntry,
} from "@/lib/counter/item-discounts"

/**
 * THE ONE FUNCTION THAT OWNS PER-ITEM PRICE, DISCOUNT, PLATE COST AND MARGIN.
 *
 * Every menu screen and every chat tool that prints what an item sold for,
 * what it cost to plate, its food cost or its margin reads it from here. Before
 * this module those figures were computed six different ways: three pages took
 * the deals off and five did not, two costed a plate at today's account-wide
 * price while the rest read what COGS booked, and "Blended margin" was printed
 * on three pages with three different numbers.
 *
 * ## The rules, in one place
 *
 * - **Units and revenue** are `DailyCogsItem.qtySold` / `salesRevenue` — the
 *   POS rollup (`OtterMenuItem`, both channels) exactly as the COGS
 *   materializer copied it, one row per store, day, item and category.
 *   `revenue` is BEFORE discounts: that is what the POS rings up.
 * - **Discounts** come from `item-discounts.ts` (`getItemDiscounts`), applied
 *   as the item's SHARE of what it rang up on the order feed AT THAT STORE —
 *   per (store, item), applied to each store's own rows, so one store's deal
 *   never discounts another store's sales. `collected` is
 *   `revenue × (1 − share)` — what the restaurant was actually paid. A BOGO
 *   rings up 2 × $13.49 and collects $13.49; its food cost is over the $13.49.
 * - **Plate cost** is engine A: `DailyCogsItem.lineCost / qtySold` over
 *   COSTED rows only — the store-and-day invoice prices plus modifiers, i.e.
 *   exactly what COGS booked. UNMAPPED and MISSING_COST rows carry real
 *   revenue at no (or a modifier-only) cost and are left out of every cost
 *   figure; an item with no COSTED row has `costed: null`, and its plate cost,
 *   food cost and margin are `null` — never `$0.00`, `0%` or `100%`.
 * - **Food cost %** is `cost / collected` over the costed rows, 0..100.
 *   **Margin %** is `100 − food cost %`; **margin $** is `collected − cost`.
 * - **Packaging** (`category: "Packaging"`, the `Packaging - *` rows that hold
 *   cost against $0 of revenue) is not a menu item. It is kept out of `items`
 *   and reported once, as `packagingCost`, for a caller that needs it.
 * - **Deal running** is `item-discounts.ts`'s `DEAL_THRESHOLD`: more than 10%
 *   of what it rang up came back off, measured on the folded rows.
 * - **Recipes** roll up from the rows' own `recipeId` (`rollUpByRecipe`), so
 *   a POS name booked against two recipes credits each with its own rows.
 *
 * What is NOT here: the marketplace's commission (`pnl.ts`, `channel-mix.ts`,
 * the menu item page's "Kept"). Margin here is before that cut, and the pages
 * that print it say so.
 *
 * ## Tenancy
 *
 * `accountId` is the boundary. `DailyCogsItem` is store-owned, so the query
 * filters `store: { accountId }` as well as the caller's store ids, and
 * `getItemDiscounts` re-checks the stores against the account the same way. A
 * store id that is not this account's contributes nothing.
 */

/** One grouped `DailyCogsItem` slice — or one raw row, with `rows` 1. */
interface CogsSlice {
  /** The store the slice sold at — the discount share is that store's deal. */
  storeId?: string
  itemName: string
  category: string
  recipeId: string | null
  status: string
  partialCost: boolean
  costSource: string | null
  qtySold: number
  salesRevenue: number
  lineCost: number
  /** How many store-day rows this slice folds. Defaults to 1. */
  rows?: number
}

export interface CostedEconomics {
  /** Units on COSTED rows. */
  units: number
  /** COSTED rows' revenue, before discounts. */
  revenue: number
  /** COSTED rows' revenue after the item's discount share. */
  collected: number
  /** `DailyCogsItem.lineCost` on COSTED rows — what COGS booked. */
  cost: number
}

export interface ItemEconomics {
  itemName: string
  /** The category it sold the most units under. */
  category: string
  /** Every category the POS filed it under in the window. */
  categories: string[]
  /**
   * The recipe behind most of its costed units (else any it was mapped to) —
   * a LABEL for a one-recipe view. Roll-ups never use it: a name mapped to
   * different recipes at two stores, or remapped mid-window, is split by the
   * rows' own `recipeId` in `recipes` below.
   */
  recipeId: string | null
  /** The same figures per `DailyCogsItem.recipeId` the rows were booked against. */
  recipes: RecipeSlice[]
  /** Every unit sold, costed or not. */
  units: number
  /** Every dollar rung up, BEFORE discounts. */
  revenue: number
  /** Share of `revenue` the deals took back off, 0..1. */
  discountShare: number
  /** Dollars of discount attributed to it, positive. */
  discount: number
  /** `revenue − discount` — what was actually collected. */
  collected: number
  /** More than `DEAL_THRESHOLD` of what it rang up came back off. */
  dealRunning: boolean
  /** `revenue / units`, before discounts. Null with no units. */
  unitPrice: number | null
  /** `collected / units`. Null with no units. */
  collectedUnitPrice: number | null
  /** The costed slice, or `null` when nothing costed it in the window. */
  costed: CostedEconomics | null
  /** Booked cost per costed unit. Null when not costed. */
  plateCost: number | null
  /** `cost / collected` on the costed rows, 0..100. Null when not costed. */
  foodCostPct: number | null
  /** `100 − foodCostPct`. Null when not costed. */
  marginPct: number | null
  /** `collected − cost` on the costed rows. Null when not costed. */
  marginDollars: number | null
  /** Store-day rows the cost walk flagged as an understatement. */
  partialDays: number
  /** Some costed day used the recipe's typed-in `foodCostOverride`. */
  override: boolean
  /** Some row resolved a recipe that walks to nothing (MISSING_COST). */
  missingCost: boolean
  /** Some row had no recipe at all (UNMAPPED). */
  unmapped: boolean
}

/**
 * The menu-wide figure every "Blended margin" cell prints.
 *
 * THE RULE: over items whose own margin exists — COSTED rows with a booked
 * cost above $0 and something collected, the same test the per-item cell
 * uses — Packaging excluded (it is not an item), on COLLECTED revenue (after
 * discounts):
 *
 *     marginPct   = 100 − Σ costed cost / Σ costed collected × 100
 *     foodCostPct = Σ costed cost / Σ costed collected × 100
 *
 * Uncosted revenue is not in the denominator — counting it at $0 cost reads
 * every unmapped item as 100% margin and flatters the blend by exactly the gap
 * it hides. No minimum-units filter: a cut such as Menu profit's ≥5-units
 * classifier is a DISPLAY choice for a chart and does not move this figure.
 * This is menu revenue, not the statement's Total Sales; the COGS page divides
 * by Total Sales and gets a different, equally correct number.
 */
export interface MenuMargin {
  /** Σ booked cost on costed items. */
  cost: number
  /** Σ costed revenue before discounts. */
  revenue: number
  /** Σ costed revenue after discounts — the denominator. */
  collected: number
  /** `revenue − collected`. */
  discount: number
  /** Null with no costed revenue — never 0 or 100. */
  marginPct: number | null
  /** Null with no costed revenue. */
  foodCostPct: number | null
  /** Items that contributed. */
  items: number
}

export interface ItemEconomicsResult {
  /** Keyed by POS item name (`DailyCogsItem.itemName`). Packaging excluded. */
  items: Map<string, ItemEconomics>
  /** `menuMargin(items)`. */
  menu: MenuMargin
  /** Booked cost on `Packaging - *` rows, which no item carries. */
  packagingCost: number
  /** The raw `getItemDiscounts` map, for a caller that splits by platform. */
  discounts: Map<string, ItemDiscountEntry>
}

// `PACKAGING_CATEGORY` (`food-cost-scope.ts`): packaging is never an item,
// whether or not it counts toward food cost.

const isPackaging = (s: Pick<CogsSlice, "category">) => s.category === PACKAGING_CATEGORY

/** The running sums every figure here is finished from. */
interface Bucket {
  units: number
  revenue: number
  collected: number
  costedUnits: number
  costedRevenue: number
  costedCollected: number
  cost: number
  hasCosted: boolean
  partialDays: number
  override: boolean
  missingCost: boolean
  unmapped: boolean
}

const emptyBucket = (): Bucket => ({
  units: 0,
  revenue: 0,
  collected: 0,
  costedUnits: 0,
  costedRevenue: 0,
  costedCollected: 0,
  cost: 0,
  hasCosted: false,
  partialDays: 0,
  override: false,
  missingCost: false,
  unmapped: false,
})

function addSlice(b: Bucket, s: CogsSlice, share: number) {
  const qty = Number(s.qtySold) || 0
  const revenue = Number(s.salesRevenue) || 0
  const lineCost = Number(s.lineCost) || 0
  const collected = revenue * (1 - share)
  b.units += qty
  b.revenue += revenue
  b.collected += collected
  if (s.partialCost) b.partialDays += s.rows ?? 1
  if (s.status === "COSTED") {
    b.hasCosted = true
    b.costedUnits += qty
    b.costedRevenue += revenue
    b.costedCollected += collected
    b.cost += lineCost
    if (s.costSource === "override") b.override = true
  } else if (s.status === "MISSING_COST") {
    b.missingCost = true
  } else if (s.status === "UNMAPPED") {
    b.unmapped = true
  }
}

function mergeBucket(into: Bucket, b: Bucket) {
  into.units += b.units
  into.revenue += b.revenue
  into.collected += b.collected
  into.costedUnits += b.costedUnits
  into.costedRevenue += b.costedRevenue
  into.costedCollected += b.costedCollected
  into.cost += b.cost
  into.hasCosted ||= b.hasCosted
  into.partialDays += b.partialDays
  into.override ||= b.override
  into.missingCost ||= b.missingCost
  into.unmapped ||= b.unmapped
}

/**
 * Whether a costed slice yields a ratio at all: a cost of nothing, or nothing
 * collected, yields none — the same "never 0, never 100" rule `cogs.ts`'s
 * `itemFoodPct` states. `menuMargin` applies the SAME test, so an item whose
 * cell reads "—" is not quietly inside the blend.
 */
const ratioOk = (c: CostedEconomics | null): c is CostedEconomics =>
  c !== null && c.cost > 0 && c.collected > 0

/** The figures every view prints, finished from one bucket. */
interface Figures {
  units: number
  revenue: number
  discountShare: number
  discount: number
  collected: number
  dealRunning: boolean
  unitPrice: number | null
  collectedUnitPrice: number | null
  costed: CostedEconomics | null
  plateCost: number | null
  foodCostPct: number | null
  marginPct: number | null
  marginDollars: number | null
  partialDays: number
  override: boolean
  missingCost: boolean
  unmapped: boolean
}

function finish(b: Bucket): Figures {
  const discount = b.revenue - b.collected
  const share = b.revenue > 0 ? Math.min(1, Math.max(0, discount / b.revenue)) : 0
  const costed: CostedEconomics | null = b.hasCosted
    ? { units: b.costedUnits, revenue: b.costedRevenue, collected: b.costedCollected, cost: b.cost }
    : null
  const ok = ratioOk(costed)
  const foodCostPct = ok ? (costed.cost / costed.collected) * 100 : null
  return {
    units: b.units,
    revenue: b.revenue,
    discountShare: share,
    discount,
    collected: b.collected,
    dealRunning: share > DEAL_THRESHOLD,
    unitPrice: b.units > 0 ? b.revenue / b.units : null,
    collectedUnitPrice: b.units > 0 ? b.collected / b.units : null,
    costed,
    plateCost: costed && costed.units > 0 ? costed.cost / costed.units : null,
    foodCostPct,
    marginPct: foodCostPct === null ? null : 100 - foodCostPct,
    marginDollars: ok ? costed.collected - costed.cost : null,
    partialDays: b.partialDays,
    override: b.override,
    missingCost: b.missingCost,
    unmapped: b.unmapped,
  }
}

/**
 * The discount share for one slice: its STORE's deal on the item when the
 * discount map splits by store (`getItemDiscounts` always does), else the
 * item-wide share. A store with no order-feed reading for the item took
 * nothing off it.
 */
function shareFor(s: CogsSlice, deal: ItemDiscountEntry | undefined): number {
  if (!deal) return 0
  if (s.storeId !== undefined && deal.byStore) return discountShare(deal.byStore.get(s.storeId))
  return discountShare(deal)
}

/** One recipe's share of an item — the rows booked against that recipe. */
export interface RecipeSlice extends Figures {
  recipeId: string
}

/**
 * Fold `DailyCogsItem` slices and the discount map into per-item economics.
 * Pure — the loader below and `cogs.ts`'s own fold both call it, so a figure
 * read off either cannot disagree.
 */
export function foldItemEconomics(
  slices: Iterable<CogsSlice>,
  discounts: Map<string, ItemDiscountEntry>,
): { items: Map<string, ItemEconomics>; packagingCost: number } {
  interface Acc {
    all: Bucket
    byRecipe: Map<string, Bucket>
    catUnits: Map<string, number>
    recipeUnits: Map<string, number>
    anyRecipe: string | null
  }
  const accs = new Map<string, Acc>()
  let packagingCost = 0

  for (const s of slices) {
    if (isPackaging(s)) {
      packagingCost += Number(s.lineCost) || 0
      continue
    }
    const a: Acc = accs.get(s.itemName) ?? {
      all: emptyBucket(),
      byRecipe: new Map(),
      catUnits: new Map(),
      recipeUnits: new Map(),
      anyRecipe: null,
    }
    const share = shareFor(s, discounts.get(s.itemName))
    addSlice(a.all, s, share)
    const qty = Number(s.qtySold) || 0
    const category = s.category?.trim() ? s.category.trim() : "Uncategorized"
    a.catUnits.set(category, (a.catUnits.get(category) ?? 0) + qty)
    if (s.recipeId) {
      a.anyRecipe ??= s.recipeId
      const rb = a.byRecipe.get(s.recipeId) ?? emptyBucket()
      addSlice(rb, s, share)
      a.byRecipe.set(s.recipeId, rb)
      if (s.status === "COSTED") {
        a.recipeUnits.set(s.recipeId, (a.recipeUnits.get(s.recipeId) ?? 0) + qty)
      }
    }
    accs.set(s.itemName, a)
  }

  const top = (m: Map<string, number>) =>
    [...m.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? null

  const items = new Map<string, ItemEconomics>()
  for (const [itemName, a] of accs) {
    items.set(itemName, {
      itemName,
      category: top(a.catUnits) ?? "Uncategorized",
      categories: [...a.catUnits.keys()].sort(),
      recipeId: top(a.recipeUnits) ?? a.anyRecipe,
      recipes: [...a.byRecipe.entries()].map(([recipeId, b]) => ({ recipeId, ...finish(b) })),
      ...finish(a.all),
    })
  }
  return { items, packagingCost }
}

/** See `MenuMargin` for the rule. */
export function menuMargin(items: Iterable<ItemEconomics>): MenuMargin {
  let cost = 0
  let revenue = 0
  let collected = 0
  let n = 0
  for (const i of items) {
    // The per-item rule, verbatim: an item whose own margin is "—" (costed
    // at $0, or nothing collected) is not counted into the blend either.
    if (!ratioOk(i.costed)) continue
    cost += i.costed.cost
    revenue += i.costed.revenue
    collected += i.costed.collected
    n += 1
  }
  const marginPct = blendedMargin(cost, collected)
  return {
    cost,
    revenue,
    collected,
    discount: revenue - collected,
    marginPct,
    foodCostPct: marginPct === null ? null : 100 - marginPct,
    items: n,
  }
}

/** Per-recipe roll-up of the same figures, for the pages that list dishes. */
interface RecipeEconomics extends Figures {
  recipeId: string
  /** POS item names whose rows were booked against it. */
  itemNames: string[]
}

/**
 * Sum, per recipe, the rows BOOKED against it — each item's `recipes` slices,
 * split by the rows' own `DailyCogsItem.recipeId`. A POS name that two stores
 * map to two different recipes, or that was remapped mid-window, credits each
 * recipe with exactly the sales it was costed against, so a recipe's units,
 * plate cost and margin come from the same rows.
 */
export function rollUpByRecipe(items: Iterable<ItemEconomics>): Map<string, RecipeEconomics> {
  const sums = new Map<string, { bucket: Bucket; names: string[] }>()
  for (const i of items) {
    for (const r of i.recipes) {
      const acc = sums.get(r.recipeId) ?? { bucket: emptyBucket(), names: [] }
      mergeBucket(acc.bucket, bucketOf(r))
      acc.names.push(i.itemName)
      sums.set(r.recipeId, acc)
    }
  }
  return new Map(
    [...sums.entries()].map(([recipeId, { bucket, names }]) => [
      recipeId,
      { recipeId, itemNames: names, ...finish(bucket) },
    ]),
  )
}

/** A finished slice back into sums, for the roll-up. */
function bucketOf(f: Figures): Bucket {
  return {
    units: f.units,
    revenue: f.revenue,
    collected: f.collected,
    costedUnits: f.costed?.units ?? 0,
    costedRevenue: f.costed?.revenue ?? 0,
    costedCollected: f.costed?.collected ?? 0,
    cost: f.costed?.cost ?? 0,
    hasCosted: f.costed !== null,
    partialDays: f.partialDays,
    override: f.override,
    missingCost: f.missingCost,
    unmapped: f.unmapped,
  }
}

export type ItemEconomicsDb = Pick<PrismaClient, "$queryRaw">

/** One grouped row as `getItemEconomics`' query returns it: the sums as numeric text. */
interface EconomicsGroupRow {
  storeId: string
  itemName: string
  category: string
  recipeId: string | null
  status: string
  partialCost: boolean
  costSource: string | null
  qtySold: string | null
  salesRevenue: string | null
  lineCost: string | null
  rows: number
}

/** The UTC calendar days, inclusive, one economics read covers. */
interface EconomicsWindow {
  first: string
  last: string
}

/**
 * The grouped `DailyCogsItem` read for each window, in one statement: one
 * `SELECT` per window (unchanged from the single-window query, tagged with
 * its position), `UNION ALL`, and the one total order below applied within
 * each window. Returns one row list per window, in `windows` order.
 */
async function readEconomicsGroups(
  db: ItemEconomicsDb,
  accountId: string,
  storeIds: string[],
  itemName: string | undefined,
  windows: EconomicsWindow[],
): Promise<EconomicsGroupRow[][]> {
  const select = (w: EconomicsWindow, tag: Prisma.Sql) => Prisma.sql`
      SELECT ${tag}d."storeId" AS "storeId",
             d."itemName" AS "itemName",
             d."category" AS "category",
             d."recipeId" AS "recipeId",
             d."status"::text AS "status",
             d."partialCost" AS "partialCost",
             d."costSource" AS "costSource",
             SUM(d."qtySold"::numeric)::text AS "qtySold",
             SUM(d."salesRevenue"::numeric)::text AS "salesRevenue",
             SUM(d."lineCost"::numeric)::text AS "lineCost",
             COUNT(*)::int AS "rows"
      FROM "DailyCogsItem" d
      JOIN "Store" s ON s."id" = d."storeId"
      WHERE d."storeId" = ANY(${storeIds}::text[])
        AND s."accountId" = ${accountId}
        AND d."date" >= ${w.first}::date
        AND d."date" <= ${w.last}::date
        ${itemName !== undefined ? Prisma.sql`AND d."itemName" = ${itemName}` : Prisma.empty}
      GROUP BY d."storeId", d."itemName", d."category", d."recipeId", d."status",
               d."partialCost", d."costSource"`
  if (windows.length === 1) {
    // One window: the query exactly as it has always been.
    const rows = await db.$queryRaw<EconomicsGroupRow[]>(Prisma.sql`${select(windows[0], Prisma.empty)}
      ORDER BY d."storeId" COLLATE "C", d."itemName" COLLATE "C", d."category" COLLATE "C",
               d."recipeId" COLLATE "C" NULLS LAST, d."status"::text COLLATE "C",
               d."partialCost", d."costSource" COLLATE "C" NULLS LAST`)
    return [rows]
  }
  const parts = windows.map((w, i) => select(w, Prisma.sql`${i}::int AS "w", `))
  const rows = await db.$queryRaw<Array<EconomicsGroupRow & { w: number }>>(Prisma.sql`
    SELECT * FROM (${Prisma.join(parts, " UNION ALL ")}) u
    ORDER BY u."w", u."storeId" COLLATE "C", u."itemName" COLLATE "C", u."category" COLLATE "C",
             u."recipeId" COLLATE "C" NULLS LAST, u."status" COLLATE "C",
             u."partialCost", u."costSource" COLLATE "C" NULLS LAST`)
  const out = windows.map((): EconomicsGroupRow[] => [])
  for (const { w, ...row } of rows) out[Number(w)]?.push(row)
  return out
}

/**
 * Load and fold. `startDate`/`endDate` bound both `DailyCogsItem.date` and the
 * order feed's `referenceTimeLocal`, so pass an `endDate` at the end of the
 * last day (`toQueryBounds` does). `db` defaults to the app client; the chat
 * tools pass their own context client.
 *
 * ## Why the sums are numeric, and why the order is stated
 *
 * `qtySold`, `salesRevenue` and `lineCost` are float8. This used to be a
 * Prisma `groupBy` with `_sum`, which is a float8 SUM in Postgres: its result
 * depends on the order the aggregate meets the rows, which no query states, so
 * two reads of the same rows could differ in the last bit. Here each value is
 * cast to `numeric` (Postgres's own `float8 -> numeric`, 15 significant
 * digits, the cast `loadDailyFoodCost` in `pnl-actions.ts` documents) and
 * summed exactly, sent back as text, and read with `Number()` once.
 *
 * The groups then come back in one total order — store, item, category,
 * recipe (no recipe last), status, partial, cost source (none last), text
 * compared bytewise (`COLLATE "C"`) — and `foldItemEconomics` adds them in that
 * order, so every per-item, per-recipe and menu-wide sum below is added in the
 * same order on every read.
 *
 * ## Which rows: the ones the `groupBy` read
 *
 * The caller's stores AND the account's (a join on "Store" filtered by
 * `accountId`, as `store: { accountId }` was); `date` between the UTC calendar
 * days of `startDate` and `endDate` inclusive (a `Date` bound against the
 * `@db.Date` column is bound by its UTC day, see `loadDailyFoodCost`); every
 * status and every category, Packaging included (the fold splits it out); the
 * one item name when asked. The group key is the `groupBy`'s `by`, unchanged.
 */
export async function getItemEconomics(input: {
  accountId: string
  storeIds: string[]
  startDate: Date
  endDate: Date
  /** Limit to one POS item name — the menu item page. */
  itemName?: string
  db?: ItemEconomicsDb
}): Promise<ItemEconomicsResult> {
  const { accountId, storeIds, startDate, endDate, itemName } = input
  const db = input.db ?? prisma
  if (storeIds.length === 0) {
    return { items: new Map(), menu: menuMargin([]), packagingCost: 0, discounts: new Map() }
  }

  const window: EconomicsWindow = { first: utcDay(startDate), last: utcDay(endDate) }
  const [grouped, discounts] = await Promise.all([
    // On the app's client, read with every other window of these stores asked
    // for in this render (the range and its comparison on Menu and Product
    // mix): one statement, each window's part exactly the query it was.
    db === prisma
      ? batchedWindows({
          group: `item-econ|${accountId}|${[...storeIds].sort().join(",")}|${itemName ?? ""}`,
          window,
          key: (w) => `${w.first}|${w.last}`,
          loadMany: (ws) => readEconomicsGroups(prisma, accountId, storeIds, itemName, ws),
        })
      : readEconomicsGroups(db, accountId, storeIds, itemName, [window]).then((all) => all[0] ?? []),
    getItemDiscounts({ accountId, storeIds, startDate, endDate, itemName, db }),
  ])

  const slices: CogsSlice[] = grouped.map((g) => ({
    storeId: g.storeId,
    itemName: g.itemName,
    category: g.category,
    recipeId: g.recipeId ?? null,
    status: String(g.status),
    partialCost: Boolean(g.partialCost),
    costSource: g.costSource ?? null,
    qtySold: Number(g.qtySold ?? 0),
    salesRevenue: Number(g.salesRevenue ?? 0),
    lineCost: Number(g.lineCost ?? 0),
    rows: Number(g.rows ?? 1),
  }))
  const { items, packagingCost } = foldItemEconomics(slices, discounts)
  return { items, menu: menuMargin(items.values()), packagingCost, discounts }
}
