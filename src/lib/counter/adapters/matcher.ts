import { prisma } from "@/lib/prisma"
import { classify, guardSection, type StreamedSections } from "@/lib/counter/adapters/types"
import { mapReady, empty, type SectionData } from "@/lib/counter/section-data"
import { priceMoveWindows } from "@/lib/counter/price-move"
import { LINE_SELECT, loadMatcherInputs } from "@/lib/matcher-load"
import { findStatementInvoices } from "@/lib/matcher-run"
import { money } from "@/lib/counter/format"
import { shortStoreName } from "@/lib/checks/names"
import {
  CANDIDATE_DAYS,
  DIVE_MONTHS,
  answerOf,
  buildDive,
  buildShelf,
  summaryOf,
  type DiveData,
  type MatcherItem,
  type MatcherLine,
  type MatcherSummary,
  type Proposals,
  type ShelfItem,
} from "@/lib/counter/matcher"

/**
 * Monitoring › Agents › Matcher — the owner's items as a shelf, one tag per
 * vendor that sells each, including vendors whose lines are not linked yet but
 * look like the same product. The proposing is `@/lib/counter/matcher`; this
 * file only reads.
 *
 * ## Tenancy
 *
 * `accountId` is the boundary (`auth-scope.ts`). `CanonicalIngredient`,
 * `Invoice` and `IngredientMatchDecision` carry it; an `InvoiceLineItem`
 * reaches it through its invoice; a `StockCountLine` through its count's store
 * and its ingredient; a `RecipeIngredient` through its ingredient. Every query
 * below filters on it. The page reads it from the session and passes it in.
 *
 * ## Queries (docs/query-rules.md)
 *
 * The shelf is four reads, run together: the account's items, its linked
 * lines and its unlinked lines over the last `CANDIDATE_DAYS`, and the
 * auto-match ladder's pending suggestions. The deep dive adds three, for the
 * selected item only, started at the same time as the shelf when the address
 * names the item: its linked lines over `DIVE_MONTHS`, the recipes that use
 * it, and its newest count lines. Seven in all; nothing in a loop.
 */

export interface MatcherInput {
  accountId: string
  /** `?item=`: the item whose deep dive loads. The first on the shelf when absent. */
  itemId: string | null
  today: Date
}

export interface MatcherHead {
  answer: string
  figures: Array<{ label: string; value: string; sub: string }>
  summary: MatcherSummary
}

export interface MatcherShelf {
  items: ShelfItem[]
  selectedId: string | null
}

export interface MatcherLeftovers {
  newProducts: Array<{ key: string; vendor: string; name: string; lines: number; spend: string }>
  /** What the Matcher and the auto-match did by themselves, newest first, each with Undo. */
  autoLinks: Array<{ id: string; product: string; vendor: string; item: string; made: boolean; lines: number; when: string }>
  /** Invoices that are really statements (every line an invoice number). */
  statements: Array<{ id: string; vendor: string; number: string; total: string }>
  summary: MatcherSummary
}

export interface MatcherSections {
  head: SectionData<MatcherHead>
  shelf: SectionData<MatcherShelf>
  dive: SectionData<DiveData>
  leftovers: SectionData<MatcherLeftovers>
}


interface ShelfData {
  autoLinks: Array<{
    id: string
    layer: string
    vendorName: string
    productName: string
    linkedLineItemCount: number
    createdAt: Date
    canonicalIngredient: { name: string }
  }>
  statements: Awaited<ReturnType<typeof findStatementInvoices>>
  items: MatcherItem[]
  linked: MatcherLine[]
  unlinked: MatcherLine[]
  proposals: Proposals
  shelf: ShelfItem[]
  summary: MatcherSummary
  day: Date
}

/** How many automatic links the page lists, newest first. */
const AUTO_LINKS_SHOWN = 12

async function loadShelf(accountId: string, today: Date): Promise<ShelfData> {
  const [{ items, linked, unlinked, proposals, day }, autoLinks] = await Promise.all([
    loadMatcherInputs(accountId, today),
    prisma.ingredientMatchDecision.findMany({
      where: { accountId, status: "APPLIED", canonicalIngredient: { accountId } },
      orderBy: { createdAt: "desc" },
      take: AUTO_LINKS_SHOWN,
      select: {
        id: true,
        layer: true,
        vendorName: true,
        productName: true,
        linkedLineItemCount: true,
        createdAt: true,
        canonicalIngredient: { select: { name: true } },
      },
    }),
  ])
  const statements = await findStatementInvoices(accountId, unlinked.map((l) => l.id))
  return {
    autoLinks,
    statements,
    items,
    linked,
    unlinked,
    proposals,
    shelf: buildShelf(items, proposals, linked),
    summary: summaryOf(unlinked, proposals),
    day,
  }
}

interface DiveReads {
  lines: Array<MatcherLine & { matchSource: string | null; matchedAt: Date | null }>
  uses: string[]
  onHand: Array<{ store: string; qty: number; at: Date }>
}

