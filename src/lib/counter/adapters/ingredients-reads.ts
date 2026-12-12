import { prisma } from "@/lib/prisma"
import { stableKey } from "@/lib/cache/cached"
import { savedAccountRead } from "@/lib/cache/saved-account-read"
import { savedRangeRead, savedSpan } from "@/lib/counter/adapters/saved-range-read"
import { decodeSaved, encodeSaved } from "@/lib/counter/adapters/ingredient-saved-json"
import { businessDay } from "@/lib/counter/business-date"
import { loadPriceMovesUncached, type PriceMove } from "@/lib/counter/price-move"
import { PLAIN_WEEKS } from "@/lib/counter/ingredients-plain"

/**
 * The Ingredients list's reads (`adapters/ingredients.ts`), saved across
 * requests.
 *
 * Nothing on the list was saved: eight raw queries ran on every view, and the
 * price moves were kept two minutes. Now:
 *
 * | payload                         | tables                                   | version                     |
 * |---------------------------------|------------------------------------------|-----------------------------|
 * | main (stores, days, range)      | InvoiceLineItem, Invoice, Store,         | global generation           |
 * |                                 | CanonicalIngredient, RecipeIngredient    |                             |
 * | moves (stores, LA day)          | CanonicalIngredient, IngredientSkuMatch, | global generation           |
 * |                                 | RecipeIngredient, InvoiceLineItem,       |                             |
 * |                                 | Invoice                                  |                             |
 * | modifiers (stores, range)       | OtterOrderSubItem, OtterOrderItem,       | the range's version (global |
 * |                                 | OtterOrder, OtterSubItemMapping, Recipe  | generation + day counters)  |
 *
 * Every writer of the global-generation tables writes through the hooked
 * Prisma client outside `withScopedWrites` (the table is in
 * `canonical-cost-batch.ts`): that includes the edit this page makes, the
 * inbox's `acceptClusterMatch` (`confirmSkuMatch`: an `IngredientSkuMatch`
 * upsert, an `InvoiceLineItem.updateMany`, a `CanonicalIngredient.create`),
 * so the inbox and the catalogue show an accepted match on the next render.
 * The order feed is written by the hourly sync, scoped, which bumps the days it
 * wrote; the manual syncs bump the generation. Hence `savedRangeRead` there.
 *
 * NOT saved: the catalogue counts (`total`, `recent`, `costed`, `recipes`),
 * because `recent` counts rows created since an instant thirty days before
 * NOW, which moves every millisecond. That is one indexed count over the
 * account's ingredients, and it stays live in the adapter.
 *
 * The price moves are read uncached inside their payload, for the reason in
 * `ingredient-reads.ts`: their own two-minute cache could hand back a value
 * older than the generation they would be saved under.
 *
 * Every key carries the account (the tenancy boundary) and the store set
 * ("all" when the page is not store-scoped: then the spend reads every
 * invoice on the account, including ones the sync could not put on a store).
 */

/** The catalogue's tie-break window (`spend_chart`), in weeks. */
export const WEEKS = 8

/** The saved main payload's name in its key. Bump with any change to `IngredientsMain`. */
export const INGREDIENTS_MAIN_LOAD = "ingredients-main:v1"

export interface IngredientsMain {
  lineCounts: Array<{ lines: number; matched: number }>
  catalogue: Array<{
    id: string
    name: string
    category: string | null
    vendors: number
    last_price: number | null
    last_unit: string | null
    recipes: number
    spend30: number | null
    spend_chart: number | null
    costed: boolean
    cost: number | null
    recipe_unit: string | null
  }>
  spendRows: Array<{ ago: number; store: string | null; vendor: string; grp: string | null; matched: boolean; spend: number }>
  unmatched: Array<{ product: string; vendor: string; sku: string | null; n: number; spend: number; sample: string }>
  orphanRows: Array<{ id: string; name: string; category: string | null; spend: number }>
  categories: Array<{ category: string; items: number; costed: number; spend30: number }>
}

