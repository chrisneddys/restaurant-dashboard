// The Matcher agent's own run: after each invoice sync, do what the Matcher
// page would otherwise wait for a click on.
//
//   0. Look back. The Matcher's own earlier links are read against today's
//      name rules, and one that joins two kinds of thing (a cup linked to a
//      lid) is taken back, with the vendor code it taught, before that code links the next
//      bill. A link a person made or confirmed is never touched.
//   1. Link. A look-alike the page marks "link" (names agree with a clear
//      margin, no name veto, the price per unit within 40% of the item's
//      usual) is linked when a second signal agrees: the auto-match ladder's
//      own suggestion named the same item, or the word agreement alone is
//      very high (SURE_SCORE), or both names state the same "A x B" size.
//      "Held" and "question" look-alikes are left for a person: a held one is
//      a likely misread pack, a question one has no comparable price or would
//      link another vendor's lines by name. Of those, only the lines the
//      Matcher found safe by themselves (`safeLineIds`) are linked.
//   2. Create. A product that looks like none of the owner's items (its best
//      word agreement with ANY item, vetoed ones included, under NEW_MAX) and
//      has a readable product name becomes a new item, named as the invoice
//      names it, and its lines link to it. Fees, credits, discounts and
//      numbers-only names (a statement's invoice numbers) never become items.
//   3. Check. Invoices whose every line is a bare number are statements or
//      receipts saved as invoices; they are reported, not changed.
//
// Writes go through the ladder's write-back (persistResolvedGroups): lines
// linked, the vendor code or store name alias learned, an APPLIED decision
// recorded with layer `auto-matcher` / `auto-new`, the item's cost
// re-derived. Every query is filtered by `accountId`. Never throws.

import { prisma } from "@/lib/prisma"
import { loadMatcherInputs } from "@/lib/matcher-load"
import { refusalsOf } from "@/lib/ingredient-refusals"
import { isFeeLine, nameTokens, type LineGroup as MatcherGroup } from "@/lib/counter/matcher"
import { withdrawAutoLink } from "@/lib/withdraw-auto-link"
import { differentKinds } from "@/lib/product-name-conflict"
import { logger } from "@/lib/logger"
import { persistResolvedGroups } from "@/lib/ingredient-auto-match-persist"
import { syncCanonicalEmbedding } from "@/lib/ingredient-embedding-sync"
import { buildGroupKey, type ResolvedGroup } from "@/lib/ingredient-auto-match-core"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"

/** Word agreement high enough to link on its own (the page's bar is 0.6). */
export const SURE_SCORE = 0.8
/** Below this best agreement with every item, a product is new, not a near miss. */
export const NEW_MAX = 0.3

/** The fewest items an account must have before the run makes new ones. */
export const MIN_SHELF = 20
/** The most new items one run makes; the rest wait for the next sync. */
export const MAX_NEW_PER_RUN = 10

/** The most products whose own links one run takes back: more than this is a bad rule, not bad links. */
export const MAX_WITHDRAWN_PER_RUN = 5
/** The automatic layers that judged a pair by its name. `auto-new` made its own item, `auto-exact` is the same name. */
const JUDGED_LAYERS = ["auto-matcher", "auto-vector", "auto-llm"]

/** Lines that are money, not a product. */
const NOT_A_PRODUCT =
  /\b(discount|credit|memo|return|refund|adjust\w*|misc\w*|freight|surcharge|charge|fee|deposit|crv|tax|delivery|rebate|allowance|unnamed)\b/i

