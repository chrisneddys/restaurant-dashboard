import { Prisma } from "@/generated/prisma/client"
import { loadShownUnits, type UnitOf } from "@/lib/counter/adapters/shown-units"
import { z } from "zod"
import { embed, toVectorLiteral } from "@/lib/chat/embeddings"
import { resolveStoreIds, storeIdsSchema, ymd } from "./_shared"
import type { ChatTool } from "./types"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"
import { idsCalled, itemNames, linePrice, PRICE_LINE_SELECT, PRICED_ITEM_SELECT, unitFor } from "./item-words"
import { unitWord } from "@/lib/counter/bill-units"

/**
 * Canonical-ingredient tools.
 *
 *   - getIngredientPrices: ILIKE substring lookup. High recall on common
 *     ingredients (american cheese, ground beef). Cheaper than embedding when the user
 *     uses the canonical's own name.
 *   - searchCanonicalIngredients: vector search. Use when phrasing might
 *     not match the canonical (vendor jargon like "fine grnd 73/27").
 *   - getIngredientPrice (singular, by id): detailed view of one canonical
 *     incl. the latest 3 invoice cross-checks.
 *   - getIngredientPriceHistory: time series of unit cost from
 *     InvoiceLineItem.
 *   - compareVendorPrices: vendor-by-vendor breakdown for one canonical.
 *   - listRecipesByIngredient: reverse lookup — which recipes use it.
 *   - listIngredientGaps: canonicals not seen on any invoice in the last
 *     90 days, used to surface dead-letter mappings.
 */

const PRICE_HISTORY_LOOKBACK_DAYS = 365
const GAPS_LOOKBACK_DAYS = 90

const pricesParams = z
  .object({
    query: z
      .string()
      .min(1)
      .describe("Case-insensitive substring match on the canonical ingredient name (e.g. 'american cheese', 'ground beef')."),
    storeIds: storeIdsSchema,
    limit: z.number().int().min(1).max(25).optional().default(10),
  })
  .strict()

/** Price and unit as the Ingredients page prints them: "$1.64 a bottle", never "$0.0033 a ml". */
function shownCost(
  c: { id: string; name: string; recipeUnit: string | null; defaultUnit: string; costPerRecipeUnit: number | null },
  unitOf: UnitOf,
): { unit: string; currentCost: number | null } {
  if (!c.recipeUnit) return { unit: c.defaultUnit, currentCost: c.costPerRecipeUnit ?? null }
  const shown = unitOf({ id: c.id, name: c.name, recipeUnit: c.recipeUnit })
  return { unit: shown.one, currentCost: c.costPerRecipeUnit === null ? null : c.costPerRecipeUnit * shown.per }
}

type IngredientPriceRow = {
  ingredient: string
  /** The vendor's own wording, when it differs. */
  invoiceName?: string
  /** The unit the app shows it in ("bottle", "lb"), else the ingredient's default unit. */
  unit: string
  /** Dollars per `unit`. Null when no cost has been derived yet. */
  currentCost: number | null
  costSource: "manual" | "invoice" | null
  /** Most recent linked invoice's invoice-date in `YYYY-MM-DD`, null if no invoice has linked. */
  lastInvoiceDate: string | null
  vendor: string | null
}

