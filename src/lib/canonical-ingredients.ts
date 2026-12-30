import { INVOICE_LINE_ORDER } from "@/lib/invoice-line-order"
import { conversionForLine, SKU_CONVERSION_SELECT } from "@/lib/sku-conversion"
import type { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"
import { deriveCostFromLineItem } from "@/lib/ingredient-cost"
import {
  COST_HISTORY_WINDOW,
  selectNonSpikeCostIndex,
} from "@/lib/invoice-line-shape"
import { isLinePriceable, PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"
import { canonicalizeUnit } from "@/lib/unit-conversion"
import { logger } from "@/lib/logger"
import { typedPriceDay } from "@/lib/typed-price"
import { linkLineItems, type LineLink } from "@/lib/ingredient-matching"

/**
 * Normalize an invoice-line unit into the canonical token we want stored on
 * IngredientSkuMatch / CanonicalIngredient. Falls back to a trimmed, lowercased
 * version of the raw string when we don't have a synonym — keeps round-trip
 * fidelity while protecting downstream conversion from R365's "OZ-wt" / "OZ-fl"
 * style tokens.
 */
function normalizeUnitToken(raw: string | null | undefined): string {
  if (!raw) return "unit"
  const canon = canonicalizeUnit(raw)
  if (canon) return canon
  return raw.trim().toLowerCase() || "unit"
}

/** Rough lowercase + collapse-whitespace + strip-trailing-parens normalizer. */
function normalizeProductName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\s*\([^)]*\)\s*$/g, "")
    .trim()
}

type SeedResult = {
  canonicalsCreated: number
  aliasesCreated: number
  skuMatchesCreated: number
  skipped: number
}

/** Line items scanned per page — bounds memory on accounts with large
 *  invoice backlogs (the old single findMany loaded every unlinked row). */
const SEED_SCAN_BATCH = 500

/**
 * Walk every unlinked InvoiceLineItem for this owner and give each one a
 * canonical ingredient. Identity precedence:
 *
 *   1. (normalizedVendor, sku) → existing IngredientSkuMatch          (preferred; survives name variants)
 *   2. (normalizedVendor, sku) seen on another line in this pass     (same SKU, no match yet; reuse the canonical we picked)
 *   3. productName → existing CanonicalIngredient by normalized name  (legacy; last resort)
 *   4. create a new canonical
 *
 * When we create or find a canonical for a SKU-carrying line, we also upsert
 * an IngredientSkuMatch so subsequent invoices with the same (vendor, sku)
 * auto-link without any manual review.
 *
 * Lines without a SKU keep the existing per-store IngredientAlias fallback.
 */
