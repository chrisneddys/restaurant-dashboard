import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { isDepositRow } from "@/lib/invoice-charges"
import { vendorMatchKey } from "@/lib/vendor-normalize"
import { loadRefusals } from "@/lib/ingredient-refusals"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { samePackShape } from "@/lib/invoice-pack-prior"
import { isLinePriceable, PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"

type MatchResult = {
  matchedBySku: number
  matchedByAlias: number
  matchedByName: number
  unmatched: number
  costsUpdated: number
}

/**
 * For each given invoice (by id), look at its line items and try to link them
 * to a CanonicalIngredient:
 *   1. (vendor, sku) → IngredientSkuMatch   (preferred, learned from prior confirms)
 *   2. productName    → IngredientAlias      (fallback for skuless vendors / legacy)
 *   3. productName    → an earlier matched line, any vendor or store, when
 *      that exact name (case and punctuation aside) has only ever been
 *      linked to one ingredient. This is what carries a vendor that starts
 *      billing under a new name: its SKUs and per-store aliases are unknown
 *      under the new key, but "Syrup Coca Cola Zero Sugar" is still the
 *      ingredient it was. A name seen on two ingredients proves nothing and
 *      is left for review.
 *
 * 2 and 3 never give a line an item a person has said it is not
 * (`loadRefusals`). 1 does not ask: undoing a link forgets its code, so a
 * code that is known was taught since.
 *
 * Leaves `canonicalIngredientId` null when neither path hits — those land in
 * the "Needs review" queue at /dashboard/ingredients.
 *
 * Safe to re-run: only touches line items where canonicalIngredientId is null.
 */
export async function matchNewLineItems(
  accountId: string,
  invoiceIds: string[]
): Promise<MatchResult> {
  if (invoiceIds.length === 0) {
    return { matchedBySku: 0, matchedByAlias: 0, matchedByName: 0, unmatched: 0, costsUpdated: 0 }
  }

  const invoices = await prisma.invoice.findMany({
    where: { id: { in: invoiceIds }, accountId },
    select: {
      id: true,
      vendorName: true,
      storeId: true,
      lineItems: {
        where: { canonicalIngredientId: null },
        select: { id: true, sku: true, productName: true, unit: true },
      },
    },
  })

  // Pre-load sku matches for this account in one go.
  const skuMatches = await prisma.ingredientSkuMatch.findMany({
    where: { accountId },
    select: { vendorKey: true, sku: true, canonicalIngredientId: true },
  })
  const skuIndex = new Map<string, string>()
  for (const m of skuMatches) {
    skuIndex.set(`${m.vendorKey}::${m.sku}`, m.canonicalIngredientId)
  }

  // Pre-load aliases per store.
  const storeIds = [...new Set(invoices.map((i) => i.storeId).filter((s): s is string => !!s))]
  const aliases = storeIds.length
    ? await prisma.ingredientAlias.findMany({
        where: { storeId: { in: storeIds }, canonicalIngredientId: { not: null } },
        select: { storeId: true, rawName: true, canonicalIngredientId: true },
      })
    : []
  const aliasIndex = new Map<string, string>()
  for (const a of aliases) {
    if (a.canonicalIngredientId) {
      aliasIndex.set(`${a.storeId}::${a.rawName.toLowerCase()}`, a.canonicalIngredientId)
    }
  }

  const [nameIndex, refused] = await Promise.all([
    loadUniqueProductNames(
      accountId,
      invoices.flatMap((i) => i.lineItems.map((li) => li.productName))
    ),
    loadRefusals(accountId),
  ])

  let matchedBySku = 0
  let matchedByAlias = 0
  let matchedByName = 0
  let unmatched = 0
  const now = new Date()
  const touchedCanonicals = new Set<string>()
  const links: LineLink[] = []

  for (const inv of invoices) {
    const vendor = vendorMatchKey(inv.vendorName)
    for (const li of inv.lineItems) {
      // A bottle deposit is a charge, even where an old link or alias says it is a drink.
      if (isDepositRow(li)) continue
      let canonicalId: string | undefined
      let source: "sku" | "alias" | "name" | undefined

      if (li.sku) {
        canonicalId = skuIndex.get(`${vendor}::${li.sku}`)
        if (canonicalId) source = "sku"
      }
      if (!canonicalId && inv.storeId) {
        const named = aliasIndex.get(`${inv.storeId}::${li.productName.toLowerCase()}`)
        if (named && !refused({ ...li, vendorName: inv.vendorName }, named, true)) {
          canonicalId = named
          source = "alias"
        }
      }
      if (!canonicalId) {
        const known = nameIndex.get(productNameKey(li.productName))
        // A different invoice unit (CS vs LB) would cost the line on another
        // basis than the ingredient's history; that one is for a person.
        const otherCode = known && li.sku && [...known.skus].some((s) => s !== li.sku && skuIndex.has(`${vendor}::${s}`))
        // Nor when this vendor bills the same words under another code: KEVIDKO
        // prints one name on its 6x6, 9x6 and 9x9 boxes.
        if (known && !otherCode && !refused({ ...li, vendorName: inv.vendorName }, known.canonicalId) && (!li.unit || known.units.size === 0 || known.units.has(li.unit.toUpperCase()))) {
          canonicalId = known.canonicalId
          source = "name"
        }
      }

      if (canonicalId && source) {
        links.push({ id: li.id, canonicalIngredientId: canonicalId, matchSource: source })
        touchedCanonicals.add(canonicalId)
        if (source === "sku") matchedBySku++
        else if (source === "alias") matchedByAlias++
        else matchedByName++
      } else {
        unmatched++
      }
    }
  }

  // Every link in one statement (it was one UPDATE per line, which on a
  // 40-line Sysco bill was 40 round trips and the slowest part of a sync).
  await linkLineItems(links, now)

  // Now that new line items are linked, refresh each touched canonical's
  // cost-per-recipe-unit from its most recent matched line (respects costLocked).
  let costsUpdated = 0
  for (const canonicalId of touchedCanonicals) {
    try {
      const res = await recomputeCanonicalCost(canonicalId)
      if (res.status === "updated") costsUpdated++
    } catch (e) {
      console.warn("[matchNewLineItems] recomputeCanonicalCost failed:", e)
    }
  }

  return { matchedBySku, matchedByAlias, matchedByName, unmatched, costsUpdated }
}

/** How far back a newly learned code reaches: older bills price nothing any more. */
const EARLIER_LINES_DAYS = 90

/**
 * Lines left unlinked because their vendor code was not known when their bill
 * was read, linked once it is (#577). Teaching a code by hand already does
 * this; a code the matcher learned did not, so the bill that came first stayed
 * unlinked for good.
 *
 * Only a line whose case holds what a linked line of the same code holds: the
 * matcher leaves a misread pack unlinked on purpose, and linking it here would
 * undo that. Returns how many lines were linked.
 */
export async function linkEarlierLines(accountId: string): Promise<number> {
  const invoice = { accountId, status: { in: [...PRICED_INVOICE_STATUSES] } }
  const since = new Date(Date.now() - EARLIER_LINES_DAYS * 86_400_000)
  const select = {
    id: true,
    lineNumber: true,
    sku: true,
    productName: true,
    unit: true,
    packSize: true,
    unitSize: true,
    unitSizeUom: true,
    canonicalIngredientId: true,
    invoice: { select: { vendorName: true, status: true, reviewReasons: true } },
  } as const
  const waiting = (
    await prisma.invoiceLineItem.findMany({ where: { canonicalIngredientId: null, sku: { not: null }, invoice: { ...invoice, createdAt: { gte: since } } }, select })
  ).filter((li) => li.sku && !isDepositRow(li) && isLinePriceable(li.invoice, li.lineNumber))
  if (waiting.length === 0) return 0

  const learned = await prisma.ingredientSkuMatch.findMany({
    where: { accountId, sku: { in: [...new Set(waiting.map((li) => li.sku!))] } },
    select: { vendorKey: true, sku: true, canonicalIngredientId: true },
  })
  if (learned.length === 0) return 0
  const itemOf = new Map(learned.map((m) => [`${m.vendorKey}::${m.sku}`, m.canonicalIngredientId]))
  const codeOf = (li: { sku: string | null; invoice: { vendorName: string } }) => `${vendorMatchKey(li.invoice.vendorName)}::${li.sku}`

  const linked = (
    await prisma.invoiceLineItem.findMany({
      where: {
        sku: { in: [...new Set(learned.map((m) => m.sku))] },
        canonicalIngredientId: { in: [...new Set(learned.map((m) => m.canonicalIngredientId))] },
        invoice,
      },
      select,
    })
  ).filter((li) => isLinePriceable(li.invoice, li.lineNumber))

  const links: LineLink[] = []
  for (const li of waiting) {
    const item = itemOf.get(codeOf(li))
    if (!item) continue
    const agrees = linked.some(
      (known) =>
        known.canonicalIngredientId === item &&
        codeOf(known) === codeOf(li) &&
        known.unit != null &&
        known.packSize != null &&
        known.unitSize != null &&
        samePackShape(li, {
          unit: known.unit.trim().toUpperCase(),
          packSize: known.packSize,
          unitSize: known.unitSize,
          unitSizeUom: known.unitSizeUom ?? "",
        }),
    )
    if (agrees) links.push({ id: li.id, canonicalIngredientId: item, matchSource: "sku" })
  }
  const written = await linkLineItems(links, new Date())
  for (const item of new Set(links.map((l) => l.canonicalIngredientId))) await recomputeCanonicalCost(item)
  return written
}

export type LineLink = { id: string; canonicalIngredientId: string; matchSource: string }

/**
 * Link many invoice lines to their ingredients in one
 * `UPDATE ... FROM (VALUES ...)`. Only lines still unmatched are touched, so a
 * line someone matched by hand in the meantime keeps their pick. Returns the
 * number of rows written.
 */
export async function linkLineItems(links: LineLink[], matchedAt: Date): Promise<number> {
  if (links.length === 0) return 0
  const values = Prisma.join(
    links.map((l) => Prisma.sql`(${l.id}::text, ${l.canonicalIngredientId}::text, ${l.matchSource}::text)`)
  )
  return prisma.$executeRaw`
    UPDATE "InvoiceLineItem" AS li SET
      "canonicalIngredientId" = v.cid,
      "matchSource" = v.src,
      "matchedAt" = ${matchedAt}::timestamp
    FROM (VALUES ${values}) AS v(id, cid, src)
    WHERE li."id" = v.id AND li."canonicalIngredientId" IS NULL`
}

/** Case, punctuation and spacing are noise in a product name, as in a vendor's. */
export function productNameKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
}

