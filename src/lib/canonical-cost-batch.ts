import { conversionForLine, SKU_CONVERSION_SELECT, type SkuConversion } from "@/lib/sku-conversion"
import { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { COST_HISTORY_WINDOW, selectNonSpikeCostIndex } from "@/lib/invoice-line-shape"
import { isLinePriceable, PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"
import {
  ALIAS_ORDER,
  INVOICE_LINE_ORDER,
  newestAliasByStoreAndName,
  preferRecipeUnitReadings,
  resolveLineUnitCost,
  SKU_MATCH_ORDER,
  type CanonicalIngredientCost,
} from "@/lib/canonical-ingredients"
import { logger } from "@/lib/logger"
import { savedAccountRead } from "@/lib/cache/saved-account-read"

type ProvenanceRow = {
  canonicalIngredientId: string
  lineItemId: string
  invoiceId: string
  sku: string | null
  productName: string
  quantity: number
  unit: string | null
  packSize: number | null
  unitSize: number | null
  unitSizeUom: string | null
  unitPrice: number
  extendedPrice: number
  invoiceDate: Date
  vendorName: string
  lineNumber: number
  status: string
  reviewReasons: unknown
}

/**
 * Batched equivalent of `getCanonicalIngredientCost` for every canonical on
 * `accountId`.
 *
 * ## The reads, and why they are two deep
 *
 * Round 1, all at once, each filtered by the account:
 *   - the canonical rows;
 *   - a window of the latest matched invoice lines per canonical (FK path);
 *   - every vendor SKU match on the account's canonicals;
 *   - every alias on the account's canonicals.
 * Round 2, only when some canonical is still unpriced after round 1 and has an
 * alias: the unmatched invoice lines those aliases name.
 *
 * Until 2026-12 these were five reads in a row, each waiting for the last:
 * the line window, the SKU matches and the aliases were filtered by the id
 * list the canonical read returned, and the aliases further by "ids still
 * missing a cost". The id list was only ever "the account's canonicals", so
 * each of those reads now says that itself (the line window through
 * `ANY(ARRAY(SELECT id ... WHERE accountId))`, the SKU matches and aliases
 * through their canonical's `accountId`) and the "still missing" narrowing is
 * done here in JS on the same rows. The rows are the same sets as before.
 * Measured on /dashboard/menu the chain was ~1.2 s of a 1.5 s page.
 *
 * ## Every choice between rows has a stated order
 *
 * Until 2026-12 three choices here took whichever row Postgres returned
 * first, which no read pinned down, so a plan change could change a cost:
 *   - a canonical with several SKU matches used the first one returned;
 *   - two aliases of one canonical for the same store and (lowercased) raw
 *     name: the later one returned won;
 *   - invoice lines dated the same day came back in any order, in the line
 *     window and in the alias candidates (whose `take` can cut between them).
 * Now each read is sorted, ending on a unique column, by the rules
 * `canonical-ingredients.ts` declares for the single-row path too: the most
 * recently confirmed SKU match, the newest alias, and lines newest invoice
 * date first, then the invoice that reached us last (`createdAt`), then
 * invoice id, then line order on the invoice.
 *
 * What the wider reads cost: an account's SKU matches (one per vendor SKU it
 * has confirmed) and aliases (one per store and raw name) are both read whole
 * now, where the alias read used to cover only canonicals still missing a
 * cost. Both are bounded by the account and are small against the line
 * window, which was already account-wide.
 *
 * Step "alias fallback" was previously omitted "for performance," but that
 * caused listing surfaces to show null cost for canonicals that the
 * single-row path (`getCanonicalIngredientCost`) successfully costs via the
 * alias fallback. Now mirrored so detail and list views agree.
 *
 * ## Saved across requests
 *
 * The result is saved in Redis under the account, the build and the global
 * generation (`savedAccountRead`). That key is right only because every table
 * read here is in `FIGURE_MODELS`, and every in-app writer of them writes
 * through the hooked Prisma client outside `withScopedWrites`, so the
 * generation moves after each of those writes:
 *
 *   CanonicalIngredient  canonical-ingredient actions, ingredient matching and
 *                        auto-match, the photo route, cost hydration in
 *                        `canonical-ingredients.ts` / `ingredient-cost.ts`
 *   IngredientSkuMatch   ingredient-match actions, auto-match persist,
 *                        `canonical-ingredients.ts`
 *   IngredientAlias      `canonical-ingredients.ts`, mapping proposals
 *   Invoice, InvoiceLineItem
 *                        the invoice sync route, invoice actions and routes,
 *                        ingredient matching (raw `$executeRaw`, which counts
 *                        as a figure write)
 *   Store                (alias candidates filter by store) settings, deletes
 *
 * The scoped writers (the hourly Otter sync, Harri, the COGS sweep, screens)
 * write none of these. Scripts under `scripts/` that use `@/lib/prisma` bump
 * when they run with the Upstash env; one with its own client, or SQL by
 * hand, does not, and the TTL (6 h) is the backstop for those, as it is for
 * every closed-range figure. Nothing here depends on today: the line window
 * is a count of lines, not days. The one "now" in the answer, the `asOfDate`
 * of a manual cost with neither a line nor a `costUpdatedAt`, is saved as
 * "now" and filled in when the answer is handed out, as it always was.
 *
 * The cost-guard warning is logged when the answer is computed, so a saved
 * answer does not log it again.
 */
export async function batchCanonicalCosts(
  accountId: string
): Promise<Map<string, CanonicalIngredientCost>> {
  const saved = await savedAccountRead(SAVED_COSTS_NAME, accountId, () =>
    loadCanonicalCosts(accountId),
  )
  return reviveCanonicalCosts(saved)
}

/**
 * The name and payload shape of the saved answer. Bump it with any change to
 * `SavedCanonicalCosts` or to what a field means. (A change to a costing RULE
 * needs no bump: the build is part of the key.) v2: the 2026-12 row orders
 * changed which same-day line some entries cite, so no v1 entry is served.
 */
export const SAVED_COSTS_NAME = "canonical-costs:v2"

/**
 * A number as JSON can carry it: JSON has no NaN, Infinity or -0, so those
 * are tagged. Anything that is not a number passes through untouched.
 */
type SavedNumber = number | { n: "NaN" | "Infinity" | "-Infinity" | "-0" }

function saveNumber(x: number): SavedNumber {
  if (typeof x !== "number") return x
  if (Number.isNaN(x)) return { n: "NaN" }
  if (x === Infinity) return { n: "Infinity" }
  if (x === -Infinity) return { n: "-Infinity" }
  if (Object.is(x, -0)) return { n: "-0" }
  return x
}

function reviveNumber(x: SavedNumber): number {
  if (x === null || typeof x !== "object") return x
  return x.n === "-0" ? -0 : Number(x.n)
}

type SavedCost = Omit<CanonicalIngredientCost, "unitCost" | "asOfDate" | "yieldFactor"> & {
  unitCost: SavedNumber
  /** ISO, or null for "now": filled in when the answer is handed out. */
  asOfDate: string | null
  yieldFactor: SavedNumber
}

/**
 * The answer as plain JSON: entries in the Map's insertion order, each cost
 * with its fields in the order the costing wrote them. An account with no
 * canonicals saves `{ entries: [] }`, which is not null, so it is a hit too.
 */
export type SavedCanonicalCosts = { entries: Array<[string, SavedCost]> }

/** Hand out a saved (or freshly computed) answer as the Map callers expect. */
export function reviveCanonicalCosts(saved: SavedCanonicalCosts): Map<string, CanonicalIngredientCost> {
  const out = new Map<string, CanonicalIngredientCost>()
  for (const [id, c] of saved.entries) {
    // Spread first, then overwrite in place: a key keeps its position, so the
    // revived object has the same field order as the one the costing built.
    out.set(id, {
      ...c,
      unitCost: reviveNumber(c.unitCost),
      asOfDate: c.asOfDate === null ? new Date() : new Date(c.asOfDate),
      yieldFactor: reviveNumber(c.yieldFactor),
    } as CanonicalIngredientCost)
  }
  return out
}

/** A computed cost, with `asOfDate: null` standing for "now". */
type ComputedCost = Omit<CanonicalIngredientCost, "asOfDate"> & { asOfDate: Date | null }

function saveCost(c: ComputedCost): SavedCost {
  return {
    ...c,
    unitCost: saveNumber(c.unitCost),
    asOfDate: c.asOfDate === null ? null : c.asOfDate.toISOString(),
    yieldFactor: saveNumber(c.yieldFactor),
  }
}

/** The reads and the costing, uncached. Exported for tests. */
export async function loadCanonicalCosts(accountId: string): Promise<SavedCanonicalCosts> {
  // A short window of recent lines per canonical, newest first — not just the
  // newest one. `getCanonicalIngredientCost` pulls the same window so the
  // spike guard has price history to judge the newest line against, and a
  // batch that pulled a single row had nothing to judge and so ran no guard
  // at all. That is how the ingredients LIST showed the $47/lb mis-parse that
  // the ingredient's own DETAIL page rejected, off the same invoice.
  //
  // `ANY(ARRAY(SELECT ...))` rather than a join: it is the same
  // `= ANY(array)` filter the id list used to be, with the array built by the
  // database instead of handed in, so this read no longer waits for the
  // canonical read to come back.
  //
  // The window's ORDER BY is `INVOICE_LINE_ORDER` written in SQL; keep the
  // two the same.
  const [canonicals, rows, vendorMatches, accountAliases] = await Promise.all([
    prisma.canonicalIngredient.findMany({
      where: { accountId },
      select: {
        id: true,
        recipeUnit: true,
        costPerRecipeUnit: true,
        costSource: true,
        costUpdatedAt: true,
        yieldFactor: true,
      },
    }),
    prisma.$queryRaw<ProvenanceRow[]>(Prisma.sql`
    SELECT * FROM (
      SELECT
      ROW_NUMBER() OVER (
        PARTITION BY li."canonicalIngredientId"
        ORDER BY i."invoiceDate" DESC, i."createdAt" DESC, i."id" DESC,
                 li."lineNumber" ASC, li."id" ASC
      ) AS rn,
      li."canonicalIngredientId" AS "canonicalIngredientId",
      li."id"            AS "lineItemId",
      li."invoiceId"     AS "invoiceId",
      li."sku"           AS "sku",
      li."productName"   AS "productName",
      li."quantity"      AS "quantity",
      li."unit"          AS "unit",
      li."packSize"      AS "packSize",
      li."unitSize"      AS "unitSize",
      li."unitSizeUom"   AS "unitSizeUom",
      li."unitPrice"     AS "unitPrice",
      li."extendedPrice" AS "extendedPrice",
      i."invoiceDate"    AS "invoiceDate",
      i."vendorName"     AS "vendorName",
      li."lineNumber"    AS "lineNumber",
      i."status"::text   AS "status",
      i."reviewReasons"  AS "reviewReasons"
    FROM "InvoiceLineItem" li
    JOIN "Invoice" i ON i."id" = li."invoiceId"
    WHERE i."accountId" = ${accountId}
      AND i."status"::text = ANY(${[...PRICED_INVOICE_STATUSES]}::text[])
      AND li."canonicalIngredientId" = ANY(ARRAY(
        SELECT c."id" FROM "CanonicalIngredient" c WHERE c."accountId" = ${accountId}
      ))
      AND li."quantity" > 0
      AND i."invoiceDate" IS NOT NULL
    ) ranked
    WHERE rn <= ${COST_HISTORY_WINDOW}
    ORDER BY "canonicalIngredientId", rn
  `),
    // The vendor-specific conversion the single-row path applies. Without it a
    // canonical whose vendor SKU carries its own factor was costed one way on
    // its detail page and another on every list that showed it.
    prisma.ingredientSkuMatch.findMany({
      where: { canonicalIngredient: { accountId } },
      orderBy: SKU_MATCH_ORDER,
      select: {
        canonicalIngredientId: true,
        ...SKU_CONVERSION_SELECT,
      },
    }),
    // For the alias fallback below; narrowed to the canonicals still missing a
    // cost once those are known.
    prisma.ingredientAlias.findMany({
      where: { canonicalIngredient: { accountId } },
      orderBy: ALIAS_ORDER,
      select: {
        canonicalIngredientId: true,
        storeId: true,
        rawName: true,
        conversionFactor: true,
        toUnit: true,
      },
    }),
  ])

  const out = new Map<string, ComputedCost>()
  if (canonicals.length === 0) return { entries: [] }

  // Newest first within each canonical, which is the order the guard expects.
  const provenanceWindow = new Map<string, ProvenanceRow[]>()
  for (const r of rows) {
    // Only verified invoices price an ingredient — see `isLinePriceable`.
    if (!isLinePriceable(r, r.lineNumber)) continue
    const list = provenanceWindow.get(r.canonicalIngredientId) ?? []
    list.push(r)
    provenanceWindow.set(r.canonicalIngredientId, list)
  }

  // Newest first within each canonical (`SKU_MATCH_ORDER`), the order
  // `conversionForLine` expects.
  const vendorByCanonical = new Map<string, SkuConversion[]>()
  for (const m of vendorMatches) {
    if (!m.canonicalIngredientId) continue
    const list = vendorByCanonical.get(m.canonicalIngredientId) ?? []
    list.push(m)
    vendorByCanonical.set(m.canonicalIngredientId, list)
  }

  for (const c of canonicals) {
    const window = provenanceWindow.get(c.id) ?? []
    const prov = window[0]

    const useCanonical =
      c.costPerRecipeUnit != null && !!c.recipeUnit

    if (useCanonical) {
      out.set(c.id, {
        unitCost: c.costPerRecipeUnit!,
        unit: c.recipeUnit!,
        source: c.costSource === "invoice" ? "invoice" : "manual",
        // null is "now", filled in by `reviveCanonicalCosts`.
        asOfDate: prov?.invoiceDate ?? c.costUpdatedAt ?? null,
        sourceInvoiceId: prov?.invoiceId ?? null,
        sourceLineItemId: prov?.lineItemId ?? null,
        sourceVendor: prov?.vendorName ?? null,
        sourceSku: prov?.sku ?? null,
        sourceProductName: prov?.productName ?? null,
        yieldFactor: c.yieldFactor,
      })
      continue
    }

    if (!prov) continue

    // One rule for "what does this line cost per recipe unit", shared with
    // `getCanonicalIngredientCost`: pack-shape derivation first, then the
    // legacy raw `extendedPrice / quantity` fallback, then the spike guard
    // over the window. The batch used to inline its own version of the first
    // two and skip the third.
    const matches = c.recipeUnit ? vendorByCanonical.get(c.id) ?? [] : []
    const resolved = preferRecipeUnitReadings(
      window
        .map((line) => ({
          line,
          cost: resolveLineUnitCost(
            line,
            c.recipeUnit,
            conversionForLine(line, line.vendorName, c.recipeUnit, matches) ?? null,
          ),
        }))
        .filter(
          (r): r is { line: ProvenanceRow; cost: { unitCost: number; unit: string } } =>
            r.cost !== null,
        ),
      c.recipeUnit,
    )
    if (resolved.length === 0) continue

    const { index, rejectedSpike } = selectNonSpikeCostIndex(
      resolved.map((r) => r.cost.unitCost),
    )
    const chosen = resolved[index]

    if (rejectedSpike) {
      const newest = resolved[0]
      logger.warn(
        `[cost-guard] canonical ${c.id}: rejected spiked invoice cost ` +
          `$${newest.cost.unitCost.toFixed(2)}/${newest.cost.unit} (line ${newest.line.lineItemId}, ` +
          `invoice ${newest.line.invoiceId}); using $${chosen.cost.unitCost.toFixed(2)}/${chosen.cost.unit} ` +
          `from ${chosen.line.invoiceDate.toISOString().slice(0, 10)} instead`,
      )
    }

    out.set(c.id, {
      unitCost: chosen.cost.unitCost,
      unit: chosen.cost.unit,
      source: "invoice",
      asOfDate: chosen.line.invoiceDate,
      sourceInvoiceId: chosen.line.invoiceId,
      sourceLineItemId: chosen.line.lineItemId,
      sourceVendor: chosen.line.vendorName,
      sourceSku: chosen.line.sku,
      sourceProductName: chosen.line.productName,
      // Without this the recipes built on a guarded ingredient never read as
      // partial: `recipe-cost.ts` branches on it, and the batch path — the
      // one every list uses — could never set it.
      costGuardTriggered: rejectedSpike,
      yieldFactor: c.yieldFactor,
    })
  }

  // Alias fallback for canonicals that still have no cost. Mirrors the
  // tail of `getCanonicalIngredientCost` so listing matches detail.
  const stillMissing = canonicals.filter((c) => !out.has(c.id))
  if (stillMissing.length > 0) {
    // The rows the old `canonicalIngredientId IN (stillMissing)` read
    // returned, in the order they came back.
    const missingIds = new Set(stillMissing.map((c) => c.id))
    const aliases = accountAliases.filter(
      (a) => a.canonicalIngredientId !== null && missingIds.has(a.canonicalIngredientId),
    )
    if (aliases.length > 0) {
      const aliasByCanonical = new Map<string, typeof aliases>()
      for (const a of aliases) {
        if (!a.canonicalIngredientId) continue
        const list = aliasByCanonical.get(a.canonicalIngredientId) ?? []
        list.push(a)
        aliasByCanonical.set(a.canonicalIngredientId, list)
      }

      const candidates = await prisma.invoiceLineItem.findMany({
        where: {
          canonicalIngredientId: null,
          invoice: {
            // The account's own invoices. The store list below already comes
            // from the account's aliases, so on consistent data this changes
            // nothing; it makes the boundary this read's own, not inherited.
            accountId,
            status: { in: [...PRICED_INVOICE_STATUSES] },
            storeId: { in: aliases.map((a) => a.storeId) },
          },
          productName: { in: aliases.map((a) => a.rawName) },
        },
        orderBy: INVOICE_LINE_ORDER,
        take: 50 * stillMissing.length,
        select: {
          id: true,
          invoiceId: true,
          sku: true,
          productName: true,
          quantity: true,
          extendedPrice: true,
          lineNumber: true,
          invoice: {
            select: { invoiceDate: true, storeId: true, vendorName: true, status: true, reviewReasons: true },
          },
        },
      })

      for (const c of stillMissing) {
        const aliasList = aliasByCanonical.get(c.id)
        if (!aliasList) continue
        const aliasLookup = newestAliasByStoreAndName(aliasList)
        for (const li of candidates) {
          if (!li.invoice.invoiceDate || !li.invoice.storeId) continue
          if (!isLinePriceable(li.invoice, li.lineNumber)) continue
          const alias = aliasLookup.get(
            `${li.invoice.storeId}::${li.productName.toLowerCase()}`
          )
          if (!alias) continue
          const normalizedQty = li.quantity * alias.conversionFactor
          if (normalizedQty <= 0) continue
          out.set(c.id, {
            unitCost: li.extendedPrice / normalizedQty,
            unit: alias.toUnit,
            source: "invoice",
            asOfDate: li.invoice.invoiceDate,
            sourceInvoiceId: li.invoiceId,
            sourceLineItemId: li.id,
            sourceVendor: li.invoice.vendorName,
            sourceSku: li.sku,
            sourceProductName: li.productName,
            yieldFactor: c.yieldFactor,
          })
          break
        }
      }
    }
  }

  return { entries: [...out].map(([id, c]) => [id, saveCost(c)]) }
}