export const getIngredientPrices: ChatTool<typeof pricesParams, IngredientPriceRow[]> = {
  name: "getIngredientPrices",
  description:
    "Lookup current cost-per-unit for owner-scoped canonical ingredients, ranked by recency of the last linked invoice. Use this for 'what's the cost of american cheese?' / 'how much are we paying for potato rolls?' / 'what are we paying for ground beef?' style questions. Pair with searchCanonicalIngredients when the phrase may be jargon or when you need a canonical id. Names short and explicit; ILIKE-based matching, no embeddings.",
  parameters: pricesParams,
  async execute(args, ctx) {
    // storeIds is accepted for symmetry with the rest of the surface, but
    // canonical ingredients are owner-level (one per owner), not store-level —
    // the assert ensures the caller can't probe foreign-store scoping.
    await resolveStoreIds(ctx, args.storeIds)

    const unitsP = loadShownUnits(ctx.accountId, ctx.prisma)
    const read = (where: Prisma.CanonicalIngredientWhereInput) =>
      ctx.prisma.canonicalIngredient.findMany({
        where: { accountId: ctx.accountId, ...where },
        select: {
          id: true,
          name: true,
          defaultUnit: true,
          recipeUnit: true,
          costPerRecipeUnit: true,
          costSource: true,
        },
        orderBy: { name: "asc" },
        take: args.limit ?? 10,
      })
    let canonicals = await read({ name: { contains: args.query, mode: "insensitive" } })
    if (canonicals.length === 0) {
      // "Fries" is what the app calls it; the bill calls it "lamb potato fry".
      const called = await idsCalled(ctx, (n) => n.includes(args.query.trim().toLowerCase()))
      if (called.length > 0) canonicals = await read({ id: { in: called } })
    }

    if (canonicals.length === 0) return []

    // The newest linked invoice per ingredient, for all of them in ONE read
    // (it was a `findFirst` per ingredient, up to 25 round trips). `DISTINCT
    // ON` keeps the first row per ingredient in `invoiceDate DESC` order —
    // the same row the per-ingredient `findFirst` picked (Postgres DESC puts
    // a null date first, as Prisma's `desc` did).
    const ids = canonicals.map((c) => c.id)
    const unitOf = await unitsP
    const lastLines = await ctx.prisma.$queryRaw<
      Array<{ canonicalIngredientId: string; vendorName: string; invoiceDate: Date | null }>
    >(Prisma.sql`
      SELECT DISTINCT ON (li."canonicalIngredientId")
             li."canonicalIngredientId", i."vendorName", i."invoiceDate"
        FROM "InvoiceLineItem" li
        JOIN "Invoice" i ON i.id = li."invoiceId"
       WHERE li."canonicalIngredientId" IN (${Prisma.join(ids)})
         AND i."accountId" = ${ctx.accountId}
         AND i.status <> 'REJECTED'
       ORDER BY li."canonicalIngredientId", i."invoiceDate" DESC
    `)
    const lastById = new Map(lastLines.map((l) => [l.canonicalIngredientId, l]))

    const results: IngredientPriceRow[] = []
    for (const c of canonicals) {
      const lastLine = lastById.get(c.id)
      const source = c.costSource as IngredientPriceRow["costSource"]
      const { name, invoiceName } = itemNames(c.name)
      results.push({
        ingredient: name,
        ...(invoiceName ? { invoiceName } : {}),
        ...shownCost(c, unitOf),
        costSource: source === "manual" || source === "invoice" ? source : null,
        lastInvoiceDate: lastLine?.invoiceDate ? ymd(lastLine.invoiceDate) : null,
        vendor: lastLine?.vendorName ?? null,
      })
    }
    return results
  },
}

const searchParams = z
  .object({
    query: z
      .string()
      .min(1)
      .describe("Natural-language ingredient phrase, including vendor jargon (e.g. 'fine grnd 73/27', 'soft serve mix'). Vector search folds in per-store IngredientAlias rawNames."),
    limit: z.number().int().min(1).max(25).optional().default(10),
  })
  .strict()

type CanonicalIngredientSearchRow = {
  canonicalIngredientId: string
  name: string
  invoiceName?: string
  category: string | null
  /** Cosine similarity 0..1 — higher is more relevant. */
  score: number
}

export const searchCanonicalIngredients: ChatTool<typeof searchParams, CanonicalIngredientSearchRow[]> = {
  name: "searchCanonicalIngredients",
  description:
    "Vector search across the owner's canonical ingredients (with per-store aliases folded in). Use this when the user's phrasing uses vendor jargon or doesn't match the canonical's own name, and also before vendor comparison or reverse recipe lookup when you need a canonical id. Examples: 'fine grnd 73/27' -> 'ground beef fine grnd 73/27 creekstone', 'soft serve mix' -> 'soft serve vanilla mix'. Pair with getIngredientPrices / getIngredientPrice / getIngredientPriceHistory / compareVendorPrices / listRecipesByIngredient.",
  parameters: searchParams,
  async execute(args, ctx) {
    const vec = await embed(args.query, { feature: "chat-search", userId: ctx.ownerId })
    const lit = toVectorLiteral(vec)

    const rows = await ctx.prisma.$queryRawUnsafe<
      Array<{
        canonicalIngredientId: string
        name: string
        category: string | null
        score: number
      }>
    >(
      `SELECT e."canonicalIngredientId",
              e."name",
              e."category",
              (1 - (e.embedding <=> $1::vector))::float8 AS score
         FROM "CanonicalIngredientEmbedding" e
        WHERE e."accountId" = $2
        ORDER BY e.embedding <=> $1::vector
        LIMIT $3`,
      lit,
      ctx.accountId,
      args.limit ?? 10,
    )

    return rows.map((r) => ({
      canonicalIngredientId: r.canonicalIngredientId,
      ...itemNames(r.name),
      category: r.category,
      score: Number(r.score),
    }))
  },
}

