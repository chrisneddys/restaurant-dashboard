import { savedRangeRead, savedSpan } from "@/lib/counter/adapters/saved-range-read"
import { unitsSold } from "@/lib/inventory/usage-math"
import { getItemEconomics, type ItemEconomics } from "@/lib/counter/item-economics"

/**
 * The menu catalog's sales read: what sold, under which POS categories, and
 * what each item cost and earned. Read grouped, folded, and saved.
 *
 * ## Grouped reads, not row reads
 *
 * The catalog read `OtterMenuItem` twice, once for items and once for
 * modifiers, each returning ONE ROW PER ITEM PER STORE PER DAY over the range,
 * and then added the rows up in JS by name. On a 30-day view those were the
 * page's two slowest queries, about a second each. Nothing on the page reads a
 * day: every figure is a sum per name (and, for items, per category). So each
 * is now a `groupBy` over (itemName, category) with the four sales columns
 * summed in the database, and the same fold runs over the groups. The two
 * reads are disjoint halves of the table (`isModifier` false / true), not a
 * repeat; they stay two, in parallel, because each then matches the index
 * (storeId, isModifier, date, itemName) on its leading three columns exactly
 * as before. Prisma has no `in` for a boolean, and one read with no
 * `isModifier` condition would leave `date` out of the index's boundary.
 *
 * The query itself lives in the adapter (`adapters/menu-catalog.ts`, which
 * the Counter lint allows to import Prisma) and is handed in as `readSales`;
 * this module owns the fold, the key and the tags.
 *
 * Why that fold gives the same page: every quantity it produces is a sum over
 * rows (units, revenue) or a set of category names, and the group keeps the
 * category, so per-name units, per-name revenue, the categories an item was
 * filed under, revenue per category and the items in each category are all
 * sums or unions over the same rows. `categoryOf` still runs on the raw
 * category in JS, so two spellings that trim to one name ("Sides" and
 * "Sides ") still fold into one, as they did. Two things can differ, both
 * pre-existing non-determinism rather than a change of meaning:
 * - Floating-point association. Revenue is `float8`; Postgres now adds the
 *   rows of a group, then JS adds the groups, where before JS added row by
 *   row. Both orders were unspecified (neither read had an `ORDER BY`), so the
 *   last bit of a revenue sum was never guaranteed; every printed figure is
 *   rounded to cents or a whole percent.
 * - Ties. Rows that tie on units sold keep their insertion order through the
 *   stable sort, and that order came from whatever order Postgres returned
 *   rows in. The groups are now read in name order, so ties are broken by name
 *   and are at least the same on every load.
 *
 * ## What is saved, and what is not
 *
 * Saved: the folded sales and the five per-item economics figures the rows
 * print, by `savedRangeRead` (`adapters/saved-range-read.ts`) under the
 * version of the range's days: kept `CLOSED_RANGE_TTL` for a past range and
 * 10 minutes for one through today, and retired by any write to what it reads:
 * - `OtterMenuItem`: the Otter metrics sync (`/api/otter/sync`,
 *   `scripts/backfill-otter.ts`), not scoped, so its writes bump the
 *   generation through the Prisma hook.
 * - `DailyCogsItem`: the COGS sweep, scoped, bumps the days it rewrote; any
 *   other recompute bumps the generation.
 * - `OtterOrder`/`OtterOrderItem` (the discounts inside `getItemEconomics`):
 *   the orders sync and details drain, through the Prisma client: generation.
 *   `getItemDiscounts` keeps its own tagged cache, and inside this load it is
 *   keyed by its range's version too (`runInVersionedSave`), so it cannot hand
 *   back a share from before the write.
 *
 * NOT saved: the mapping sets (`OtterItemMapping`, `OtterSubItemMapping`) and
 * the proposal queue. This page is where an owner maps an item or accepts a
 * proposal; a mapping write would retire the fold too (generation), but the
 * proposal queue is not a figure model, and the two mapping reads are small
 * reads by `storeId`. They stay live, in the adapter.
 *
 * The values are JSON (Redis): arrays of plain objects, no `Map`, `Set` or
 * `Date`, and no field left `undefined`.
 */

/** One sold item name, summed over the range. */
export interface CatalogSoldItem {
  name: string
  /** Every category it was filed under (after `categoryOf`), first seen first. */
  categories: string[]
  qty: number
  revenue: number
}

/** One sold modifier name, summed over the range. */
export interface CatalogSoldModifier {
  name: string
  qty: number
  revenue: number
}

/** The per-item economics the catalog prints; the rest of `ItemEconomics` is not read here. */
export type CatalogEconomics = Pick<
  ItemEconomics,
  "plateCost" | "marginPct" | "dealRunning" | "collectedUnitPrice" | "unitPrice"
>

export interface CatalogFold {
  /** In first-seen order; the adapter's maps are built in this order. */
  items: CatalogSoldItem[]
  modifiers: CatalogSoldModifier[]
  /** Revenue per category, first seen first. */
  categoryRevenue: Array<[string, number]>
  /** Item names per category, first seen first. */
  categoryItems: Array<[string, string[]]>
  /** Only for names in `items`; a name with no economics is absent. */
  economics: Array<[string, CatalogEconomics]>
}

export interface CatalogFoldInput {
  accountId: string
  /** Already scoped to `accountId` (`getScopedStores`). */
  storeIds: string[]
  startDate: Date
  endDate: Date
}

/**
 * A blank category is `Uncategorized` and is counted as its own, never folded
 * away — the Menu hub's rule, for the Menu hub's reason: eleven items here
 * have no category and a report that hides its own biggest filing gap is
 * decoration.
 */
