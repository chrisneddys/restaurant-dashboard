import { prisma } from "@/lib/prisma"
import { classify, guardSection, type StreamedSections } from "@/lib/counter/adapters/types"
import { mapReady, empty, type SectionData } from "@/lib/counter/section-data"
import { priceMoveWindows } from "@/lib/counter/price-move"
import { disagrees } from "@/lib/counter/adapters/ingredient"
import { money } from "@/lib/counter/format"
import {
  CANDIDATE_DAYS,
  DIVE_MONTHS,
  answerOf,
  buildDive,
  buildShelf,
  proposeMatches,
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
  summary: MatcherSummary
}

export interface MatcherSections {
  head: SectionData<MatcherHead>
  shelf: SectionData<MatcherShelf>
  dive: SectionData<DiveData>
  leftovers: SectionData<MatcherLeftovers>
}

const LINE_SELECT = {
  id: true,
  canonicalIngredientId: true,
  sku: true,
  productName: true,
  quantity: true,
  unit: true,
  packSize: true,
  unitSize: true,
  unitSizeUom: true,
  unitPrice: true,
  extendedPrice: true,
  invoice: { select: { invoiceDate: true, vendorName: true, storeId: true } },
} as const

interface ShelfData {
  items: MatcherItem[]
  linked: MatcherLine[]
  unlinked: MatcherLine[]
  proposals: Proposals
  shelf: ShelfItem[]
  summary: MatcherSummary
  day: Date
}

async function loadShelf(accountId: string, today: Date): Promise<ShelfData> {
  const { day, since, volumeSince } = priceMoveWindows(today)
  const [canonicals, windowLines, suggestions] = await Promise.all([
    prisma.canonicalIngredient.findMany({
      where: { accountId },
      select: {
        id: true,
        name: true,
        category: true,
        recipeUnit: true,
        // The conversion booked costs apply: the first learned match, as in `loadPriceMovesUncached`.
        skuMatches: { take: 1, select: { conversionFactor: true, fromUnit: true, toUnit: true } },
      },
    }),
    // ONE read of the window's lines, split on `canonicalIngredientId` below:
    // the linked and unlinked reads had the same filters and columns, and each
    // dragged its own copy of the invoice join.
    prisma.invoiceLineItem.findMany({
      where: {
        quantity: { not: 0 },
        invoice: { accountId, invoiceDate: { gte: since, lte: day } },
      },
      select: LINE_SELECT,
    }),
    prisma.ingredientMatchDecision.findMany({
      where: { accountId, status: "SUGGESTED", canonicalIngredient: { accountId } },
      select: { groupKey: true, canonicalIngredientId: true, confidence: true, layer: true },
    }),
  ])

  const linked = windowLines.filter((l) => l.canonicalIngredientId !== null)
  const unlinked = windowLines.filter((l) => l.canonicalIngredientId === null)

  const items: MatcherItem[] = canonicals.map((c) => {
    const m = c.skuMatches?.[0]
    return {
      id: c.id,
      name: c.name,
      category: c.category,
      recipeUnit: c.recipeUnit,
      conversion: m ? { conversionFactor: m.conversionFactor, fromUnit: m.fromUnit, toUnit: m.toUnit } : undefined,
    }
  })
  const proposals = proposeMatches({
    items,
    linked,
    unlinked,
    suggestions: suggestions.map((s) => ({ groupKey: s.groupKey, canonicalIngredientId: s.canonicalIngredientId, score: s.confidence, layer: s.layer })),
    volumeSince,
    conflict: disagrees,
  })
  return {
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
    const store = c.stockCount.store.name.replace(/^.*?\s[-–]\s/, "")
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
