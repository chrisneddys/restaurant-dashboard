import { prisma } from "@/lib/prisma"
import { unitsSold } from "@/lib/inventory/usage-math"
import { HOUSE_PLATFORMS } from "@/lib/counter/channel-mix"
import { savedRangeRead, savedSpan } from "@/lib/counter/adapters/saved-range-read"

/**
 * The menu item page's sales reads, folded and saved.
 *
 * ## What is here, and what is deliberately not
 *
 * Everything the item page reads from the Otter feeds — the POS daily rollup
 * (`OtterMenuItem`) and the order feed (`OtterOrder`, `OtterOrderItem`,
 * `OtterOrderSubItem`) — folded to the few numbers the page prints and saved
 * under one key per (account, store set, item slug, range) by `savedRangeRead`
 * (`./saved-range-read`), under the version of the range's days: kept
 * `CLOSED_RANGE_TTL` for a past range and 10 minutes for one through today.
 * Every writer of those tables moves that version: the Otter metrics sync
 * (`OtterMenuItem`; `/api/otter/sync`, `scripts/backfill-otter.ts`) and the
 * orders sync and details drain (`OtterOrder*`; scripts and the drain action)
 * all write through the Prisma client unscoped, so the hook bumps the
 * generation; `Store` (the join) the same way. No nested cache is read here.
 *
 * NOT here: the item's recipe mapping, its modifiers' mappings, the recipe
 * list and the COGS rows, nor the order fee groups and the item's economics.
 * The mapping picker is on this very page and those reads are small; they
 * stay live (the last two keep their own tagged caches, outside this save),
 * and the adapter runs them in parallel once this fold names the item.
 *
 * ## Why one fold, and why nothing waits on the POS rollup
 *
 * The page resolves its slug against what SOLD (`OtterMenuItem`), and every
 * order-feed read was then filtered by the resolved name — so all of them
 * waited ~0.5 s for that read before starting. Two of them no longer need the
 * name:
 *
 * - The channel rows and the name spread were two scans of the same order
 *   lines. They are one now, grouped by (name, store, platform); the item's
 *   rows are a filter on it and the spread is a count over it.
 * - The modifiers are read for every item whose Postgres slug is the page's
 *   slug, then filtered to the resolved name here. Postgres's `lower()` is not
 *   JavaScript's `toLowerCase()` for every code point, so the channel scan
 *   returns each name's Postgres slug too: if the resolved name's agrees, the
 *   pre-filtered read is exactly the name's rows; if it does not (or the name
 *   is not on the order feed at all, when there is nothing to read), the
 *   exact read below runs instead. The figures cannot differ either way.
 *
 * Every raw read goes through the orders (LATERAL, `OFFSET 0`) for the reason
 * `item-discounts.ts` measured: joined plainly, the planner hash-joined every
 * order line ever written. And every raw read joins `"Store"` and filters on
 * `accountId`, the tenancy boundary, on top of the caller's scoped store ids.
 */

/** Modifiers listed under "Behind it" before the row stops naming them. */
export const MAX_MODIFIERS = 6

/**
 * The saved fold's name in its key. Bump when the saved shape changes.
 *
 * 1 (`counter:menuitem-sales1`): tagged, 60 s for an open range.
 * 2: saved under the range's version.
 */
export const ITEM_SALES_LOAD = "menuitem-sales:v2"

export interface ItemSalesChannelRow {
  storeId: string
  platform: string
  qty: number
  revenue: number
}

export interface ItemSalesModifierRow {
  name: string
  qty: number
  revenue: number
}

/** Plain JSON: it is what Redis holds. */
export interface ItemSales {
  /** The POS name the slug resolved to — what every name-keyed read filters on. */
  name: string
  /** Sorted. */
  categories: string[]
  /** Units on the POS rollup, every name with this slug. */
  qty: number
  /** Rung-up revenue on the POS rollup, BEFORE discounts. */
  revenue: number
  /** Sorted by date. */
  daily: { date: string; qty: number }[]
  /** The order feed's rows for `name`, per store and platform. */
  channelRows: ItemSalesChannelRow[]
  /** Top `MAX_MODIFIERS` modifiers sold with `name`, by units. */
  modifierRows: ItemSalesModifierRow[]
  /** True when ANY order in the window carries a commission. */
  feesRecorded: boolean
  /** Item names on the order feed that sell both in-house and on a marketplace. */
  namesOnBoth: number
  /** Item names on the order feed in the window. */
  namesTotal: number
}