export async function seedCanonicalIngredientsFromInvoices(
  ownerId: string,
  accountId: string
): Promise<SeedResult> {
  const existingSkuMatches = await prisma.ingredientSkuMatch.findMany({
    where: { accountId },
    select: { vendorKey: true, sku: true, canonicalIngredientId: true },
  })
  const skuIndex = new Map<string, string>(
    existingSkuMatches.map((m) => [`${m.vendorKey}::${m.sku}`, m.canonicalIngredientId])
  )

  const existingAliases = await prisma.ingredientAlias.findMany({
    where: { store: { accountId } },
    select: { storeId: true, rawName: true },
  })
  const seenAlias = new Set(
    existingAliases.map((a) => `${a.storeId}::${a.rawName.toLowerCase()}`)
  )

  const existingCanonicals = await prisma.canonicalIngredient.findMany({
    where: { accountId },
    select: { id: true, name: true },
  })
  const canonicalByName = new Map(
    existingCanonicals.map((c) => [c.name.toLowerCase(), c.id])
  )

  let canonicalsCreated = 0
  let aliasesCreated = 0
  let skuMatchesCreated = 0
  let skipped = 0

  // Seek-paginated scan (id > lastId), NOT prisma cursor/skip: the loop sets
  // canonicalIngredientId on rows it has already scanned, and a cursor row
  // that no longer matches the filter would make skip:1 drop a valid row.
  // The dedup indexes above persist across batches.
  let lastId: string | undefined
  while (true) {
    const lineItems = await prisma.invoiceLineItem.findMany({
      where: {
        invoice: { accountId },
        canonicalIngredientId: null,
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      orderBy: { id: "asc" },
      take: SEED_SCAN_BATCH,
      select: {
        id: true,
        sku: true,
        productName: true,
        unit: true,
        category: true,
        invoice: { select: { vendorName: true, storeId: true } },
      },
    })
    if (lineItems.length === 0) break
    lastId = lineItems[lineItems.length - 1].id
    // This batch's line links, written in one statement at the end of the batch.
    const links: LineLink[] = []

    for (const li of lineItems) {
      const vendor = normalizeVendorName(li.invoice.vendorName)
      const vendorKey = vendorMatchKey(li.invoice.vendorName)
      const skuKey = li.sku ? `${vendorKey}::${li.sku}` : null
      const canonicalName = normalizeProductName(li.productName)
      const now = new Date()

      // Path A: SKU-carrying line — identity is (vendor, sku).
      if (skuKey && li.sku) {
        let canonicalId = skuIndex.get(skuKey)
        if (!canonicalId) {
          // First time seeing this SKU — try name reuse, else create.
          canonicalId = canonicalByName.get(canonicalName)
          if (!canonicalId) {
            const created = await prisma.canonicalIngredient.create({
              data: {
                ownerId,
                accountId,
                name: canonicalName,
                defaultUnit: normalizeUnitToken(li.unit),
                category: li.category ?? null,
              },
            })
            canonicalId = created.id
            canonicalByName.set(canonicalName, canonicalId)
            canonicalsCreated++
          }
          const normalizedUnit = normalizeUnitToken(li.unit)
          // The account key: (accountId, vendorKey, sku) is the tenancy
          // identity; another owner of the account may have taught this SKU.
          await prisma.ingredientSkuMatch.upsert({
            where: {
              accountId_vendorKey_sku: { accountId, vendorKey, sku: li.sku },
            },
            update: { canonicalIngredientId: canonicalId, vendorName: vendor, confirmedAt: now },
            create: {
              ownerId,
              accountId,
              vendorName: vendor,
              vendorKey,
              sku: li.sku,
              canonicalIngredientId: canonicalId,
              conversionFactor: 1,
              fromUnit: normalizedUnit,
              toUnit: normalizedUnit,
              confirmedBy: ownerId,
            },
          })
          skuIndex.set(skuKey, canonicalId)
          skuMatchesCreated++
        }

        links.push({ id: li.id, canonicalIngredientId: canonicalId, matchSource: "sku" })
        continue
      }

      // Path B: no SKU — per-store alias by raw productName.
      if (!li.invoice.storeId) {
        skipped++
        continue
      }
      const aliasKey = `${li.invoice.storeId}::${li.productName.toLowerCase()}`
      if (seenAlias.has(aliasKey)) {
        skipped++
        continue
      }

      const normalizedUnit = normalizeUnitToken(li.unit)
      let canonicalId = canonicalByName.get(canonicalName)
      if (!canonicalId) {
        const created = await prisma.canonicalIngredient.create({
          data: {
            ownerId,
            accountId,
            name: canonicalName,
            defaultUnit: normalizedUnit,
            category: li.category ?? null,
          },
        })
        canonicalId = created.id
        canonicalByName.set(canonicalName, canonicalId)
        canonicalsCreated++
      }

      await prisma.ingredientAlias.create({
        data: {
          storeId: li.invoice.storeId,
          canonicalIngredientId: canonicalId,
          canonicalName,
          rawName: li.productName,
          fromUnit: normalizedUnit,
          toUnit: normalizedUnit,
          conversionFactor: 1,
        },
      })
      links.push({ id: li.id, canonicalIngredientId: canonicalId, matchSource: "alias" })
      seenAlias.add(aliasKey)
      aliasesCreated++
    }

    await linkLineItems(links, new Date())

    if (lineItems.length < SEED_SCAN_BATCH) break
  }

  return { canonicalsCreated, aliasesCreated, skuMatchesCreated, skipped }
}

export type CanonicalIngredientCost = {
  unitCost: number
  unit: string
  /** "manual" if from canonical.costPerRecipeUnit; "invoice" otherwise. */
  source: "manual" | "invoice"
  asOfDate: Date
  /** Invoice provenance — populated only when source === "invoice". */
  sourceInvoiceId: string | null
  sourceLineItemId: string | null
  sourceVendor: string | null
  sourceSku: string | null
  sourceProductName: string | null
  /**
   * True when the most-recent invoice line derived an implausible price spike
   * (a likely pack-metadata mis-parse) and we fell back to an older in-tolerance
   * line. The returned cost is the trusted fallback; this flag asks callers to
   * surface the bad line for review. See `selectNonSpikeCostIndex`.
   */
  costGuardTriggered?: boolean
  /**
   * Usable fraction of what is purchased, in (0, 1]. 1 means no trim or
   * cooking loss, which is every ingredient until somebody sets one. The
   * recipe walk divides a line's cost by it: a line calling for 1 lb of
   * usable product against a 0.8 yield costs 1.25 lb of purchased product.
   */
  yieldFactor: number
}

function shouldSkipRawInvoiceUnitFallback(
  line: {
    unit: string | null
    packSize: number | null
    unitSize: number | null
    unitSizeUom: string | null
  },
  recipeUnit: string | null | undefined
): boolean {
  const normalizedRecipeUnit = canonicalizeUnit(recipeUnit)
  const invoiceUnit = line.unit?.trim().toUpperCase()
  const hasPackShape = line.packSize != null || line.unitSize != null

  return (
    normalizedRecipeUnit === "each" &&
    invoiceUnit === "CS" &&
    hasPackShape &&
    !line.unitSizeUom
  )
}

type InvoiceLineForCost = {
  quantity: number
  unit: string | null
  packSize: number | null
  unitSize: number | null
  unitSizeUom: string | null
  unitPrice: number
  extendedPrice: number
}

/**
 * Resolve a single invoice line to `{ unitCost, unit }` in the canonical's
 * recipe unit. Mirrors the original two-path logic: pack-shape derivation
 * first, then the legacy raw `extendedPrice / quantity` fallback. Returns null
 * when the line can't yield a usable positive cost (so callers can skip it).
 */
export function resolveLineUnitCost(
  line: InvoiceLineForCost,
  recipeUnit: string | null | undefined,
  vendorMatch:
    | { conversionFactor: number; fromUnit: string; toUnit: string }
    | null
): { unitCost: number; unit: string } | null {
  if (recipeUnit) {
    const derived = deriveCostFromLineItem(
      line,
      recipeUnit,
      vendorMatch ?? undefined
    )
    if (derived != null) return { unitCost: derived, unit: recipeUnit }
    if (shouldSkipRawInvoiceUnitFallback(line, recipeUnit)) return null
  }
  // Legacy raw-invoice-unit path (no recipeUnit, or derivation failed).
  if (!isFinite(line.quantity) || line.quantity === 0) return null
  const raw = line.extendedPrice / line.quantity
  if (!isFinite(raw) || raw <= 0) return null
  return { unitCost: raw, unit: line.unit ?? "unit" }
}

/**
 * Drop raw per-invoice-unit readings when the window also holds readings in
 * the recipe unit.
 *
 * `resolveLineUnitCost` falls back to `extendedPrice / quantity` in the
 * invoice's own unit ("CS") when a line's pack shape will not convert — a
 * syrup bag-in-box read with no "5 GAL", a water case read in litres against
 * an `oz` recipe unit. When that line is the newest, it was chosen: the walk
 * then holds "$124.68 per CS" for a line asking for 2.5 fl oz, cannot convert
 * it, books $0 for the syrup and flags the plate partial (Orange Fanta, Coke
 * Zero; found 2026-12-06). And because the spike guard compares the raw
 * number against per-gallon readings, a raw reading could also be rejected as
 * a "spike" and flag a correctly priced plate (Water).
 *
 * The raw path stays for canonicals where NOTHING in the window converts —
 * that is what it exists for — but a reading in the recipe unit always wins
 * over one that is not.
 */
export function preferRecipeUnitReadings<T extends { cost: { unit: string } }>(
  resolved: T[],
  recipeUnit: string | null | undefined,
): T[] {
  if (!recipeUnit) return resolved
  const inRecipeUnit = resolved.filter((r) => r.cost.unit === recipeUnit)
  return inRecipeUnit.length > 0 ? inRecipeUnit : resolved
}

export { INVOICE_LINE_ORDER }

/**
 * The order `conversionForLine` expects a canonical's vendor SKU matches in:
 * a line converts with its own vendor's match, and only when that one does not
 * reach the recipe unit with the most recently confirmed one that does.
 */
export const SKU_MATCH_ORDER = [
  { confirmedAt: "desc" },
  { id: "desc" },
] satisfies Prisma.IngredientSkuMatchOrderByWithRelationInput[]

/** Aliases newest first; see `newestAliasByStoreAndName`. */
export const ALIAS_ORDER = [
  { createdAt: "desc" },
  { id: "desc" },
] satisfies Prisma.IngredientAliasOrderByWithRelationInput[]

/**
 * Aliases keyed by `store::lowercased raw name`, from a list in `ALIAS_ORDER`.
 * Two aliases can share a key (rawName is unique per store only as written,
 * not lowercased); the newest one, first in the list, wins.
 */
export function newestAliasByStoreAndName<A extends { storeId: string; rawName: string }>(
  aliases: A[],
): Map<string, A> {
  const out = new Map<string, A>()
  for (const a of aliases) {
    const key = `${a.storeId}::${a.rawName.toLowerCase()}`
    if (!out.has(key)) out.set(key, a)
  }
  return out
}

const COST_LINE_SELECT = {
  id: true,
  invoiceId: true,
  sku: true,
  productName: true,
  quantity: true,
  unit: true,
  packSize: true,
  unitSize: true,
  unitSizeUom: true,
  unitPrice: true,
  extendedPrice: true,
  lineNumber: true,
  invoice: {
    select: { invoiceDate: true, storeId: true, vendorName: true, status: true, reviewReasons: true },
  },
} as const satisfies Prisma.InvoiceLineItemSelect

const COST_CANONICAL_SELECT = {
  recipeUnit: true,
  costPerRecipeUnit: true,
  costSource: true,
  costUpdatedAt: true,
  yieldFactor: true,
} as const satisfies Prisma.CanonicalIngredientSelect

const COST_ALIAS_SELECT = {
  storeId: true,
  rawName: true,
  conversionFactor: true,
  toUnit: true,
} as const satisfies Prisma.IngredientAliasSelect

type CostLine = Prisma.InvoiceLineItemGetPayload<{ select: typeof COST_LINE_SELECT }>
type LatestLine = Pick<CostLine, "id" | "invoiceId" | "sku" | "productName"> & {
  invoice: Pick<CostLine["invoice"], "invoiceDate" | "vendorName">
}
type CostCanonical = Prisma.CanonicalIngredientGetPayload<{ select: typeof COST_CANONICAL_SELECT }>
type CostAlias = Prisma.IngredientAliasGetPayload<{ select: typeof COST_ALIAS_SELECT }>
type CostSkuMatch = Prisma.IngredientSkuMatchGetPayload<{ select: typeof SKU_CONVERSION_SELECT }>

/** How many unlinked lines the alias fallback looks through. */
const ALIAS_LINE_WINDOW = 50

/**
 * The rows `getCanonicalIngredientCost` decides from. The rules live there and
 * only there; this is where the rows come from: the database one question at a
 * time (`DB_COST_READS`), or everything read once for a run that prices many
 * ingredients on many days (`loadCostReads`).
 */
export interface CostReads {
  canonical(id: string): Promise<CostCanonical | null>
  /** The newest priced lines linked to the item, zero quantities left out, at most `COST_HISTORY_WINDOW`. */
  lines(id: string, asOf: Date | undefined, storeId: string | undefined): Promise<CostLine[]>
  /** The newest priced line linked to the item, whatever store: where a stored price says it came from. */
  latestLine(id: string, asOf: Date | undefined): Promise<LatestLine | null>
  skuMatches(id: string): Promise<CostSkuMatch[]>
  aliases(id: string): Promise<CostAlias[]>
  /** The newest priced lines linked to nothing that carry one of these names, at one of these stores. */
  unlinkedLines(aliases: readonly CostAlias[], asOf: Date | undefined): Promise<CostLine[]>
}

const DB_COST_READS: CostReads = {
  canonical: (id) =>
    prisma.canonicalIngredient.findUnique({ where: { id }, select: COST_CANONICAL_SELECT }),
  // Only VERIFIED invoices price an ingredient (`PRICED_INVOICE_STATUSES`):
  // a REVIEW, PENDING or REJECTED invoice is one the sync could not prove,
  // and until 2026-11-03 this query ignored status and let them set recipe
  // costs anyway. Lines the sync marked unverifiable on a MATCHED invoice are
  // dropped later by `isLinePriceable`.
  lines: (id, asOf, storeId) => {
    const invoice: Prisma.InvoiceWhereInput = { status: { in: [...PRICED_INVOICE_STATUSES] } }
    if (asOf) invoice.invoiceDate = { lte: asOf }
    if (storeId) invoice.storeId = storeId
    return prisma.invoiceLineItem.findMany({
      where: { canonicalIngredientId: id, invoice, quantity: { not: 0 } },
      orderBy: INVOICE_LINE_ORDER,
      take: COST_HISTORY_WINDOW,
      select: COST_LINE_SELECT,
    })
  },
  latestLine: (id, asOf) =>
    prisma.invoiceLineItem.findFirst({
      where: {
        canonicalIngredientId: id,
        quantity: { not: 0 },
        invoice: {
          status: { in: [...PRICED_INVOICE_STATUSES] },
          ...(asOf ? { invoiceDate: { lte: asOf } } : {}),
        },
      },
      orderBy: INVOICE_LINE_ORDER,
      select: {
        id: true,
        invoiceId: true,
        sku: true,
        productName: true,
        invoice: { select: { invoiceDate: true, vendorName: true } },
      },
    }),
  skuMatches: (id) =>
    prisma.ingredientSkuMatch.findMany({
      where: { canonicalIngredientId: id },
      orderBy: SKU_MATCH_ORDER,
      select: SKU_CONVERSION_SELECT,
    }),
  aliases: (id) =>
    prisma.ingredientAlias.findMany({
      where: { canonicalIngredientId: id },
      orderBy: ALIAS_ORDER,
      select: COST_ALIAS_SELECT,
    }),
  unlinkedLines: (aliases, asOf) =>
    prisma.invoiceLineItem.findMany({
      where: {
        canonicalIngredientId: null,
        invoice: {
          status: { in: [...PRICED_INVOICE_STATUSES] },
          invoiceDate: asOf ? { lte: asOf } : undefined,
          storeId: { in: aliases.map((a) => a.storeId) },
        },
        productName: { in: aliases.map((a) => a.rawName) },
      },
      orderBy: INVOICE_LINE_ORDER,
      take: ALIAS_LINE_WINDOW,
      select: COST_LINE_SELECT,
    }),
}

function groupBy<T>(rows: readonly T[], keyOf: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const row of rows) {
    const key = keyOf(row)
    const group = out.get(key)
    if (group) group.push(row)
    else out.set(key, [row])
  }
  return out
}

