import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { cached, stableKey } from "@/lib/cache/cached"
import { savedAccountRead } from "@/lib/cache/saved-account-read"
import { INVENTORY_TTL, inventoryVersion } from "@/lib/cache/closed-range"
import { savedRangeRead, savedSpan } from "@/lib/counter/adapters/saved-range-read"
import { decodeSaved, encodeSaved } from "@/lib/counter/adapters/ingredient-saved-json"
import { businessDay } from "@/lib/counter/business-date"
import { counterToday } from "@/lib/counter/today"
import { loadPriceMovesUncached, movePctOf } from "@/lib/counter/price-move"
import { batchRecipeCosts } from "@/lib/recipe-cost"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { deliveryMisread } from "@/lib/inventory/usage-math"

/**
 * One ingredient's page (`adapters/ingredient.ts`): its reads, shared within a
 * request and saved across requests.
 *
 * ## The shape before
 *
 * The page read the ingredient's row twice in a row (once for the masthead's
 * name, once at the top of the loader), then ran its wave, then one more query
 * that waited for the wave: the sold volume needed the recipe ids the
 * recipe-line read returned. And on every view it costed EVERY recipe on the
 * account (`batchRecipeCosts`: the one-second `Recipe.findMany`) to print the
 * line cost of the few recipes that use this ingredient.
 *
 * ## The shape now
 *
 * - The row is one read per request (`readIngredientRow`, React `cache()`),
 *   shared by `getIngredientName` and the loader, and saved.
 * - The sold volume reads its recipe ids in SQL (a subquery on
 *   `RecipeIngredient`, the same rows the recipe-line read returns), so it
 *   runs in the wave instead of after it.
 * - Everything is saved, split by the version each part may be keyed on:
 *
 * | payload                     | tables                                   | version                       |
 * |-----------------------------|------------------------------------------|-------------------------------|
 * | row                         | CanonicalIngredient                      | global generation             |
 * | catalog (per LA day)        | InvoiceLineItem, Invoice,                | global generation             |
 * |                             | IngredientSkuMatch, RecipeIngredient,    |                               |
 * |                             | Recipe, CanonicalIngredient (+ the       |                               |
 * |                             | canonical costs, already saved the same  |                               |
 * |                             | way), IngredientAlias, Store             |                               |
 * | figures (day, stores, range)| InvoiceLineItem, Invoice,                | global generation             |
 * |                             | CanonicalIngredient, IngredientSkuMatch, |                               |
 * |                             | RecipeIngredient                         |                               |
 * | sold (stores, range)        | OtterItemMapping, OtterOrderItem,        | the range's version (global   |
 * |                             | OtterOrder, RecipeIngredient             | generation + day counters)    |
 * | count lines                 | StockCountLine, StockCount, Store        | the inventory version         |
 *
 * Every writer of the global-generation tables writes through the hooked
 * Prisma client outside `withScopedWrites` (the table of them is in
 * `canonical-cost-batch.ts`; recipes and their lines are the recipe actions,
 * mappings the mapping actions), so a write moves the generation and the next
 * view loads again. That includes every edit this page makes: the cost panel's
 * `saveIngredientCost` is a `canonicalIngredient.update`. The order feed is
 * written by the hourly sync, scoped, which bumps exactly the days it wrote:
 * hence `savedRangeRead` for the sold volume. Count lines are inventory
 * models, which bump the inventory counter (`INVENTORY_MODELS`).
 *
 * The price move is read uncached inside the figures payload, which is saved
 * under the same generation `loadPriceMoves` would save it under: a saved
 * move for this one ingredient would only ever be read by this payload's own
 * miss.
 *
 * Every payload is keyed by the account; the figures and sold payloads by the
 * store set too. Payloads go through `ingredient-saved-json` so Dates and
 * non-finite numbers come back as they went in.
 */

/* -- the row ------------------------------------------------------------ */

/** The saved row's name in its key. Bump with any change to the select. */
export const INGREDIENT_ROW_LOAD = "ingredient-row:v1"