/**
 * Product name → ingredient, for the names in this batch that every line
 * matched by SKU or by hand has linked to the same one ingredient, with the
 * invoice units those lines came in. Names linked to more than one are dropped
 * rather than guessed at. Alias and name matches are left out on purpose: a
 * guess must not become the evidence for the next guess.
 */
async function loadUniqueProductNames(
  accountId: string,
  productNames: string[]
): Promise<Map<string, { canonicalId: string; units: Set<string>; skus: Set<string> }>> {
  const out = new Map<string, { canonicalId: string; units: Set<string>; skus: Set<string> }>()
  const names = [...new Set(productNames.map((n) => n.trim()).filter(Boolean))]
  if (names.length === 0) return out
  const rows = await prisma.invoiceLineItem.groupBy({
    by: ["productName", "canonicalIngredientId", "unit", "sku"],
    where: {
      canonicalIngredientId: { not: null },
      matchSource: { in: ["sku", "manual"] },
      productName: { in: names, mode: "insensitive" },
      invoice: { accountId },
    },
  })
  const owners = new Map<string, { canonicals: Set<string>; units: Set<string>; skus: Set<string> }>()
  for (const r of rows) {
    if (!r.canonicalIngredientId) continue
    const key = productNameKey(r.productName)
    if (!key) continue
    const entry = owners.get(key) ?? { canonicals: new Set<string>(), units: new Set<string>(), skus: new Set<string>() }
    entry.canonicals.add(r.canonicalIngredientId)
    if (r.unit) entry.units.add(r.unit.toUpperCase())
    if (r.sku) entry.skus.add(r.sku)
    owners.set(key, entry)
  }
  for (const [key, entry] of owners) {
    if (entry.canonicals.size === 1) {
      out.set(key, { canonicalId: [...entry.canonicals][0], units: entry.units, skus: entry.skus })
    }
  }
  return out
}