export async function loadIngredientsMain(input: {
  accountId: string
  storeId: string | null
  storeIds: string[]
  startDate: Date
  endDate: Date
  today: Date
  /** The price-move windows' business day: the plain tabs count back from it. */
  day: Date
}): Promise<IngredientsMain> {
  const { accountId, storeId, storeIds, startDate, endDate, today, day } = input
  const scope = stableKey({
    s: storeId === null ? "all" : [...storeIds].sort(),
    // `${today}::date` in the catalogue's eight weeks is the UTC day of the
    // instant; the plain tabs' day is the LA business day. Both are in the key.
    u: today.toISOString().slice(0, 10),
    d: day.toISOString().slice(0, 10),
    r: [startDate.toISOString(), endDate.toISOString()],
  })
  const saved = await savedAccountRead(`${INGREDIENTS_MAIN_LOAD}:${scope}`, accountId, async () => {
    const [lineCounts, catalogue, spendRows, unmatched, orphanRows, categories] = await Promise.all([
    prisma.$queryRaw<Array<{ lines: number; matched: number }>>`
      SELECT COUNT(*)::int AS lines,
             COUNT(l."canonicalIngredientId")::int AS matched
      FROM "InvoiceLineItem" l JOIN "Invoice" i ON i.id = l."invoiceId"
      WHERE i."accountId" = ${accountId}`,
    // `unitPrice` is a COLUMN, not extendedPrice/quantity: a derived unit price
    // over lines whose pack size changed mid-window reads as a price move that
    // never happened. Fries showed +31% that way and −13% on the printed one.
    //
    // The MOVE is not computed here at all — it is `loadPriceMoves`, below.
    // Two single readings 30 days apart put fries at −40% where eight weekly
    // medians put them at −13%, because "CS" covers two different case sizes;
    // the shared function compares normalised costs, so case size drops out.
    prisma.$queryRaw<
      Array<{
        id: string
        name: string
        category: string | null
        vendors: number
        last_price: number | null
        last_unit: string | null
        recipes: number
        spend30: number | null
        spend_chart: number | null
        costed: boolean
        cost: number | null
        recipe_unit: string | null
      }>
    >`
      WITH l AS (
        SELECT li."canonicalIngredientId" AS cid, i."vendorName" AS vendor,
               i."invoiceDate" AS d, li."unitPrice" AS px, li.unit AS u,
               li."extendedPrice" AS ep
        FROM "InvoiceLineItem" li JOIN "Invoice" i ON i.id = li."invoiceId"
        WHERE i."accountId" = ${accountId} AND li."canonicalIngredientId" IS NOT NULL
          AND li."unitPrice" > 0
      ), newest AS (
        SELECT DISTINCT ON (cid) cid, px, u FROM l ORDER BY cid, d DESC
      ), agg AS (
        SELECT l.cid,
          COUNT(DISTINCT UPPER(REGEXP_REPLACE(l.vendor, '[^A-Za-z]', '', 'g')))::int AS vendors,
          -- The READER'S window, both ends. Not a 30-day offset from today:
          -- a range that ends in the past is a range somebody stepped back to,
          -- and an open upper bound would quietly hand them today's spend.
          COALESCE(SUM(l.ep) FILTER (WHERE l.d >= ${startDate} AND l.d <= ${endDate}), 0)::float
            AS spend30,
          -- A fixed 8 weeks: the catalogue's tie-break when the range is quiet.
          COALESCE(SUM(l.ep) FILTER (
            WHERE l.d >= DATE_TRUNC('week', ${today}::date) - MAKE_INTERVAL(weeks => ${WEEKS - 1})
          ), 0)::float AS spend_chart
        FROM l GROUP BY l.cid
      )
      SELECT ci.id, ci.name, ci.category, a.vendors,
             n.px::float AS last_price, n.u AS last_unit,
             (SELECT COUNT(*)::int FROM "RecipeIngredient" ri
               WHERE ri."canonicalIngredientId" = ci.id) AS recipes,
             a.spend30, a.spend_chart,
             (ci."costPerRecipeUnit" IS NOT NULL) AS costed,
             ci."costPerRecipeUnit"::float AS cost, ci."recipeUnit" AS recipe_unit
      FROM agg a
      JOIN "CanonicalIngredient" ci ON ci.id = a.cid
      LEFT JOIN newest n ON n.cid = a.cid
      -- Range spend first. The eight-week figure is the TIE-BREAK, because a
      -- quiet range (the default is one day) leaves most of this column at
      -- zero and a table ordered on a field of ties is a table in no order.
      ORDER BY a.spend30 DESC NULLS LAST, a.spend_chart DESC NULLS LAST`,
    /*
     * THE PLAIN TABS' MONEY, ONE LOAD. Invoice-line money for the last
     * `PLAIN_WEEKS` weeks by day, store, vendor and ingredient group; the
     * builder slices it into 30 days, the 30 before, 12 weeks, groups, stores
     * and vendors (query rules: the widest span once, sliced). Store-scoped
     * when the page is; otherwise every invoice on the account, including
     * ones the sync could not put on a store — the same rule the price move
     * follows. `ago` is counted from the price-move windows' business day, so
     * "last 30 days" here and the move's 30-day volume end on the same day.
     */
    prisma.$queryRaw<
      Array<{ ago: number; store: string | null; vendor: string; grp: string | null; matched: boolean; spend: number }>
    >`
      SELECT (${day}::date - i."invoiceDate")::int AS ago, s.name AS store, i."vendorName" AS vendor,
             ci.category AS grp, (li."canonicalIngredientId" IS NOT NULL) AS matched,
             SUM(li."extendedPrice")::float AS spend
      FROM "InvoiceLineItem" li
      JOIN "Invoice" i ON i.id = li."invoiceId"
      LEFT JOIN "Store" s ON s.id = i."storeId"
      LEFT JOIN "CanonicalIngredient" ci ON ci.id = li."canonicalIngredientId"
      WHERE i."accountId" = ${accountId}
        AND i."invoiceDate" > ${day}::date - ${PLAIN_WEEKS * 7}::int AND i."invoiceDate" <= ${day}::date
        AND (${storeId === null}::boolean OR i."storeId" = ANY(${storeIds}))
      GROUP BY 1, 2, 3, 4, 5`,
    prisma.$queryRaw<
      Array<{
        product: string
        vendor: string
        sku: string | null
        n: number
        spend: number
        sample: string
      }>
    >`
      SELECT li."productName" AS product, i."vendorName" AS vendor, li.sku AS sku,
             COUNT(*)::int AS n, SUM(li."extendedPrice")::float AS spend,
             -- ONE line id per group, so the inbox can act on the cluster.
             -- confirmSkuMatch takes a single lineItemId, reads its
             -- (vendor, sku, productName) and BACKFILLS every other line that
             -- matches, so one id per spelling is all a cluster needs; the
             -- newest is the one whose wording the alias should learn.
             (ARRAY_AGG(li.id ORDER BY i."invoiceDate" DESC NULLS LAST))[1] AS sample
      FROM "InvoiceLineItem" li JOIN "Invoice" i ON i.id = li."invoiceId"
      WHERE i."accountId" = ${accountId} AND li."canonicalIngredientId" IS NULL
      GROUP BY 1, 2, 3 ORDER BY 5 DESC`,
    prisma.$queryRaw<
      Array<{ id: string; name: string; category: string | null; spend: number }>
    >`
      SELECT ci.id, ci.name, ci.category, COALESCE(SUM(li."extendedPrice"), 0)::float AS spend
      FROM "CanonicalIngredient" ci
      LEFT JOIN "InvoiceLineItem" li ON li."canonicalIngredientId" = ci.id
      WHERE ci."accountId" = ${accountId}
        AND NOT EXISTS (
          SELECT 1 FROM "RecipeIngredient" ri WHERE ri."canonicalIngredientId" = ci.id
        )
      GROUP BY ci.id ORDER BY 4 DESC`,
    prisma.$queryRaw<
      Array<{ category: string; items: number; costed: number; spend30: number }>
    >`
      SELECT COALESCE(ci.category, 'Uncategorised') AS category,
             COUNT(DISTINCT ci.id)::int AS items,
             COUNT(DISTINCT ci.id) FILTER (WHERE ci."costPerRecipeUnit" IS NOT NULL)::int AS costed,
             COALESCE(SUM(li."extendedPrice") FILTER (
               WHERE i."invoiceDate" >= ${startDate} AND i."invoiceDate" <= ${endDate}
             ), 0)::float AS spend30
      FROM "CanonicalIngredient" ci
      LEFT JOIN "InvoiceLineItem" li ON li."canonicalIngredientId" = ci.id
      LEFT JOIN "Invoice" i ON i.id = li."invoiceId"
      WHERE ci."accountId" = ${accountId}
      GROUP BY 1 ORDER BY 4 DESC, 2 DESC`,
    ])
    const main: IngredientsMain = { lineCounts, catalogue, spendRows, unmatched, orphanRows, categories }
    return encodeSaved(main)
  })
  return decodeSaved<IngredientsMain>(saved)
}