/**
 * Everything pricing needs for one account up to `lastDay`, read once. The
 * answers equal `DB_COST_READS`' for any `asOf` up to that day: same filters,
 * and the rows keep the order the database gave them.
 *
 * `asOf` is required of its reads (a run always prices a day): with none, or
 * one after `lastDay`, newer bills would be missing, so it throws.
 */
export async function loadCostReads(accountId: string, lastDay: Date): Promise<CostReads> {
  const priced: Prisma.InvoiceWhereInput = {
    status: { in: [...PRICED_INVOICE_STATUSES] },
    invoiceDate: { lte: lastDay },
  }
  const ofAccount = { canonicalIngredient: { accountId } }
  const [canonicals, lines, skuMatches, aliases] = await Promise.all([
    prisma.canonicalIngredient.findMany({
      where: { accountId },
      select: { id: true, ...COST_CANONICAL_SELECT },
    }),
    prisma.invoiceLineItem.findMany({
      where: { ...ofAccount, invoice: priced, quantity: { not: 0 } },
      orderBy: INVOICE_LINE_ORDER,
      select: { canonicalIngredientId: true, ...COST_LINE_SELECT },
    }),
    prisma.ingredientSkuMatch.findMany({
      where: ofAccount,
      orderBy: SKU_MATCH_ORDER,
      select: { canonicalIngredientId: true, ...SKU_CONVERSION_SELECT },
    }),
    prisma.ingredientAlias.findMany({
      where: ofAccount,
      orderBy: ALIAS_ORDER,
      select: { canonicalIngredientId: true, ...COST_ALIAS_SELECT },
    }),
  ])
  const unlinked =
    aliases.length === 0
      ? []
      : await prisma.invoiceLineItem.findMany({
          where: {
            canonicalIngredientId: null,
            invoice: { ...priced, storeId: { in: [...new Set(aliases.map((a) => a.storeId))] } },
            productName: { in: [...new Set(aliases.map((a) => a.rawName))] },
          },
          orderBy: INVOICE_LINE_ORDER,
          select: COST_LINE_SELECT,
        })

  const canonicalById = new Map(canonicals.map((c) => [c.id, c]))
  const linesById = groupBy(lines, (l) => l.canonicalIngredientId!)
  const matchesById = groupBy(skuMatches, (m) => m.canonicalIngredientId)
  const aliasesById = groupBy(aliases, (a) => a.canonicalIngredientId!)

  // `invoiceDate` is a date column, so a day compares as a day.
  const day = (d: Date) => d.toISOString().slice(0, 10)
  const through = (asOf: Date | undefined) => {
    if (!asOf || day(asOf) > day(lastDay)) {
      throw new Error(`loadCostReads: priced through ${day(lastDay)}, asked for ${asOf ? day(asOf) : "the latest"}`)
    }
    const last = day(asOf)
    return (l: CostLine) => l.invoice.invoiceDate != null && day(l.invoice.invoiceDate) <= last
  }

  return {
    canonical: async (id) => canonicalById.get(id) ?? null,
    lines: async (id, asOf, storeId) => {
      const inTime = through(asOf)
      return (linesById.get(id) ?? [])
        .filter((l) => inTime(l) && (!storeId || l.invoice.storeId === storeId))
        .slice(0, COST_HISTORY_WINDOW)
    },
    latestLine: async (id, asOf) => (linesById.get(id) ?? []).find(through(asOf)) ?? null,
    skuMatches: async (id) => matchesById.get(id) ?? [],
    aliases: async (id) => aliasesById.get(id) ?? [],
    unlinkedLines: async (of, asOf) => {
      const inTime = through(asOf)
      const stores = new Set(of.map((a) => a.storeId))
      const names = new Set(of.map((a) => a.rawName))
      return unlinked
        .filter((l) => inTime(l) && l.invoice.storeId != null && stores.has(l.invoice.storeId) && names.has(l.productName))
        .slice(0, ALIAS_LINE_WINDOW)
    },
  }
}