const byIdParams = z
  .object({
    canonicalIngredientId: z
      .string()
      .min(1)
      .describe("The CanonicalIngredient id (cuid). Resolve via searchCanonicalIngredients or getIngredientPrices first."),
  })
  .strict()

type IngredientPriceCheckRow = {
  vendor: string
  /** As printed on the bill. */
  productName: string
  /** Dollars per the item's `unit`; null when the bill gives no size to convert by. */
  unitPrice: number | null
  /** What the bill itself charged, and per what. Only when it could not be converted. */
  billed?: { price: number; per: string }
  invoiceDate: string | null
}

/** A bill line's price in the shown unit, or what the bill said when it cannot be converted. */
function priceOnLine(
  l: Parameters<typeof linePrice>[0],
  c: Parameters<typeof linePrice>[1],
  unit: Parameters<typeof linePrice>[2],
): Pick<IngredientPriceCheckRow, "unitPrice" | "billed"> {
  const unitPrice = linePrice(l, c, unit)
  return unitPrice === null ? { unitPrice, billed: { price: l.unitPrice, per: unitWord(l.unit) || "each" } } : { unitPrice }
}

type IngredientPriceResult = {
  canonicalIngredientId: string
  name: string
  invoiceName?: string
  category: string | null
  unit: string
  defaultUnit: string
  /** Dollars per `unit`. */
  currentCost: number | null
  costSource: "manual" | "invoice" | null
  costLocked: boolean
  costUpdatedAt: string | null
  /** Latest 3 invoice lines linked to this canonical (most recent first). */
  recentInvoiceLines: IngredientPriceCheckRow[]
}

export const getIngredientPrice: ChatTool<typeof byIdParams, IngredientPriceResult | null> = {
  name: "getIngredientPrice",
  description:
    "Detailed price view for one canonical ingredient by id: current cost-per-recipe-unit, source (manual / invoice), and the latest 3 invoice lines linked to it as a cross-check. Use this after searchCanonicalIngredients has resolved a fuzzy phrase to a canonical id. Returns null when the id isn't owned by the caller.",
  parameters: byIdParams,
  async execute(args, ctx) {
    const c = await ctx.prisma.canonicalIngredient.findFirst({
      where: { id: args.canonicalIngredientId, accountId: ctx.accountId },
      select: {
        ...PRICED_ITEM_SELECT,
        category: true,
        defaultUnit: true,
        costPerRecipeUnit: true,
        costSource: true,
        costLocked: true,
        costUpdatedAt: true,
      },
    })
    if (!c) return null

    const recent = await ctx.prisma.invoiceLineItem.findMany({
      where: {
        canonicalIngredientId: c.id,
        invoice: { accountId: ctx.accountId, status: { not: "REJECTED" } },
      },
      orderBy: { invoice: { invoiceDate: "desc" } },
      take: 3,
      select: PRICE_LINE_SELECT,
    })
    const unitOf = await loadShownUnits(ctx.accountId, ctx.prisma)
    const unit = unitFor(c, unitOf)

    const source = c.costSource as IngredientPriceResult["costSource"]
    return {
      canonicalIngredientId: c.id,
      ...itemNames(c.name),
      category: c.category,
      ...shownCost(c, unitOf),
      defaultUnit: c.defaultUnit,
      costSource: source === "manual" || source === "invoice" ? source : null,
      costLocked: c.costLocked,
      costUpdatedAt: c.costUpdatedAt ? ymd(c.costUpdatedAt) : null,
      recentInvoiceLines: recent.map((l) => ({
        vendor: l.invoice.vendorName,
        productName: l.productName,
        ...priceOnLine(l, c, unit),
        invoiceDate: l.invoice.invoiceDate ? ymd(l.invoice.invoiceDate) : null,
      })),
    }
  },
}