const ROW_SELECT = {
  id: true,
  name: true,
  recipeUnit: true,
  category: true,
  costPerRecipeUnit: true,
  costSource: true,
  costLocked: true,
  // The pack is the CS -> recipe-unit factor `convertDelivered` needs.
  // Without it every case-billed delivery is dropped from the total under
  // the deliveries table — see that function's docblock in
  // `@/lib/inventory/usage-math`, which measures what omitting it cost the
  // inventory walk.
  caseUnit: true,
  recipeUnitsPerCase: true,
  innerPackUnit: true,
  innerPacksPerCase: true,
} as const

export interface IngredientRow {
  id: string
  name: string
  recipeUnit: string | null
  category: string | null
  costPerRecipeUnit: number | null
  costSource: string | null
  costLocked: boolean
  caseUnit: string | null
  recipeUnitsPerCase: number | null
  innerPackUnit: string | null
  innerPacksPerCase: number | null
}

/**
 * The ingredient's row, or null when it is not this account's — one read per
 * request, whoever asks first (the masthead's name or the loader).
 */
export const readIngredientRow = cache(
  async (accountId: string, ingredientId: string): Promise<IngredientRow | null> => {
    const saved = await savedAccountRead(`${INGREDIENT_ROW_LOAD}:${ingredientId}`, accountId, async () =>
      encodeSaved({
        row: await prisma.canonicalIngredient.findFirst({
          where: { id: ingredientId, accountId },
          select: ROW_SELECT,
        }),
      }),
    )
    return decodeSaved<{ row: IngredientRow | null }>(saved).row
  },
)

/* -- the catalog: account-wide, by LA day -------------------------------- */

/** Weeks of price history the chart draws. */
export const WEEKS = 8

/**
 * Deliveries on the list, newest first.
 *
 * The total under the table is Σ over exactly these rows and says so, so the
 * limit is a display choice rather than a window the figure is a claim about —
 * there is no range here that a reader could mistake for the date control's.
 */
export const DELIVERIES = 8

/** The saved catalog's name in its key. Bump with any change to `IngredientCatalog`. */
export const INGREDIENT_CATALOG_LOAD = "ingredient-catalog:v2"

export interface SkuRow {
  vendor: string
  sku: string | null
  product: string
  lines: number
  packSize: number | null
  unitSize: number | null
  unitSizeUom: string | null
  lastPrice: number | null
  lineUnit: string | null
  confirmed: boolean
  conversion: number | null
  fromUnit: string | null
  toUnit: string | null
  /** The newest `Invoice.invoiceDate` any line under this (vendor, SKU) carries. */
  lastSeen: Date | null
}

/** One invoice line, as an arrival rather than as a price. */
export interface DeliveryLineRow {
  id: string
  date: Date
  vendor: string
  quantity: number
  unit: string | null
  value: number
  /** The bill's own arithmetic disproves the weight, so no total counts it. */
  misread?: boolean
}

/** A recipe line on this ingredient, before the range's sold volume joins it. */
export interface UseLine {
  recipeId: string
  recipe: string
  quantity: number
  unit: string
  lineCost: number | null
}

export interface IngredientCatalog {
  /** Distinct NORMALIZED vendor names across the (vendor, SKU) lines. */
  vendors: number
  skus: SkuRow[]
  weekly: Array<{ week: string; vendor: string; price: number }>
  /** In the order the recipe-line read returned them; the loader sorts by sold. */
  uses: UseLine[]
  deliveries: DeliveryLineRow[]
}

interface SkuLineRow {
  vendor: string
  sku: string | null
  product: string
  n: number
  pack: number | null
  unit_size: number | null
  uom: string | null
  last_px: number | null
  line_unit: string | null
  last_seen: Date | null
}