/** The price this item's own linked bills give, on or before `asOf`. Null when none reads. */
async function costFromBills(
  reads: CostReads,
  canonicalIngredientId: string,
  canonical: { recipeUnit: string | null } | null,
  yieldFactor: number,
  asOf: Date | undefined,
  storeId: string | undefined,
): Promise<CanonicalIngredientCost | null> {
  // Period-matched mode: find the most recent invoice line on-or-before asOf.
  // When `storeId` is set, prefer this store's own purchase first so per-store
  // COGS reflects this store's actual vendor pricing. If no store-scoped match
  // exists, fall back to the cross-store latest (so a brand-new store still
  // gets a usable price).
  //
  // Reads a short window of recent lines (newest first) rather than just the
  // single latest, so the spike guard has price history to judge against.
  const priceable = async (forStoreId?: string) =>
    (await reads.lines(canonicalIngredientId, asOf, forStoreId)).filter((l) =>
      isLinePriceable(l.invoice, l.lineNumber),
    )
  let recentLines = storeId ? await priceable(storeId) : []
  if (recentLines.length === 0) recentLines = await priceable()

  // Need a date for ordering / asOf provenance.
  const dated = recentLines.filter((c) => c.invoice.invoiceDate)

  if (dated.length > 0) {
    const vendorMatches = canonical?.recipeUnit
      ? await reads.skuMatches(canonicalIngredientId)
      : []

    const resolved = preferRecipeUnitReadings(
      dated
        .map((line) => ({
          line,
          cost: resolveLineUnitCost(
            line,
            canonical?.recipeUnit,
            conversionForLine(line, line.invoice.vendorName, canonical?.recipeUnit, vendorMatches) ?? null,
          ),
        }))
        .filter(
          (r): r is { line: (typeof dated)[number]; cost: { unitCost: number; unit: string } } =>
            r.cost !== null
        ),
      canonical?.recipeUnit,
    )

    if (resolved.length > 0) {
      const { index, rejectedSpike } = selectNonSpikeCostIndex(
        resolved.map((r) => r.cost.unitCost)
      )
      const chosen = resolved[index]

      if (rejectedSpike) {
        const newest = resolved[0]
        logger.warn(
          `[cost-guard] canonical ${canonicalIngredientId}: rejected spiked invoice cost ` +
            `$${newest.cost.unitCost.toFixed(2)}/${newest.cost.unit} (line ${newest.line.id}, ` +
            `invoice ${newest.line.invoiceId}); using $${chosen.cost.unitCost.toFixed(2)}/${chosen.cost.unit} ` +
            `from ${chosen.line.invoice.invoiceDate?.toISOString().slice(0, 10)} instead`
        )
      }

      return {
        unitCost: chosen.cost.unitCost,
        unit: chosen.cost.unit,
        source: "invoice",
        asOfDate: chosen.line.invoice.invoiceDate!,
        sourceInvoiceId: chosen.line.invoiceId,
        sourceLineItemId: chosen.line.id,
        sourceVendor: chosen.line.invoice.vendorName,
        sourceSku: chosen.line.sku,
        sourceProductName: chosen.line.productName,
        costGuardTriggered: rejectedSpike,
        yieldFactor,
      }
    }
  }

  return null
}