/** The saved moves' name in its key. Bump with any change to their payload. */
export const INGREDIENTS_MOVES_LOAD = "ingredients-moves:v1"

/**
 * Every canonical ingredient's price move (`@/lib/counter/price-move`), for
 * the account or the page's stores, as of today's business day. Entries in
 * the order the move set holds them.
 */
export async function loadIngredientsMoves(input: {
  accountId: string
  /** The stores the moves are scoped to; null for every invoice on the account. */
  storeIds: string[] | null
  today: Date
}): Promise<Map<string, PriceMove>> {
  const { accountId, storeIds, today } = input
  const scope = stableKey({ s: storeIds === null ? "all" : [...storeIds].sort(), d: businessDay(today) })
  const saved = await savedAccountRead(`${INGREDIENTS_MOVES_LOAD}:${scope}`, accountId, async () => {
    const set = await loadPriceMovesUncached({ accountId, storeIds, asOf: today })
    return encodeSaved({ moves: [...set.moves] })
  })
  return new Map(decodeSaved<{ moves: Array<[string, PriceMove]> }>(saved).moves)
}

/** The saved modifier volumes' name in its key. Bump with any change to their rows. */
export const INGREDIENTS_MODIFIERS_LOAD = "ingredients-modifiers:v1"

export type ModifierVolumeRow = { name: string; sold: number; price: number | null; maps_to: string | null }