async function readCatalog(accountId: string, ingredientId: string, asOf: Date): Promise<IngredientCatalog> {
  const [lines, weekly, skuMatches, recipeUses, costs, deliveries] = await Promise.all([
    prisma.$queryRaw<SkuLineRow[]>`
        SELECT i."vendorName" AS vendor, li.sku AS sku,
               (ARRAY_AGG(li."productName" ORDER BY i."invoiceDate" DESC))[1] AS product,
               COUNT(*)::int AS n,
               MAX(li."packSize")::int AS pack, MAX(li."unitSize")::float AS unit_size,
               MAX(li."unitSizeUom") AS uom,
               (ARRAY_AGG(li."unitPrice" ORDER BY i."invoiceDate" DESC))[1]::float AS last_px,
               MAX(li.unit) AS line_unit,
               -- Which of these codes is still a code you buy under. NULL when
               -- every line under it is undated, which is not the same finding
               -- as "long ago" and is not rendered as one.
               MAX(i."invoiceDate") AS last_seen
        FROM "InvoiceLineItem" li JOIN "Invoice" i ON i.id = li."invoiceId"
        WHERE li."canonicalIngredientId" = ${ingredientId} AND i."accountId" = ${accountId}
        GROUP BY 1, 2 ORDER BY 4 DESC`,
    prisma.$queryRaw<Array<{ wk: Date; vendor: string; px: number }>>`
        SELECT DATE_TRUNC('week', i."invoiceDate")::date AS wk, i."vendorName" AS vendor,
               (PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY li."unitPrice"))::float AS px
        FROM "InvoiceLineItem" li JOIN "Invoice" i ON i.id = li."invoiceId"
        WHERE li."canonicalIngredientId" = ${ingredientId} AND i."accountId" = ${accountId}
          AND li."unitPrice" > 0
          AND i."invoiceDate" >= DATE_TRUNC('week', ${asOf}::date) - MAKE_INTERVAL(weeks => ${WEEKS - 1})
        GROUP BY 1, 2 ORDER BY 1`,
    // The account boundary through the ingredient. The page only reads an
    // ingredient whose row is this account's, so this narrows nothing there;
    // it keeps a payload saved under this account to this account's rows.
    prisma.ingredientSkuMatch.findMany({
      where: { canonicalIngredientId: ingredientId, canonicalIngredient: { accountId } },
      select: {
        vendorName: true,
        sku: true,
        conversionFactor: true,
        fromUnit: true,
        toUnit: true,
        confirmedAt: true,
      },
    }),
    prisma.recipeIngredient.findMany({
      where: { canonicalIngredientId: ingredientId, canonicalIngredient: { accountId } },
      select: { quantity: true, unit: true, recipe: { select: { id: true, itemName: true } } },
    }),
    // Every recipe on the account, costed by the one walk, to read the line
    // cost of the few that use this ingredient. The walk's answer for one
    // recipe can depend on any other (a cycle anywhere in its tree leaves it
    // out), so it is not narrowed here; it is saved, folded to those lines.
    batchRecipeCosts(accountId),
    // THE ARRIVALS. Not scoped to the reader's range on purpose: "when did
    // this last turn up" is the question a range cannot be allowed to answer
    // "never" to just because the reader stepped the control back a week.
    // The rows are the newest `DELIVERIES` of them and the section's total is
    // Σ over exactly those, which is what its copy claims.
    //
    // No `isReturn` filter. A credit memo's quantity is stored with its
    // natural negative sign (schema comment on `Invoice.isReturn`), so
    // leaving it in nets it out of the total rather than overstating what
    // arrived; it shows on the list as a negative row, and the note names it.
    prisma.$queryRaw<Array<{ id: string; d: Date; vendor: string; qty: number; unit: string | null; price: number; ext: number; status: string }>>`
        SELECT li.id AS id, i.status::text AS status, li."unitPrice"::float AS price, i."invoiceDate" AS d, i."vendorName" AS vendor,
               li.quantity::float AS qty, li.unit AS unit,
               li."extendedPrice"::float AS ext
        FROM "InvoiceLineItem" li JOIN "Invoice" i ON i.id = li."invoiceId"
        WHERE li."canonicalIngredientId" = ${ingredientId} AND i."accountId" = ${accountId}
          AND i."invoiceDate" IS NOT NULL AND i.status <> 'REJECTED'
        ORDER BY i."invoiceDate" DESC, li.id DESC
        LIMIT ${DELIVERIES}`,
  ])

  // The learned match, keyed the way the matcher keys it, so a row stored
  // against "Sysco" is found by a line that says "Sysco Los Angeles, Inc.".
  const matchKey = (vendor: string, sku: string | null) =>
    `${normalizeVendorName(vendor).toLowerCase()} ${(sku ?? "").toUpperCase()}`
  const learned = new Map(skuMatches.map((m) => [matchKey(m.vendorName, m.sku), m]))

  const costOf = (recipeId: string): number | null => {
    const walked = costs.get(recipeId)
    const line = walked?.lines.find((l) => l.refId === ingredientId)
    return line && !line.missingCost ? line.lineCost : null
  }

  return {
    vendors: new Set(lines.map((l) => normalizeVendorName(l.vendor))).size,
    skus: foldSkus(lines, learned, matchKey),
    // Weekly medians, normalized vendor, oldest first — the chart's series.
    // The move is NOT read off it: it is `loadPriceMoves`, normalised per
    // recipe unit, so this page prints the figure the catalogue and COGS print.
    weekly: weekly.map((w) => ({
      week: w.wk.toISOString().slice(0, 10),
      vendor: normalizeVendorName(w.vendor),
      price: w.px,
    })),
    uses: recipeUses.map((r) => ({
      recipeId: r.recipe.id,
      recipe: r.recipe.itemName,
      quantity: r.quantity,
      unit: r.unit,
      lineCost: costOf(r.recipe.id),
    })),
    deliveries: deliveries.map((l) => ({
      id: l.id,
      date: l.d,
      vendor: normalizeVendorName(l.vendor),
      quantity: l.qty,
      unit: l.unit,
      value: l.ext,
      misread: deliveryMisread({ quantity: l.qty, unit: l.unit, unitPrice: l.price, extendedPrice: l.ext }, l.status),
    })),
  }
}