export const categoryOf = (raw: string | null) => (raw?.trim() ? raw.trim() : "Uncategorized")

/**
 * The saved fold's name in its key. Bump when `CatalogFold`'s shape or meaning
 * changes, so an old value is never read as new.
 *
 * 1 (`counter:catalogfold1`): tagged, 60 s for an open range.
 * 2: saved under the range's version.
 */
export const CATALOG_FOLD_LOAD = "catalogfold:v2"

/** The saved fold. See the module comment for what invalidates it. */
export async function getCatalogFold(
  input: CatalogFoldInput,
  readSales: ReadCatalogSales,
): Promise<CatalogFold> {
  const { accountId, storeIds, startDate, endDate } = input
  if (storeIds.length === 0) return emptyFold()
  return savedRangeRead(
    CATALOG_FOLD_LOAD,
    { a: accountId, ids: [...storeIds].sort(), from: startDate, to: endDate },
    savedSpan(startDate, endDate),
    () => loadCatalogFold(input, readSales),
  )
}

export function emptyFold(): CatalogFold {
  return { items: [], modifiers: [], categoryRevenue: [], categoryItems: [], economics: [] }
}

/** The uncached read and fold. Exported for tests. */
export async function loadCatalogFold(
  input: CatalogFoldInput,
  readSales: ReadCatalogSales,
): Promise<CatalogFold> {
  const { accountId, storeIds, startDate, endDate } = input
  if (storeIds.length === 0) return emptyFold()

  const [groups, economics] = await Promise.all([
    readSales({ storeIds, startDate, endDate }),
    // The shared definition. Plate cost and margin are over COSTED rows only:
    // the materializer also writes UNMAPPED and MISSING_COST rows, which carry
    // real revenue and quantity at $0 `lineCost`, and grouping them in printed
    // a $0.00 plate cost and a 100% margin for an item nothing has costed. An
    // item with no COSTED row has `costed: null`, and the row prints "—".
    getItemEconomics({ accountId, storeIds, startDate, endDate }),
  ])

  return foldCatalogGroups(groups, economics.items)
}

/**
 * The grouped `OtterMenuItem` read: one group per (isModifier, itemName,
 * category) over `storeIds` and the range, the four sales columns summed,
 * items before modifiers and each in name order.
 */
export type ReadCatalogSales = (args: {
  storeIds: string[]
  startDate: Date
  endDate: Date
}) => Promise<SalesGroup[]>

export interface SalesGroup {
  isModifier: boolean
  itemName: string
  category: string
  _sum?: {
    fpQuantitySold?: number | null
    tpQuantitySold?: number | null
    fpTotalSales?: number | null
    tpTotalSales?: number | null
  } | null
}

/** The fold, over grouped rows. Same arithmetic the per-row fold did. */
export function foldCatalogGroups(
  groups: SalesGroup[],
  economics: Map<string, ItemEconomics>,
): CatalogFold {
  const items = new Map<string, { categories: Set<string>; qty: number; revenue: number }>()
  const modifiers = new Map<string, { qty: number; revenue: number }>()
  const categoryRevenue = new Map<string, number>()
  const categoryItems = new Map<string, Set<string>>()

  for (const g of groups) {
    const s = {
      fpQuantitySold: Number(g._sum?.fpQuantitySold ?? 0),
      tpQuantitySold: Number(g._sum?.tpQuantitySold ?? 0),
    }
    // Both channels, added — the one function, `unitsSold`: an item sold
    // in-house and on a marketplace is one item at one price, not two rows.
    const qty = unitsSold(s)
    const revenue = Number(g._sum?.fpTotalSales ?? 0) + Number(g._sum?.tpTotalSales ?? 0)

    if (g.isModifier) {
      const agg = modifiers.get(g.itemName) ?? { qty: 0, revenue: 0 }
      agg.qty += qty
      agg.revenue += revenue
      modifiers.set(g.itemName, agg)
      continue
    }

    const category = categoryOf(g.category)
    const agg = items.get(g.itemName) ?? { categories: new Set<string>(), qty: 0, revenue: 0 }
    agg.categories.add(category)
    agg.qty += qty
    agg.revenue += revenue
    items.set(g.itemName, agg)

    categoryRevenue.set(category, (categoryRevenue.get(category) ?? 0) + revenue)
    const named = categoryItems.get(category) ?? new Set<string>()
    named.add(g.itemName)
    categoryItems.set(category, named)
  }

  const econ: Array<[string, CatalogEconomics]> = []
  for (const name of items.keys()) {
    const e = economics.get(name)
    if (!e) continue
    // Explicit nulls: JSON drops an `undefined` field, and `?? null` is what
    // the rows already treat a missing figure as.
    econ.push([
      name,
      {
        plateCost: e.plateCost ?? null,
        marginPct: e.marginPct ?? null,
        dealRunning: e.dealRunning ?? false,
        collectedUnitPrice: e.collectedUnitPrice ?? null,
        unitPrice: e.unitPrice ?? null,
      },
    ])
  }

  return {
    items: [...items.entries()].map(([name, a]) => ({
      name,
      categories: [...a.categories],
      qty: a.qty,
      revenue: a.revenue,
    })),
    modifiers: [...modifiers.entries()].map(([name, a]) => ({ name, qty: a.qty, revenue: a.revenue })),
    categoryRevenue: [...categoryRevenue.entries()],
    categoryItems: [...categoryItems.entries()].map(([c, names]) => [c, [...names]]),
    economics: econ,
  }
}