const historyParams = z
  .object({
    canonicalIngredientId: z
      .string()
      .min(1)
      .describe("The CanonicalIngredient id (cuid)."),
    days: z
      .number()
      .int()
      .min(1)
      .max(PRICE_HISTORY_LOOKBACK_DAYS)
      .optional()
      .default(180)
      .describe("Lookback window in days. Defaults to 180."),
  })
  .strict()

type IngredientPriceHistoryRow = IngredientPriceCheckRow & {
  invoiceDate: string
  extendedPrice: number
}

type IngredientPriceHistoryResult = {
  canonicalIngredientId: string
  name: string
  invoiceName?: string
  /** What every `unitPrice` here is per: "sleeve", "bottle". Null when the item has no unit yet. */
  unit: string | null
  windowDays: number
  pointCount: number
  /** Bills whose price could not be put in `unit`. They are in no low, high or chart. */
  notConverted: number
  minUnitPrice: number | null
  maxUnitPrice: number | null
  /** Most recent invoice line in window — null when nothing matched. */
  latest: IngredientPriceHistoryRow | null
  /** All invoice lines in window, oldest first. */
  rows: IngredientPriceHistoryRow[]
}

export const getIngredientPriceHistory: ChatTool<typeof historyParams, IngredientPriceHistoryResult | null> = {
  name: "getIngredientPriceHistory",
  description:
    "Time series of unit-price observations for one canonical ingredient, sourced from invoice line items linked to it. Use this for 'when did the price of ground beef last change?' / 'has american cheese gone up?'. Returns null when the canonical isn't owned by the caller.",
  parameters: historyParams,
  async execute(args, ctx) {
    const c = await ctx.prisma.canonicalIngredient.findFirst({
      where: { id: args.canonicalIngredientId, accountId: ctx.accountId },
      select: PRICED_ITEM_SELECT,
    })
    if (!c) return null
    const unit = unitFor(c, await loadShownUnits(ctx.accountId, ctx.prisma))

    const days = args.days ?? 180
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    const lines = await ctx.prisma.invoiceLineItem.findMany({
      where: {
        canonicalIngredientId: c.id,
        invoice: {
          accountId: ctx.accountId,
          status: { not: "REJECTED" },
          invoiceDate: { gte: since },
        },
      },
      orderBy: { invoice: { invoiceDate: "asc" } },
      select: PRICE_LINE_SELECT,
    })

    const rows: IngredientPriceHistoryRow[] = lines
      .filter((l) => l.invoice.invoiceDate)
      .map((l) => ({
        invoiceDate: ymd(l.invoice.invoiceDate as Date),
        vendor: l.invoice.vendorName,
        productName: l.productName,
        ...priceOnLine(l, c, unit),
        extendedPrice: l.extendedPrice,
      }))

    const prices = rows.map((r) => r.unitPrice).filter((p): p is number => p !== null && p > 0)
    return {
      canonicalIngredientId: c.id,
      ...itemNames(c.name),
      unit: unit?.one ?? null,
      windowDays: days,
      pointCount: rows.length,
      notConverted: rows.filter((r) => r.unitPrice === null).length,
      minUnitPrice: prices.length > 0 ? Math.min(...prices) : null,
      maxUnitPrice: prices.length > 0 ? Math.max(...prices) : null,
      latest: rows[rows.length - 1] ?? null,
      rows,
    }
  },
}

const compareParams = z
  .object({
    canonicalIngredientId: z.string().min(1),
    days: z
      .number()
      .int()
      .min(1)
      .max(PRICE_HISTORY_LOOKBACK_DAYS)
      .optional()
      .default(180),
  })
  .strict()

type VendorPriceRow = {
  vendor: string
  /** Most recent unit price observed for this vendor. */
  latestUnitPrice: number
  latestInvoiceDate: string
  minUnitPrice: number
  avgUnitPrice: number
  lineCount: number
}

type CompareVendorPricesResult = {
  canonicalIngredientId: string
  name: string
  invoiceName?: string
  /** What every price here is per. Null when the item has no unit yet, so nothing can be compared. */
  unit: string | null
  windowDays: number
  /** Bills left out because their price could not be put in `unit`. */
  notConverted: number
  vendors: VendorPriceRow[]
  /** Vendor with the lowest latestUnitPrice. Null when no data. */
  cheapestVendor: string | null
}