/**
 * The account-wide half of the page, by LA business day (the price chart's
 * eight weeks end on it). One per request: `getIngredientName` starts it, so
 * the slowest read on the page (the costing walk, on a miss) overlaps the
 * masthead's own read instead of following it, and the loader picks up the
 * same promise.
 */
const catalogThisRequest = cache(
  async (accountId: string, ingredientId: string, day: string): Promise<IngredientCatalog> => {
    const asOf = new Date(`${day}T00:00:00.000Z`)
    const saved = await savedAccountRead(`${INGREDIENT_CATALOG_LOAD}:${ingredientId}:${day}`, accountId, async () =>
      encodeSaved(await readCatalog(accountId, ingredientId, asOf)),
    )
    return decodeSaved<IngredientCatalog>(saved)
  },
)

export function loadIngredientCatalog(accountId: string, ingredientId: string, today: Date): Promise<IngredientCatalog> {
  return catalogThisRequest(accountId, ingredientId, businessDay(today))
}

/**
 * Start the catalog read without waiting for it. Called by `getIngredientName`,
 * which runs before the page has the sections' input; `counterToday()` is the
 * day the page hands the loader. A failure here is the loader's to report, so
 * the started promise's rejection is swallowed on this branch only.
 */
export function prefetchIngredientCatalog(accountId: string, ingredientId: string): void {
  loadIngredientCatalog(accountId, ingredientId, counterToday()).catch(() => {})
}

/**
 * One row per (vendor, SKU) — after the vendor name is normalized, not before.
 *
 * The SQL groups on the raw `vendorName`, so `Premier Meats & Crystal Bay` and
 * `Premier Meats` come back as two rows carrying the SAME part number,
 * `0014046-01`. They are one supplier billing one product under two spellings,
 * and rendering them as two rows says this ingredient has two sources when it
 * has one. (React noticed before a reader would: both rows keyed to the same
 * normalized vendor and SKU, which is the collision that exposed this.)
 *
 * Folding is the fourth page this same vendor-identity fact has surfaced on,
 * and the first where it changes a row COUNT rather than a total. Lines add;
 * the newest price and product name win, because the fold is ordered by the
 * SQL's own `invoiceDate DESC` aggregation and the first row seen is the most
 * recent. Pack shape takes the largest seen — catch-weight cases genuinely
 * vary delivery to delivery, so a single figure there is indicative, not exact.
 *
 * `lastSeen` takes the LATER of the two, for the same reason the lines add: a
 * supplier who billed this part number last week under one spelling and
 * eighteen months ago under another has been buying it for eighteen months and
 * bought it last week. Taking the earlier date would age the row the fold just
 * merged into and mark a current SKU as history.
 */
