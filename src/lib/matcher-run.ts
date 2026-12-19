// The Matcher agent's own run: after each invoice sync, do what the Matcher
// page would otherwise wait for a click on.
//
//   1. Link. A look-alike the page marks "link" (names agree with a clear
//      margin, no name veto, the price per unit within 40% of the item's
//      usual) is linked when a second signal agrees: the auto-match ladder's
//      own suggestion named the same item, or the word agreement alone is
//      very high (SURE_SCORE). "Held" and "question" look-alikes are left
//      for a person: a held one is a likely misread pack, a question one has
//      no comparable price or would link another vendor's lines by name.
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
import { isFeeLine, type LineGroup as MatcherGroup } from "@/lib/counter/matcher"
import { persistResolvedGroups } from "@/lib/ingredient-auto-match-persist"
import { syncCanonicalEmbedding } from "@/lib/ingredient-embedding-sync"
import type { ResolvedGroup } from "@/lib/ingredient-auto-match-core"

/** Word agreement high enough to link on its own (the page's bar is 0.6). */
export const SURE_SCORE = 0.8
/** Below this best agreement with every item, a product is new, not a near miss. */
export const NEW_MAX = 0.3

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

export interface MatcherRunResult {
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

function toResolved(
  g: MatcherGroup,
  canonicalIngredientId: string,
  layer: "auto-matcher" | "auto-new",
  score: number,
): ResolvedGroup | null {
  const lines = g.lines.filter((l) => l.canonicalIngredientId === null)
  if (lines.length === 0) return null
  const sample = lines[0]
  return {
    group: {
      groupKey: g.ladderKeys[0] ?? g.key,
      vendorName: sample.invoice.vendorName,
      productName: sample.productName,
      unit: sample.unit,
      sku: g.sku,
      storeId: sample.invoice.storeId,
      lineItemIds: lines.map((l) => l.id),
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
}

export async function runMatcherAgent(input: {
  accountId: string
  ownerId: string
  today?: Date
}): Promise<MatcherRunResult> {
  const { accountId, ownerId } = input
  const result: MatcherRunResult = {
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
  let undone: Array<{ groupKey: string; canonicalIngredientId: string }> = []
  try {
    undone = await prisma.ingredientMatchDecision.findMany({
      where: { accountId, status: "UNDONE" },
      select: { groupKey: true, canonicalIngredientId: true },
    })
  } catch (e) {
    console.warn("[matcher-run] could not read undone links; linking nothing this run:", e)
    return result
  }
  const undonePairs = new Set(undone.map((d) => `${d.groupKey}\u0000${d.canonicalIngredientId}`))
  const undoneGroups = new Set(undone.map((d) => d.groupKey))
  const keysOf = (g: MatcherGroup) => (g.ladderKeys.length > 0 ? g.ladderKeys : [g.key])

  // 1. Link the sure look-alikes.
  const links: ResolvedGroup[] = []
  for (const c of proposals.candidates) {
    if (c.status !== "link") {
      result.leftForYou++
      continue
    }
    if (!(c.suggested || c.score >= SURE_SCORE)) {
      result.leftForYou++
      continue
    }
    if (keysOf(c.group).some((k) => undonePairs.has(`${k}\u0000${c.itemId}`))) {
      result.leftForYou++
      continue
    }
    const r = toResolved(c.group, c.itemId, "auto-matcher", c.score)
    if (r) links.push(r)
  }

  // 2. New products: create once per name, reusing an item of that exact name.
  const itemByName = new Map(items.map((i) => [newItemName(i.name), i.id]))
  const creates: ResolvedGroup[] = []
  for (const g of proposals.newProducts) {
    if ((g.bestScore ?? 1) >= NEW_MAX) continue
    if (g.lines.some((l) => isFeeLine(l)) || !readableProductName(g.name)) continue
    if (!(g.spend > 0)) continue
    if (keysOf(g).some((k) => undoneGroups.has(k))) continue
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
    const r = toResolved(g, id, "auto-new", g.bestScore ?? 0)
    if (r) creates.push(r)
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