/** Modifier volumes over the range at these stores: the order feed, so saved under the range's version. */
export async function loadIngredientsModifiers(input: {
  accountId: string
  storeIds: string[]
  startDate: Date
  endDate: Date
}): Promise<ModifierVolumeRow[]> {
  const { accountId, storeIds, startDate, endDate } = input
  if (storeIds.length === 0) return []
  const saved = await savedRangeRead(
    INGREDIENTS_MODIFIERS_LOAD,
    { a: accountId, s: [...storeIds].sort(), r: [startDate.toISOString(), endDate.toISOString()] },
    savedSpan(startDate, endDate),
    async () => {
      const rows = await prisma.$queryRaw<
      Array<{ name: string; sold: number; price: number | null; maps_to: string | null }>
    >`
      SELECT s."name" AS name, SUM(s.quantity)::int AS sold,
             AVG(NULLIF(s.price, 0))::float AS price,
             MAX(r."itemName") AS maps_to
      FROM "OtterOrderSubItem" s
      JOIN "OtterOrderItem" oi ON oi.id = s."orderItemId"
      JOIN "OtterOrder" o ON o.id = oi."orderId"
      LEFT JOIN "OtterSubItemMapping" m
        ON m."otterSubItemName" = s."name" AND m."storeId" = o."storeId"
      LEFT JOIN "Recipe" r ON r.id = m."recipeId"
      WHERE o."storeId" = ANY(${storeIds})
        AND o."referenceTimeLocal" >= ${startDate}
        AND o."referenceTimeLocal" <= ${endDate}
      GROUP BY 1 ORDER BY 2 DESC LIMIT 40`
      return encodeSaved({ rows })
    },
  )
  return decodeSaved<{ rows: ModifierVolumeRow[] }>(saved).rows
}