function foldSkus(
  lines: ReadonlyArray<SkuLineRow>,
  learned: Map<string, { confirmedAt: Date | null; conversionFactor: number; fromUnit: string | null; toUnit: string | null }>,
  matchKey: (vendor: string, sku: string | null) => string,
): SkuRow[] {
  const out = new Map<string, SkuRow>()
  for (const l of lines) {
    const vendor = normalizeVendorName(l.vendor)
    const key = `${vendor}\u0000${(l.sku ?? "").toUpperCase()}`
    const seen = out.get(key)
    if (seen) {
      seen.lines += l.n
      seen.packSize = Math.max(seen.packSize ?? 0, l.pack ?? 0) || null
      seen.unitSize = Math.max(seen.unitSize ?? 0, l.unit_size ?? 0) || null
      seen.lastSeen =
        seen.lastSeen === null || (l.last_seen !== null && l.last_seen > seen.lastSeen)
          ? l.last_seen
          : seen.lastSeen
      continue
    }
    const m = learned.get(matchKey(l.vendor, l.sku))
    out.set(key, {
      vendor,
      sku: l.sku,
      product: l.product,
      lines: l.n,
      packSize: l.pack,
      unitSize: l.unit_size,
      unitSizeUom: l.uom,
      lastPrice: l.last_px,
      lineUnit: l.line_unit,
      confirmed: m?.confirmedAt != null,
      conversion: m?.conversionFactor ?? null,
      fromUnit: m?.fromUnit ?? null,
      toUnit: m?.toUnit ?? null,
      lastSeen: l.last_seen,
    })
  }
  return [...out.values()].sort((a, b) => b.lines - a.lines)
}

/* -- the figures: day, store set, range ---------------------------------- */

/** The saved figures' name in its key. Bump with any change to `IngredientFigures`. */
export const INGREDIENT_FIGURES_LOAD = "ingredient-figures:v1"

export interface IngredientFigures {
  /** Percent, latest vs trailing 120-day median — `@/lib/counter/price-move`. */
  move: number | null
  /** Latest − baseline, per recipe unit, from the same function. */
  perUnitMove: number | null
  /** This ingredient's invoice spend over the range, and the account's. Null when the query returned no row. */
  spend: { mine: number; all: number } | null
}

export async function loadIngredientFigures(input: {
  accountId: string
  ingredientId: string
  /** The stores the move is scoped to; null for every invoice on the account. */
  storeIds: string[] | null
  today: Date
  startDate: Date
  endDate: Date
}): Promise<IngredientFigures> {
  const { accountId, ingredientId, storeIds, today, startDate, endDate } = input
  const scope = stableKey({
    i: ingredientId,
    d: businessDay(today),
    s: storeIds === null ? "all" : [...storeIds].sort(),
    r: [startDate.toISOString(), endDate.toISOString()],
  })
  const saved = await savedAccountRead(`${INGREDIENT_FIGURES_LOAD}:${scope}`, accountId, async () => {
    const [spend, priceMoves] = await Promise.all([
      prisma.$queryRaw<Array<{ mine: number; all: number }>>`
        SELECT COALESCE(SUM(li."extendedPrice") FILTER (
                 WHERE li."canonicalIngredientId" = ${ingredientId}), 0)::float AS mine,
               COALESCE(SUM(li."extendedPrice"), 0)::float AS all
        FROM "InvoiceLineItem" li JOIN "Invoice" i ON i.id = li."invoiceId"
        WHERE i."accountId" = ${accountId} AND i.status <> 'REJECTED'
          AND i."invoiceDate" >= ${startDate} AND i."invoiceDate" <= ${endDate}`,
      // The move: the one definition the list, COGS and the Prices page read.
      loadPriceMovesUncached({ accountId, storeIds, asOf: today, ingredientIds: [ingredientId] }),
    ])
    const priced = priceMoves.moves.get(ingredientId)
    const figures: IngredientFigures = {
      move: movePctOf(priced),
      perUnitMove: priced && !priced.held ? priced.latest - priced.baseline : null,
      spend: spend[0] ?? null,
    }
    return encodeSaved(figures)
  })
  return decodeSaved<IngredientFigures>(saved)
}