/** Wrapped so "did not sell" is saved too: `cached` never stores a bare null. */
export interface ItemSalesFold {
  item: ItemSales | null
}

export interface ItemSalesInput {
  accountId: string
  /** Already scoped to the account (`getScopedStores`). */
  storeIds: string[]
  slug: string
  /** `toQueryBounds` bounds: start of the first day, 23:59:59 of the last. */
  startDate: Date
  endDate: Date
}

/**
 * The same slug the catalog table builds its links from. Not injective in
 * principle; in practice this menu's sixty-one names produce sixty-one slugs.
 */
export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")

export function loadItemSales(input: ItemSalesInput): Promise<ItemSalesFold> {
  const { accountId, storeIds, slug, startDate, endDate } = input
  if (storeIds.length === 0) return Promise.resolve({ item: null })
  return savedRangeRead(
    ITEM_SALES_LOAD,
    { a: accountId, ids: [...storeIds].sort(), slug, from: startDate, to: endDate },
    savedSpan(startDate, endDate),
    () => queryItemSales(input),
  )
}

interface NameChannelRow extends ItemSalesChannelRow {
  name: string
  /** Postgres's slug of `name`, the one the modifier pre-filter matched on. */
  slug: string
}

async function queryItemSales(input: ItemSalesInput): Promise<ItemSalesFold> {
  const { accountId, storeIds, slug, startDate, endDate } = input

  const [sold, nameRows, slugModifiers, feeCount] = await Promise.all([
    // The slug is resolved against what actually SOLD in the window, because
    // that is what every other figure on this page is scoped to. An item that
    // sold nothing here has no page here.
    prisma.otterMenuItem.findMany({
      where: {
        storeId: { in: storeIds },
        date: { gte: startDate, lte: endDate },
        isModifier: false,
      },
      select: {
        itemName: true,
        category: true,
        date: true,
        fpQuantitySold: true,
        tpQuantitySold: true,
        fpTotalSales: true,
        tpTotalSales: true,
      },
    }),
    // Every item name's units and revenue per store and platform. Grouped by
    // STORE as well as platform, because the commission rate is a per-store
    // contract and the adapter prices each store's rows at its own.
    prisma.$queryRaw<NameChannelRow[]>`
      SELECT i."name" AS name,
             o."storeId" AS "storeId",
             o."platform" AS platform,
             SUM(i."quantity")::float AS qty,
             SUM(i."price" * i."quantity")::float AS revenue,
             btrim(regexp_replace(lower(i."name"), '[^a-z0-9]+', '-', 'g'), '-') AS slug
      FROM "OtterOrder" o
      JOIN "Store" s ON s."id" = o."storeId"
      CROSS JOIN LATERAL (
        SELECT x."name", x."price", x."quantity"
        FROM "OtterOrderItem" x
        WHERE x."orderId" = o."id"
        OFFSET 0
      ) i
      WHERE s."accountId" = ${accountId}
        AND o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" BETWEEN ${startDate} AND ${endDate}
      GROUP BY i."name", o."storeId", o."platform"`,
    // Modifiers of every item whose Postgres slug is this page's slug, per
    // item, so the resolved name's can be picked out below.
    prisma.$queryRaw<{ item: string; name: string; qty: number; revenue: number }[]>`
      SELECT i."name" AS item,
             sub."name" AS name,
             SUM(sub."quantity")::float AS qty,
             SUM(sub."price" * sub."quantity")::float AS revenue
      FROM "OtterOrder" o
      JOIN "Store" s ON s."id" = o."storeId"
      CROSS JOIN LATERAL (
        SELECT x."id", x."name"
        FROM "OtterOrderItem" x
        WHERE x."orderId" = o."id"
          AND btrim(regexp_replace(lower(x."name"), '[^a-z0-9]+', '-', 'g'), '-') = ${slug}
        OFFSET 0
      ) i
      JOIN "OtterOrderSubItem" sub ON sub."orderItemId" = i."id"
      WHERE s."accountId" = ${accountId}
        AND o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" BETWEEN ${startDate} AND ${endDate}
      GROUP BY i."name", sub."name"`,
    prisma.otterOrder.count({
      where: {
        storeId: { in: storeIds },
        referenceTimeLocal: { gte: startDate, lte: endDate },
        commission: { not: 0 },
      },
    }),
  ])

  const mine = sold.filter((r) => slugOf(r.itemName) === slug)
  if (mine.length === 0) return { item: null }
  const name = mine[0].itemName

  const daily = new Map<string, number>()
  const categories = new Set<string>()
  let qty = 0
  let revenue = 0
  for (const r of mine) {
    const q = unitsSold(r)
    qty += q
    revenue += Number(r.fpTotalSales ?? 0) + Number(r.tpTotalSales ?? 0)
    categories.add(r.category?.trim() ? r.category.trim() : "Uncategorized")
    const key = r.date.toISOString().slice(0, 10)
    daily.set(key, (daily.get(key) ?? 0) + q)
  }

  const own = nameRows.filter((r) => r.name === name)
  let modifierRows: ItemSalesModifierRow[]
  if (own.length === 0) {
    // Not on the order feed in this window, so no line carries a modifier.
    modifierRows = []
  } else if (own[0].slug === slug) {
    modifierRows = topModifiers(slugModifiers.filter((m) => m.item === name))
  } else {
    modifierRows = topModifiers(await queryModifiersExact(input, name))
  }

  // Every item name with the two facts the channel note needs: whether it
  // sold in-house and whether it sold on a marketplace.
  const spread = new Map<string, { house: boolean; market: boolean }>()
  for (const r of nameRows) {
    const s = spread.get(r.name) ?? { house: false, market: false }
    if (HOUSE_PLATFORMS.includes(r.platform)) s.house = true
    else s.market = true
    spread.set(r.name, s)
  }

  return {
    item: {
      name,
      categories: [...categories].sort(),
      qty,
      revenue,
      daily: [...daily.entries()].sort().map(([date, q]) => ({ date, qty: q })),
      channelRows: own.map((r) => ({
        storeId: r.storeId,
        platform: r.platform,
        qty: Number(r.qty),
        revenue: Number(r.revenue),
      })),
      modifierRows,
      feesRecorded: feeCount > 0,
      namesOnBoth: [...spread.values()].filter((s) => s.house && s.market).length,
      namesTotal: spread.size,
    },
  }
}