export const compareVendorPrices: ChatTool<typeof compareParams, CompareVendorPricesResult | null> = {
  name: "compareVendorPrices",
  description:
    "Compares unit prices for one canonical ingredient across vendors, using invoice line items linked via either canonicalIngredientId or IngredientSkuMatch. Use this for 'which vendor is cheapest for cheddar?' / 'who has the best chicken price?'. Returns the latest, min, and avg unit price per vendor in the window.",
  parameters: compareParams,
  async execute(args, ctx) {
    const c = await ctx.prisma.canonicalIngredient.findFirst({
      where: { id: args.canonicalIngredientId, accountId: ctx.accountId },
      select: PRICED_ITEM_SELECT,
    })
    if (!c) return null
    const unit = unitFor(c, await loadShownUnits(ctx.accountId, ctx.prisma))

    const days = args.days ?? 180
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000)

    // Pull vendor·sku pairs from IngredientSkuMatch as a fallback path so
    // unmapped lines still get attributed when their (vendor, sku) is
    // confirmed.
    const skuMatches = await ctx.prisma.ingredientSkuMatch.findMany({
      where: { canonicalIngredientId: c.id, accountId: ctx.accountId },
      select: { vendorKey: true, sku: true },
    })
    // vendorKey is not a column on Invoice, so the SKU fallback widens to
    // "any invoice carrying one of these SKUs" and the vendor check happens
    // below in JS. Comparing the stored key against Invoice.vendorName
    // directly matched nothing once the key stopped being a raw spelling.
    const fallbackKeys = new Set(skuMatches.map((m) => `${m.vendorKey}::${m.sku}`))
    const fallbackSkus = [...new Set(skuMatches.map((m) => m.sku))]

    const rawLines = await ctx.prisma.invoiceLineItem.findMany({
      where: {
        OR: [
          { canonicalIngredientId: c.id },
          ...(fallbackSkus.length ? [{ sku: { in: fallbackSkus } }] : []),
        ],
        invoice: {
          accountId: ctx.accountId,
          status: { not: "REJECTED" },
          invoiceDate: { gte: since },
        },
      },
      orderBy: { invoice: { invoiceDate: "asc" } },
      select: { ...PRICE_LINE_SELECT, canonicalIngredientId: true },
    })

    const lines = rawLines.filter(
      (l) =>
        l.canonicalIngredientId === c.id ||
        (l.sku != null &&
          fallbackKeys.has(`${vendorMatchKey(l.invoice.vendorName)}::${l.sku}`))
    )

    type Bucket = {
      vendor: string
      prices: number[]
      latestUnitPrice: number
      latestDate: Date
      lineCount: number
    }
    const buckets = new Map<string, Bucket>()
    let notConverted = 0
    for (const l of lines) {
      if (!l.invoice.invoiceDate || l.unitPrice <= 0) continue
      const price = linePrice(l, c, unit)
      if (price === null) {
        notConverted += 1
        continue
      }
      const v = normalizeVendorName(l.invoice.vendorName)
      const cur = buckets.get(v) ?? {
        vendor: v,
        prices: [],
        latestUnitPrice: price,
        latestDate: l.invoice.invoiceDate,
        lineCount: 0,
      }
      cur.prices.push(price)
      cur.lineCount += 1
      if (l.invoice.invoiceDate >= cur.latestDate) {
        cur.latestUnitPrice = price
        cur.latestDate = l.invoice.invoiceDate
      }
      buckets.set(v, cur)
    }

    const vendors: VendorPriceRow[] = Array.from(buckets.values())
      .map((b) => ({
        vendor: b.vendor,
        latestUnitPrice: b.latestUnitPrice,
        latestInvoiceDate: ymd(b.latestDate),
        minUnitPrice: Math.min(...b.prices),
        avgUnitPrice:
          b.prices.reduce((s, p) => s + p, 0) / b.prices.length,
        lineCount: b.lineCount,
      }))
      .sort((a, b) => a.latestUnitPrice - b.latestUnitPrice)

    return {
      canonicalIngredientId: c.id,
      ...itemNames(c.name),
      unit: unit?.one ?? null,
      windowDays: days,
      notConverted,
      vendors,
      cheapestVendor: vendors[0]?.vendor ?? null,
    }
  },
}

const recipesByIngredientParams = z
  .object({
    canonicalIngredientId: z.string().min(1),
  })
  .strict()