/* -- sold: the order feed, by range -------------------------------------- */

/** The saved sold volume's name in its key. Bump with any change to its rows. */
export const INGREDIENT_SOLD_LOAD = "ingredient-sold:v1"

/**
 * Units sold per recipe that uses this ingredient, over the range, at these
 * stores. The recipe ids come from `RecipeIngredient` in SQL — the same rows
 * the catalog's recipe-line read returns — so this does not wait for it.
 */
export async function loadIngredientSold(input: {
  accountId: string
  ingredientId: string
  storeIds: string[]
  startDate: Date
  endDate: Date
}): Promise<Array<{ rid: string; qty: number }>> {
  const { accountId, ingredientId, storeIds, startDate, endDate } = input
  if (storeIds.length === 0) return []
  const saved = await savedRangeRead(
    INGREDIENT_SOLD_LOAD,
    {
      a: accountId,
      i: ingredientId,
      s: [...storeIds].sort(),
      r: [startDate.toISOString(), endDate.toISOString()],
    },
    savedSpan(startDate, endDate),
    async () => {
      const rows = await prisma.$queryRaw<Array<{ rid: string; qty: number }>>`
          SELECT m."recipeId" AS rid, SUM(oi.quantity)::int AS qty
          FROM "OtterItemMapping" m
          JOIN "OtterOrderItem" oi ON oi.name = m."otterItemName"
          JOIN "OtterOrder" o ON o.id = oi."orderId"
            -- A mapping is per store: (storeId, otterItemName) is its key. Without
            -- this a line counted once per store that maps the same POS name.
            AND o."storeId" = m."storeId"
          WHERE m."recipeId" IN (
                  SELECT ri."recipeId" FROM "RecipeIngredient" ri
                  WHERE ri."canonicalIngredientId" = ${ingredientId}
                )
            AND o."storeId" = ANY(${storeIds})
            AND o."referenceTimeLocal" >= ${startDate}
            AND o."referenceTimeLocal" <= ${endDate}
          GROUP BY 1`
      return encodeSaved({ rows })
    },
  )
  return decodeSaved<{ rows: Array<{ rid: string; qty: number }> }>(saved).rows
}

/* -- count lines: the inventory version ---------------------------------- */

/** The saved count lines' name in its key. Bump with any change to `IngredientCounts`. */
export const INGREDIENT_COUNTS_LOAD = "ingredient-counts:v1"

export interface IngredientCounts {
  /** Count lines for this ingredient. */
  onHand: number
  /** Count lines on the whole account. */
  all: number
}

export async function loadIngredientCounts(accountId: string, ingredientId: string): Promise<IngredientCounts> {
  const read = async (): Promise<IngredientCounts> => {
    const [onHand, all] = await Promise.all([
      prisma.stockCountLine.count({
        where: { canonicalIngredientId: ingredientId, canonicalIngredient: { accountId } },
      }),
      prisma.stockCountLine.count({ where: { stockCount: { store: { accountId } } } }),
    ])
    return { onHand, all }
  }
  let version: string | null
  try {
    version = await inventoryVersion()
  } catch (err) {
    console.error("[cache] inventory version read failed", err)
    version = null
  }
  if (version === null) return read()
  return cached(`counter:${INGREDIENT_COUNTS_LOAD}:${accountId}:${ingredientId}:${version}`, INVENTORY_TTL, [], read)
}