/** A name a person could recognise a product by: words, not just a code. */
export function readableProductName(name: string): boolean {
  const t = name.trim()
  if (t === "" || /^[\d\s\-./#]+$/.test(t)) return false
  if (NOT_A_PRODUCT.test(t)) return false
  return (t.match(/[a-z]{3,}/gi) ?? []).length >= 2
}

/** How a new item is named: the invoice's own words, tidied. */
export function newItemName(name: string): string {
  return name.replace(/\s+/g, " ").trim().toLowerCase()
}

/**
 * Take back the automatic links whose two names are different kinds of thing,
 * a cup on a lid. Only that rule: a size or colour an owner chose to merge
 * into one item is their call. Only links with a vendor code, because the code
 * says whether a person has since confirmed it: `confirmedAt` later than every
 * automatic link of that code is a person's yes. Never throws; past the limit
 * it changes nothing and says so.
 */
async function withdrawWrongLinks(accountId: string): Promise<number> {
  let withdrawn = 0
  try {
    const live = await prisma.ingredientMatchDecision.findMany({
      where: { accountId, status: "APPLIED", sku: { not: null }, layer: { in: JUDGED_LAYERS } },
      select: { id: true, vendorName: true, sku: true, productName: true, canonicalIngredientId: true, createdAt: true, canonicalIngredient: { select: { name: true } } },
    })
    const wrong = live.filter((d) => differentKinds(d.productName, d.canonicalIngredient.name))
    if (wrong.length === 0) return 0
    const taught = await prisma.ingredientSkuMatch.findMany({
      where: { accountId, sku: { in: wrong.map((d) => d.sku as string) } },
      select: { vendorKey: true, sku: true, canonicalIngredientId: true, confirmedAt: true },
    })
    const codeOf = (vendorKey: string, sku: string | null, itemId: string) => `${vendorKey}\u0000${sku}\u0000${itemId}`
    const codeOfLink = (d: (typeof live)[number]) => codeOf(vendorMatchKey(d.vendorName), d.sku, d.canonicalIngredientId)
    const lastAuto = new Map<string, number>()
    for (const d of live) lastAuto.set(codeOfLink(d), Math.max(lastAuto.get(codeOfLink(d)) ?? 0, d.createdAt.getTime()))
    const byPerson = new Set(
      taught
        .map((t) => ({ code: codeOf(t.vendorKey, t.sku, t.canonicalIngredientId), at: t.confirmedAt.getTime() }))
        .filter((t) => t.at > (lastAuto.get(t.code) ?? Infinity))
        .map((t) => t.code),
    )
    const toTake = wrong.filter((d) => !byPerson.has(codeOfLink(d)))
    const products = new Set(toTake.map(codeOfLink))
    if (products.size > MAX_WITHDRAWN_PER_RUN) {
      logger.error("[matcher-run] too many earlier links look wrong at once; leaving them all for a person")
      return 0
    }
    const done = new Set<string>()
    for (const d of toTake) if ((await withdrawAutoLink(accountId, d.id)) !== null) done.add(codeOfLink(d))
    withdrawn = done.size
  } catch (e) {
    console.warn("[matcher-run] could not check the earlier links:", e)
  }
  return withdrawn
}

export interface MatcherRunResult {
  /** Its own earlier links it took back: the names are different products. */
  withdrawnProducts: number
  linkedProducts: number
  linkedLines: number
  createdItems: number
  createdLines: number
  /** Look-alikes left for a person: held for price, or with a question. */
  leftForYou: number
  /** Invoices that look like statements (every line a bare number). */
  statements: Array<{ id: string; vendor: string; number: string; total: number }>
  failed: number
}

/**
 * One write per thing `persistResolvedGroups` can remember: with a vendor
 * code, one per exact code; without, one per (store, exact name), because the
 * alias it learns is that store's. A line with neither a code nor a store
 * cannot be remembered, so it would relink every run: it is left alone, as
 * the page's own `linkTargets` leaves it.
 */
function toResolved(
  g: MatcherGroup,
  canonicalIngredientId: string,
  layer: "auto-matcher" | "auto-new",
  score: number,
): ResolvedGroup[] {
  const parts = new Map<string, ResolvedGroup>()
  for (const l of g.lines) {
    if (l.canonicalIngredientId !== null) continue
    const sku = l.sku !== null && l.sku.trim() !== "" ? l.sku : null
    if (!sku && !l.invoice.storeId) continue
    const key = sku ? `sku\u0000${sku}` : `name\u0000${l.invoice.storeId}\u0000${l.productName}`
    let part = parts.get(key)
    if (!part) {
      part = {
        group: {
          groupKey: buildGroupKey(normalizeVendorName(l.invoice.vendorName), l.productName),
          vendorName: l.invoice.vendorName,
          productName: l.productName,
          unit: l.unit,
          sku,
          storeId: l.invoice.storeId,
          lineItemIds: [],
        },
        canonicalIngredientId,
        layer,
        confidence: score,
        topScore: score,
        margin: null,
        candidates: null,
        model: null,
        reasoning: layer === "auto-new" ? "Looked like none of your items, so the Matcher made a new one." : null,
      }
      parts.set(key, part)
    }
    part.group.lineItemIds.push(l.id)
  }
  return [...parts.values()]
}

export async function runMatcherAgent(input: {
  accountId: string
  ownerId: string
  today?: Date
}): Promise<MatcherRunResult> {
  const { accountId, ownerId } = input
  const result: MatcherRunResult = {
    withdrawnProducts: await withdrawWrongLinks(accountId),
    linkedProducts: 0,
    linkedLines: 0,
    createdItems: 0,
    createdLines: 0,
    leftForYou: 0,
    statements: [],
    failed: 0,
  }

  let data: Awaited<ReturnType<typeof loadMatcherInputs>>
  try {
    data = await loadMatcherInputs(accountId, input.today ?? new Date())
  } catch (e) {
    console.warn("[matcher-run] could not load the Matcher's data:", e)
    return result
  }
  const { proposals, items, unlinked } = data

  // A person's Undo is a standing "no": never relink that group to that item,
  // and never make a new item for a group a person has undone at all.
  let undone: Array<{ groupKey: string; vendorName: string; sku: string | null; productName: string; canonicalIngredientId: string }> = []
  try {
    undone = await prisma.ingredientMatchDecision.findMany({
      where: { accountId, status: "UNDONE" },
      select: { groupKey: true, vendorName: true, sku: true, productName: true, canonicalIngredientId: true },
    })
  } catch (e) {
    console.warn("[matcher-run] could not read undone links; linking nothing this run:", e)
    return result
  }
  const undonePairs = new Set(undone.map((d) => `${d.groupKey}\u0000${d.canonicalIngredientId}`))
  // The key holds one exact wording; this also knows other spellings and the item number.
  const refusedLine = refusalsOf(undone)
  const refused = (g: MatcherGroup, itemId: string) =>
    g.spellings.some((productName) => refusedLine({ vendorName: g.vendor, sku: g.sku, productName }, itemId))
  const undoneGroups = new Set(undone.map((d) => d.groupKey))
  const keysOf = (g: MatcherGroup) => (g.ladderKeys.length > 0 ? g.ladderKeys : [g.key])

  // 1. Link the sure look-alikes.
  const links: ResolvedGroup[] = []
  for (const c of proposals.candidates) {
    const safe = c.status === "link" ? c.group.lines : c.group.lines.filter((l) => c.safeLineIds.includes(l.id))
    if (safe.length === 0) {
      result.leftForYou++
      continue
    }
    if (!(c.suggested || c.sizeAgrees || c.score >= SURE_SCORE)) {
      result.leftForYou++
      continue
    }
    if (keysOf(c.group).some((k) => undonePairs.has(`${k}\u0000${c.itemId}`)) || refused(c.group, c.itemId)) {
      result.leftForYou++
      continue
    }
    const partial = safe.length < c.group.lines.length
    if (partial) result.leftForYou++
    const parts = toResolved({ ...c.group, lines: safe }, c.itemId, "auto-matcher", c.score)
    // A learned code links every later bill with no price check, the misread
    // ones left here included. Until all its bills agree, each is judged alone.
    links.push(...(partial ? parts.map((p) => ({ ...p, learn: false })) : parts))
  }

  // 2. New products: create once per name, reusing an item of that exact name.
  const itemByName = new Map(items.map((i) => [newItemName(i.name), i.id]))
  const creates: ResolvedGroup[] = []
  // An account with almost no items has nothing to compare against: every
  // product would look new. Items are only made once there is a real shelf.
  const canCreate = items.length >= MIN_SHELF
  const madeTokens: Array<Set<string>> = []
  for (const g of canCreate ? proposals.newProducts : []) {
    if (result.createdItems >= MAX_NEW_PER_RUN) break
    if ((g.bestScore ?? 1) >= NEW_MAX) continue
    // The ladder (meaning, not just words) thinks this is one of the owner's
    // items: an abbreviation such as "CHKN BRST" shares no word with
    // "chicken breast". That is a question for a person, never a new item.
    if (g.ladderKeys.some((k) => data.suggestedKeys.has(k))) continue
    // Two vendors' spellings of one new product must not become two items.
    const tokens = nameTokens(g.name)
    const shared = (other: Set<string>) => [...tokens].filter((t) => other.has(t)).length
    if (madeTokens.some((m) => shared(m) >= 2) && !itemByName.has(newItemName(g.name))) continue
    if (g.lines.some((l) => isFeeLine(l)) || !readableProductName(g.name)) continue
    if (!(g.spend > 0)) continue
    if (keysOf(g).some((k) => undoneGroups.has(k)) || undone.some((d) => refused(g, d.canonicalIngredientId))) continue
    const name = newItemName(g.name)
    let id = itemByName.get(name)
    if (!id) {
      try {
        const sample = g.lines[0]
        const created = await prisma.canonicalIngredient.create({
          data: {
            ownerId,
            accountId,
            name,
            defaultUnit: (sample.unit ?? "").trim().toLowerCase() || "each",
            category: null,
          },
          select: { id: true },
        })
        id = created.id
        itemByName.set(name, id)
        result.createdItems++
        madeTokens.push(tokens)
        try {
          await syncCanonicalEmbedding(id)
        } catch (e) {
          console.warn(`[matcher-run] embedding for new item ${id} failed:`, e)
        }
      } catch (e) {
        console.warn(`[matcher-run] could not create an item for "${g.name}":`, e)
        result.failed += g.lines.length
        continue
      }
    }
    creates.push(...toResolved(g, id, "auto-new", g.bestScore ?? 0))
  }

  if (links.length + creates.length > 0) {
    const persisted = await persistResolvedGroups({ accountId, ownerId, resolved: [...links, ...creates], shadow: false })
    result.failed += persisted.failed
    for (const r of persisted.applied) {
      if (r.layer === "auto-new") result.createdLines += r.group.lineItemIds.length
      else {
        result.linkedProducts++
        result.linkedLines += r.group.lineItemIds.length
      }
    }
  }

  // 3. Statements saved as invoices: every line a bare number.
  try {
    result.statements = await findStatementInvoices(accountId, unlinked.map((l) => l.id))
  } catch (e) {
    console.warn("[matcher-run] statement check failed:", e)
  }

  return result
}

/**
 * Invoices holding any of these lines whose every line is a bare number: a
 * vendor statement or payment receipt (it lists invoice numbers) saved as an
 * invoice, so its total is counted as a purchase. Reported, never changed.
 */
export async function findStatementInvoices(
  accountId: string,
  lineIds: string[],
): Promise<MatcherRunResult["statements"]> {
  if (lineIds.length === 0) return []
  const rows = await prisma.invoice.findMany({
    where: { accountId, status: { not: "REJECTED" }, lineItems: { some: { id: { in: lineIds } } } },
    select: { id: true, vendorName: true, invoiceNumber: true, totalAmount: true, lineItems: { select: { productName: true } } },
  })
  return rows
    .filter((inv) => {
      const names = inv.lineItems.map((l) => l.productName.trim())
      return names.length >= 2 && names.every((n) => /^\d{4,}$/.test(n))
    })
    .map((inv) => ({ id: inv.id, vendor: inv.vendorName, number: inv.invoiceNumber, total: inv.totalAmount }))
}