async function loadDive(accountId: string, itemId: string, today: Date): Promise<DiveReads> {
  const { day } = priceMoveWindows(today)
  const from = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() - (DIVE_MONTHS - 1), 1))
  const [lines, uses, counts] = await Promise.all([
    prisma.invoiceLineItem.findMany({
      where: {
        canonicalIngredientId: itemId,
        quantity: { not: 0 },
        invoice: { accountId, invoiceDate: { gte: from, lte: day } },
      },
      select: { ...LINE_SELECT, matchSource: true, matchedAt: true },
    }),
    prisma.recipeIngredient.findMany({
      where: { canonicalIngredientId: itemId, canonicalIngredient: { accountId } },
      select: { recipe: { select: { itemName: true } } },
      take: 40,
    }),
    // The newest count lines for this item; the newest per store is kept below.
    prisma.stockCountLine.findMany({
      where: {
        canonicalIngredientId: itemId,
        canonicalIngredient: { accountId },
        stockCount: { store: { accountId } },
      },
      orderBy: { stockCount: { countedAt: "desc" } },
      take: 20,
      select: { qtyInRecipeUnit: true, stockCount: { select: { countedAt: true, store: { select: { name: true } } } } },
    }),
  ])
  const perStore = new Map<string, { store: string; qty: number; at: Date }>()
  for (const c of counts) {
    const store = shortStoreName(c.stockCount.store.name)
    if (!perStore.has(store)) perStore.set(store, { store, qty: c.qtyInRecipeUnit, at: c.stockCount.countedAt })
  }
  return {
    lines,
    uses: [...new Set(uses.map((u) => u.recipe.itemName))].sort((a, b) => a.localeCompare(b)),
    onHand: [...perStore.values()],
  }
}

/* -- sections --------------------------------------------------------- */

function headOf(d: ShelfData): MatcherHead {
  const s = d.summary
  return {
    answer: answerOf(s),
    summary: s,
    figures: [
      {
        label: "Not linked yet",
        value: money(s.unlinkedSpend),
        sub: `${s.unlinkedLines.toLocaleString("en-US")} lines, last ${CANDIDATE_DAYS} days`,
      },
      {
        label: "One click to link",
        value: money(s.linkSpend),
        sub: `${s.linkProducts} ${s.linkProducts === 1 ? "product" : "products"}, ${s.linkLines} lines`,
      },
      {
        label: "Need you",
        value: String(s.heldProducts + s.questionProducts),
        sub: `${s.heldProducts} held, ${s.questionProducts} ${s.questionProducts === 1 ? "question" : "questions"}`,
      },
    ],
  }
}

function leftoversOf(d: ShelfData): MatcherLeftovers {
  return {
    summary: d.summary,
    newProducts: d.proposals.newProducts.slice(0, 8).map((g) => ({
      key: g.key,
      vendor: g.vendor,
      name: g.name,
      lines: g.lines.length,
      spend: money(g.spend, { cents: true }),
    })),
    autoLinks: d.autoLinks.map((a) => ({
      id: a.id,
      product: a.productName,
      vendor: a.vendorName,
      item: a.canonicalIngredient.name,
      made: a.layer === "auto-new",
      lines: a.linkedLineItemCount,
      when: a.createdAt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Los_Angeles" }),
    })),
    statements: d.statements.map((st) => ({ id: st.id, vendor: st.vendor, number: st.number, total: money(st.total, { cents: true }) })),
  }
}

function diveOf(d: ShelfData, itemId: string, reads: DiveReads): SectionData<DiveData> {
  const item = d.items.find((i) => i.id === itemId)
  // An id that is not this account's item loads nothing: the queries above
  // filtered on the account, and the item list is the account's own.
  if (!item) return empty("no_match")
  const prices = d.proposals.prices.get(item.id)
  return {
    status: "ready",
    data: buildDive({
      item,
      unit: prices?.unit ?? null,
      usual: prices?.usual ?? null,
      lines: reads.lines,
      candidates: d.proposals.candidates.filter((c) => c.itemId === item.id),
      day: d.day,
      uses: reads.uses,
      onHand: reads.onHand,
    }),
  }
}

/* -- assembly --------------------------------------------------------- */

export function getMatcherSectionPromises(input: MatcherInput): StreamedSections<MatcherSections> {
  const { accountId, itemId, today } = input
  const dataP = classify(() => loadShelf(accountId, today), {
    retryAction: "retryMatcher",
    isEmpty: (d) => d.items.length === 0,
    emptyReason: "no_ingredients",
  })
  // The deep dive's own reads start now when the address names the item, so
  // they run beside the shelf's; otherwise they wait for the shelf's first item.
  const early = itemId ? loadDive(accountId, itemId, today) : null
  early?.catch(() => {})

  const s = <T,>(f: (d: ShelfData) => T) => guardSection(dataP.then((sd) => mapReady(sd, f)), "retryMatcher")

  const dive = guardSection(
    dataP.then(async (sd): Promise<SectionData<DiveData>> => {
      if (sd.status !== "ready" && sd.status !== "stale") return mapReady(sd, () => undefined as never)
      const id = itemId ?? sd.data.shelf[0]?.id ?? null
      if (!id) return empty("no_match")
      const reads = await (early ?? loadDive(accountId, id, today))
      return diveOf(sd.data, id, reads)
    }),
    "retryMatcher",
  )

  return {
    head: s(headOf),
    shelf: s((d) => ({ items: d.shelf, selectedId: itemId ?? d.shelf[0]?.id ?? null })),
    dive,
    leftovers: s(leftoversOf),
  }
}