/** By units, most first, the first `MAX_MODIFIERS` — what `ORDER BY 2 DESC LIMIT` did. */
function topModifiers(
  rows: { name: string; qty: number; revenue: number }[],
): ItemSalesModifierRow[] {
  return rows
    .map((m) => ({ name: m.name, qty: Number(m.qty), revenue: Number(m.revenue) }))
    .sort((a, b) => b.qty - a.qty)
    .slice(0, MAX_MODIFIERS)
}

/** The exact-name modifier read, for a name whose Postgres slug is not the page's. */
function queryModifiersExact(
  input: ItemSalesInput,
  name: string,
): Promise<{ name: string; qty: number; revenue: number }[]> {
  const { accountId, storeIds, startDate, endDate } = input
  return prisma.$queryRaw<{ name: string; qty: number; revenue: number }[]>`
    SELECT sub."name" AS name,
           SUM(sub."quantity")::float AS qty,
           SUM(sub."price" * sub."quantity")::float AS revenue
    FROM "OtterOrder" o
    JOIN "Store" s ON s."id" = o."storeId"
    CROSS JOIN LATERAL (
      SELECT x."id"
      FROM "OtterOrderItem" x
      WHERE x."orderId" = o."id" AND x."name" = ${name}
      OFFSET 0
    ) i
    JOIN "OtterOrderSubItem" sub ON sub."orderItemId" = i."id"
    WHERE s."accountId" = ${accountId}
      AND o."storeId" = ANY(${storeIds})
      AND o."referenceTimeLocal" BETWEEN ${startDate} AND ${endDate}
    GROUP BY sub."name"
    ORDER BY 2 DESC
    LIMIT ${MAX_MODIFIERS}`
}