/**
 * Resolve the unit cost of a canonical ingredient.
 *
 * Primary path: direct FK (InvoiceLineItem.canonicalIngredientId). Picks the
 * most recent invoice line *across any vendor* — whoever we last bought from
 * wins. This is what gives the recipe builder "most recent purchase" pricing.
 *
 * Fallback: legacy alias-based string match, used only for canonicals that
 * have no FK'd line items yet (pre-migration data). Drop this fallback once
 * the review queue is empty.
 *
 * - If `asOf` is undefined, returns the latest price (builder mode).
 * - If `asOf` is set, returns the most recent price on or before that date
 *   (P&L / period-matched mode).
 *
 * Returns `null` when no matching invoice line item exists.
 */
export async function getCanonicalIngredientCost(
  canonicalIngredientId: string,
  asOf?: Date,
  options?: { storeId?: string; /** Rows already read for a whole run; the database when left out. */ reads?: CostReads }
): Promise<CanonicalIngredientCost | null> {
  const storeId = options?.storeId
  const reads = options?.reads ?? DB_COST_READS
  // Load canonical metadata once — we need `recipeUnit` for both branches
  // to normalize invoice costs into cost-per-recipe-unit.
  const canonical = await reads.canonical(canonicalIngredientId)
  const yieldFactor = canonical?.yieldFactor ?? 1

  // Manual prices are authoritative per-recipe-unit ($/each, $/oz, …) from the
  // day they were typed, over both dated and store-scoped invoice lookup. A day
  // BEFORE that keeps the price its own bills give, so typing a price today no
  // longer rewrites past food cost. Only a bill that reads in the recipe unit
  // counts there (a $36/EA case must never masquerade as $36 per pickle); with
  // none, the typed price is the best there is.
  const typedDay = canonical?.costSource === "manual" ? typedPriceDay(canonical.costUpdatedAt) : null
  if (
    asOf &&
    typedDay &&
    canonical?.recipeUnit &&
    canonical.costPerRecipeUnit != null &&
    asOf.toISOString().slice(0, 10) < typedDay
  ) {
    const billed = await costFromBills(reads, canonicalIngredientId, canonical, yieldFactor, asOf, storeId)
    if (billed && billed.unit === canonical.recipeUnit) return billed
  }

  const useCanonical =
    canonical?.costPerRecipeUnit != null &&
    canonical.recipeUnit &&
    (canonical.costSource === "manual" || (!storeId && asOf === undefined))
  if (useCanonical) {
    // The canonical's costPerRecipeUnit is authoritative for the price, but its
    // `costUpdatedAt` lags behind invoice arrivals (locked canonicals, same-value
    // recomputes, and derivation failures all skip the write). Always pull
    // vendor / SKU / invoice date from the actual most-recent matched line so
    // the UI reflects the latest invoice even when the stored cost didn't move.
    const latest = await reads.latestLine(canonicalIngredientId, asOf)
    return {
      unitCost: canonical!.costPerRecipeUnit!,
      unit: canonical!.recipeUnit!,
      source: canonical!.costSource === "invoice" ? "invoice" : "manual",
      asOfDate:
        latest?.invoice.invoiceDate ?? canonical!.costUpdatedAt ?? new Date(),
      sourceInvoiceId: latest?.invoiceId ?? null,
      sourceLineItemId: latest?.id ?? null,
      sourceVendor: latest?.invoice.vendorName ?? null,
      sourceSku: latest?.sku ?? null,
      sourceProductName: latest?.productName ?? null,
      yieldFactor,
    }
  }

  const billed = await costFromBills(reads, canonicalIngredientId, canonical, yieldFactor, asOf, storeId)
  if (billed) return billed

  // Fallback: alias-based lookup for canonicals not yet FK-matched.
  const aliases = await reads.aliases(canonicalIngredientId)
  if (aliases.length === 0) return null

  const candidates = await reads.unlinkedLines(aliases, asOf)
  if (candidates.length === 0) return null

  const aliasLookup = newestAliasByStoreAndName(aliases)

  for (const li of candidates) {
    if (!li.invoice.invoiceDate || !li.invoice.storeId) continue
    if (!isLinePriceable(li.invoice, li.lineNumber)) continue
    const alias = aliasLookup.get(
      `${li.invoice.storeId}::${li.productName.toLowerCase()}`
    )
    if (!alias) continue

    const normalizedQty = li.quantity * alias.conversionFactor
    if (normalizedQty <= 0) continue

    return {
      unitCost: li.extendedPrice / normalizedQty,
      unit: alias.toUnit,
      source: "invoice",
      asOfDate: li.invoice.invoiceDate,
      sourceInvoiceId: li.invoiceId,
      sourceLineItemId: li.id,
      sourceVendor: li.invoice.vendorName,
      sourceSku: li.sku,
      sourceProductName: li.productName,
      yieldFactor,
    }
  }

  return null
}