type RecipesUsingIngredientRow = {
  recipeId: string
  itemName: string
  category: string
  isSellable: boolean
  /** Quantity of this canonical used in the recipe. */
  quantity: number
  unit: string
}

export const listRecipesByIngredient: ChatTool<typeof recipesByIngredientParams, RecipesUsingIngredientRow[]> = {
  name: "listRecipesByIngredient",
  description:
    "Reverse lookup: which of the owner's recipes use a given canonical ingredient. Use this for 'which recipes use cilantro?' / 'what menu items have cheddar?'. Resolve the canonical id first via searchCanonicalIngredients or getIngredientPrices.",
  parameters: recipesByIngredientParams,
  async execute(args, ctx) {
    const rows = await ctx.prisma.recipeIngredient.findMany({
      where: {
        canonicalIngredientId: args.canonicalIngredientId,
        recipe: { accountId: ctx.accountId },
      },
      select: {
        quantity: true,
        unit: true,
        recipe: {
          select: {
            id: true,
            itemName: true,
            category: true,
            isSellable: true,
          },
        },
      },
      orderBy: { recipe: { itemName: "asc" } },
    })

    return rows.map((r) => ({
      recipeId: r.recipe.id,
      itemName: r.recipe.itemName,
      category: r.recipe.category,
      isSellable: r.recipe.isSellable,
      quantity: r.quantity,
      unit: r.unit,
    }))
  },
}

const gapsParams = z.object({}).strict()

type IngredientGapRow = {
  canonicalIngredientId: string
  name: string
  invoiceName?: string
  category: string | null
  /** True when no IngredientSkuMatch exists for this canonical. */
  noSkuMatch: boolean
  /** True when no InvoiceLineItem has been linked in the last 90 days. */
  noRecentInvoiceLink: boolean
  /** Latest invoice date that linked to this canonical (any age), or null. */
  lastSeen: string | null
  /** True when this canonical appears on at least one Recipe (so the gap matters). */
  usedInRecipe: boolean
}

export const listIngredientGaps: ChatTool<typeof gapsParams, IngredientGapRow[]> = {
  name: "listIngredientGaps",
  description:
    "Lists canonical ingredients with mapping or invoice-data gaps: no IngredientSkuMatch rows AND/OR no recent (last 90 days) InvoiceLineItem link. Use this for 'which ingredients have I tagged but never see on invoices?' / 'show me unmapped canonicals'. Sorted with recipe-using gaps first.",
  parameters: gapsParams,
  async execute(_args, ctx) {
    const since = new Date(Date.now() - GAPS_LOOKBACK_DAYS * 24 * 60 * 60 * 1000)

    const canonicals = await ctx.prisma.canonicalIngredient.findMany({
      where: { accountId: ctx.accountId },
      select: {
        id: true,
        name: true,
        category: true,
        skuMatches: { select: { id: true }, take: 1 },
        recipeIngredients: { select: { id: true }, take: 1 },
        invoiceLineItems: {
          select: { invoice: { select: { invoiceDate: true } } },
          orderBy: { invoice: { invoiceDate: "desc" } },
          take: 1,
        },
      },
    })

    const recentLinks = await ctx.prisma.invoiceLineItem.findMany({
      where: {
        canonicalIngredient: { accountId: ctx.accountId },
        invoice: { invoiceDate: { gte: since }, accountId: ctx.accountId },
      },
      select: { canonicalIngredientId: true },
    })
    const recentLinked = new Set(
      recentLinks
        .map((r) => r.canonicalIngredientId)
        .filter((id): id is string => !!id),
    )

    const rows: IngredientGapRow[] = canonicals
      .map((c) => ({
        canonicalIngredientId: c.id,
        ...itemNames(c.name),
        category: c.category,
        noSkuMatch: c.skuMatches.length === 0,
        noRecentInvoiceLink: !recentLinked.has(c.id),
        lastSeen:
          c.invoiceLineItems[0]?.invoice.invoiceDate
            ? ymd(c.invoiceLineItems[0].invoice.invoiceDate as Date)
            : null,
        usedInRecipe: c.recipeIngredients.length > 0,
      }))
      .filter((r) => r.noSkuMatch || r.noRecentInvoiceLink)
      .sort((a, b) => {
        if (a.usedInRecipe !== b.usedInRecipe) return a.usedInRecipe ? -1 : 1
        return a.name.localeCompare(b.name)
      })

    return rows
  },
}
