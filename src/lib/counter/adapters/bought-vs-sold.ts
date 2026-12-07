import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { getAccountStores } from "@/lib/account-stores"
import { UNCONVERTED_UNIT } from "@/lib/inventory/anchor-line"
import { countWeekStart } from "@/lib/inventory/count-week"
import { convertDelivered } from "@/lib/inventory/usage-math"
import { businessDay, businessWallClock } from "@/lib/counter/business-date"
import { layersFor } from "@/lib/counter/count-layers"
import { plainName } from "@/lib/counter/plain-names"
import { shortStoreName } from "@/lib/checks/names"
import {
  CANCELED_STATUS, bucketKey, buildSpan, buildUseBook, expectedUse,
  type BillLine, type BvsScope, type CountMark, type CountRef, type ItemInfo, type RecipeBook,
  type SoldAddOnRow, type SoldItemRow, type Use,
} from "@/lib/counter/bought-vs-sold"
import { LAST_4_WEEKS, listWords } from "@/lib/counter/bought-vs-sold-words"
import { classify, guardSection, type StreamedSections } from "./types"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * Inventory — Summary: bought versus sold for a count week, the company
 * first and then each store. The arithmetic is `counter/bought-vs-sold.ts`;
 * this file loads its rows.
 *
 * One load covers the widest span the page offers (this week and the four
 * before it) and every store; a week, "last 4 weeks" and a store are slices
 * of it in memory (docs/query-rules.md 1 and 2). Ten reads, none in a loop: six
 * start together (stores, the count list, counts, recipes, the two recipe
 * links), then four more together (orders, their add-ons, bills, each store's
 * first order). Orders wait for the counts because a store's week is cut at
 * the minute of its count. Orders are summed
 * in the database per store and stretch of time; the daily summary tables
 * cannot answer this (no add-ons, no cancelled flag, no time of day).
 *
 * Tenancy: every read carries `accountId`: stores and the count list
 * directly, counts and links through `store: { accountId }`, bills through
 * `invoice: { accountId }`, orders by the account's own store ids.
 */

const DAY_MS = 86_400_000
/** Complete weeks offered before the one in progress. */
const WEEKS_BACK = 4
/** Bills are read this far before the oldest week shown: `buildSpan` looks eight weeks back for "on file". */
const BILLS_BEFORE_DAYS = 56

export type BvsWeekOption = { key: string; label: string; inProgress: boolean }

export type BvsStoreWeek = {
  id: string
  name: string
  /** This week's finished count, whatever week is shown. Null when it is not in. */
  count: CountRef | null
}

export type BvsView = {
  weeks: BvsWeekOption[]
  /** The picked week's key, or `LAST_4_WEEKS`. */
  week: string
  /** "23–29 Nov". */
  label: string
  inProgress: boolean
  company: BvsScope
  stores: BvsScope[]
  thisWeek: BvsStoreWeek[]
  /**
   * The same figure the week before, per scope id ("all" or a store), for
   * "more or less than". Null on "last 4 weeks" and on the oldest week shown.
   */
  before: { label: string; basisDollars: Record<string, number | null> } | null
  /** Sold in the span with no recipe linked, so not in "sold". */
  unlinkedItems: number
  unlinkedAddOns: number
  /** Units on cancelled orders, left out of "sold". */
  canceledItems: number
  /** Known holes in the data that touch this span, in words. */
  gaps: Array<{ storeId: string | null; text: string }>
}

export type BoughtVsSoldSections = { summary: SectionData<BvsView | null> }

/** For a wall-clock reading stored as if UTC (an order's time): the day it says. */
const wallDayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" })
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", day: "numeric" })
const dayMonthFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", day: "numeric", month: "short" })

/** "23–29 Nov", or "30 Nov – 6 Dec" across a month end. `to` is the Monday after. */
export function weekLabel(from: Date, to: Date): string {
  const last = new Date(to.getTime() - DAY_MS)
  const sameMonth = businessDay(from).slice(0, 7) === businessDay(last).slice(0, 7)
  return sameMonth ? `${dayFmt.format(from)}–${dayMonthFmt.format(last)}` : `${dayMonthFmt.format(from)} – ${dayMonthFmt.format(last)}`
}

/** The Monday 4 am after this one. Eight days on lands inside next week whatever the clocks did. */
const nextWeek = (start: Date) => countWeekStart(new Date(start.getTime() + 8 * DAY_MS))
const prevWeek = (start: Date) => countWeekStart(new Date(start.getTime() - DAY_MS))

type Loaded = {
  now: Date
  /** Week starts, oldest first: `WEEKS_BACK` + 1 before this week, this week, and next Monday. */
  starts: Date[]
  /** Named as inside a sentence: "Glendale". */
  stores: Array<{ id: string; name: string }>
  items: ItemInfo[]
  counts: CountMark[]
  bills: BillLine[]
  hasRecipe: ReadonlySet<string>
  /** Boundaries of the order stretches, as wall-clock ms, ascending. */
  bounds: number[]
  useBySeg: Map<string, Use>
  soldItems: SoldItemRow[]
  soldAddOns: SoldAddOnRow[]
  itemRecipe: (storeId: string, name: string) => string | undefined
  addOnRecipe: (storeId: string, skuId: string) => string | undefined
  book: ReturnType<typeof buildUseBook>
  units: Map<string, string>
  firstOrder: Map<string, Date>
}

/** Everything the Summary reads, once per request. */
export const loadBoughtVsSold = cache(async (accountId: string, nowMs?: number): Promise<Loaded | null> => {
  const now = nowMs === undefined ? new Date() : new Date(nowMs)
  const thisWeek = countWeekStart(now)
  const starts = [thisWeek, nextWeek(thisWeek)]
  for (let i = 0; i <= WEEKS_BACK; i++) starts.unshift(prevWeek(starts[0]))
  // starts[0] is the week before the oldest one shown: only its count is read.
  const oldest = starts[0]

  const countsRead = prisma.stockCount.findMany({
    where: { store: { accountId }, status: "COMPLETED", countedAt: { gte: oldest, lte: now } },
    orderBy: { countedAt: "asc" },
    select: {
      id: true,
      storeId: true,
      countedAt: true,
      countedByCrewMember: { select: { firstName: true, lastName: true } },
      countedByUser: { select: { name: true } },
      lines: { select: { canonicalIngredientId: true, qtyInRecipeUnit: true, nativeUnit: true } },
    },
  })

  const [stores, countItems, countRows, recipes, itemLinks, addOnLinks] = await Promise.all([
    getAccountStores(accountId),
    prisma.countItem.findMany({
      where: { accountId, active: true, canonicalIngredient: { accountId } },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        layers: true,
        canonicalIngredient: {
          select: {
            id: true, name: true, recipeUnit: true, costPerRecipeUnit: true,
            caseUnit: true, recipeUnitsPerCase: true, innerPackUnit: true, innerPacksPerCase: true,
          },
        },
      },
    }),
    countsRead,
    prisma.recipe.findMany({
      where: { accountId },
      select: {
        id: true,
        itemName: true,
        ingredients: { select: { quantity: true, unit: true, canonicalIngredientId: true, componentRecipeId: true } },
      },
    }),
    prisma.otterItemMapping.findMany({
      where: { store: { accountId } },
      select: { storeId: true, otterItemName: true, recipeId: true },
    }),
    prisma.otterSubItemMapping.findMany({
      where: { store: { accountId } },
      select: { storeId: true, skuId: true, recipeId: true },
    }),
  ])
  if (stores.length === 0) return null

  // One row per ingredient: an item counted at two stops is still one item.
  const seen = new Set<string>()
  const packs = new Map<string, (typeof countItems)[number]["canonicalIngredient"]>()
  const items: ItemInfo[] = []
  for (const ci of countItems) {
    const ing = ci.canonicalIngredient
    if (!ing.recipeUnit || seen.has(ing.id)) continue
    seen.add(ing.id)
    packs.set(ing.id, ing)
    items.push({
      ingredientId: ing.id,
      rawName: ing.name,
      name: plainName(ing.name),
      unit: ing.recipeUnit,
      cost: ing.costPerRecipeUnit,
      layers: layersFor(ci.layers, ing.recipeUnit),
    })
  }
  const ids = items.map((i) => i.ingredientId)
  const units = new Map(items.map((i) => [i.ingredientId, i.unit]))
  const storeIds = stores.map((s) => s.id)

  const counts: CountMark[] = countRows.map((c) => {
    const crew = c.countedByCrewMember
    return {
      id: c.id,
      storeId: c.storeId,
      at: c.countedAt,
      by: crew ? [crew.firstName, crew.lastName].filter(Boolean).join(" ") : (c.countedByUser?.name ?? null),
      lines: new Map(c.lines.map((l) => [l.canonicalIngredientId, { qty: l.qtyInRecipeUnit, whole: l.nativeUnit !== UNCONVERTED_UNIT }])),
    }
  })

  // Orders are read from the oldest week shown, or from the count before it
  // when there is one (that store's first week is cut there).
  const firstShown = starts[1]
  const early = counts.filter((c) => c.at < firstShown).map((c) => c.at.getTime())
  const lo = early.length ? Math.min(...early) : firstShown.getTime()
  const marks = new Set<number>([lo, now.getTime()])
  for (const s of starts) if (s.getTime() > lo && s < now) marks.add(s.getTime())
  for (const c of counts) if (c.at.getTime() > lo) marks.add(c.at.getTime())
  const bounds = [...marks].sort((a, b) => a - b).map((ms) => businessWallClock(new Date(ms)).getTime())
  const boundDates = bounds.map((ms) => new Date(ms))
  const seg = Prisma.sql`width_bucket(o."referenceTimeLocal", ARRAY[${Prisma.join(boundDates)}]::timestamp[]) - 1`
  const inSpan = Prisma.sql`o."storeId" = ANY(${storeIds})
      AND o."referenceTimeLocal" >= ${boundDates[0]}::timestamp
      AND o."referenceTimeLocal" < ${boundDates[boundDates.length - 1]}::timestamp`
  const canceled = Prisma.sql`(o."orderStatus" IS NOT DISTINCT FROM ${CANCELED_STATUS})`

  const [soldItems, soldAddOns, billRows, firstOrders] = await Promise.all([
    prisma.$queryRaw<SoldItemRow[]>`
      SELECT o."storeId" AS "storeId", ${seg} AS seg, ${canceled} AS canceled, i."name" AS name, SUM(i."quantity")::float AS qty
      FROM "OtterOrder" o
      JOIN "OtterOrderItem" i ON i."orderId" = o."id"
      WHERE ${inSpan}
      GROUP BY 1, 2, 3, 4`,
    prisma.$queryRaw<SoldAddOnRow[]>`
      SELECT o."storeId" AS "storeId", ${seg} AS seg, ${canceled} AS canceled, i."name" AS "parentName",
             s."skuId" AS "skuId", s."name" AS name, s."subHeader" AS "subHeader",
             SUM(s."quantity" * i."quantity")::float AS uses
      FROM "OtterOrder" o
      JOIN "OtterOrderItem" i ON i."orderId" = o."id"
      JOIN "OtterOrderSubItem" s ON s."orderItemId" = i."id"
      WHERE ${inSpan}
      GROUP BY 1, 2, 3, 4, 5, 6, 7`,
    ids.length === 0
      ? []
      : prisma.invoiceLineItem.findMany({
          where: {
            canonicalIngredientId: { in: ids },
            invoice: {
              accountId,
              status: { not: "REJECTED" },
              invoiceDate: { gte: new Date(starts[1].getTime() - (BILLS_BEFORE_DAYS + 1) * DAY_MS) },
            },
          },
          select: {
            canonicalIngredientId: true,
            quantity: true,
            unit: true,
            extendedPrice: true,
            invoice: { select: { storeId: true, invoiceDate: true } },
          },
        }),
    prisma.otterOrder.groupBy({
      by: ["storeId"],
      where: { storeId: { in: storeIds } },
      _min: { referenceTimeLocal: true },
    }),
  ])

  const bills: BillLine[] = []
  for (const l of billRows) {
    const id = l.canonicalIngredientId
    if (!id || !l.invoice.invoiceDate) continue
    // A line of nothing (a bill's zero-quantity row) is not a delivery.
    if (l.quantity === 0 && l.extendedPrice === 0) continue
    const unit = units.get(id)!
    bills.push({
      storeId: l.invoice.storeId,
      ingredientId: id,
      day: l.invoice.invoiceDate.toISOString().slice(0, 10),
      qty: convertDelivered(l.quantity, l.unit ?? unit, unit, packs.get(id)),
      spend: l.extendedPrice,
    })
  }

  const book: RecipeBook = new Map(recipes.map((r) => [r.id, { name: r.itemName, lines: r.ingredients }]))
  const useBook = buildUseBook(book, items)
  const byItemLink = new Map(itemLinks.map((m) => [`${m.storeId}|${m.otterItemName}`, m.recipeId]))
  // A sold name with no link falls back to the recipe of that exact name, when only one has it.
  const byRecipeName = new Map<string, string | null>()
  for (const r of recipes) {
    const k = r.itemName.trim().toLowerCase()
    byRecipeName.set(k, byRecipeName.has(k) ? null : r.id)
  }
  const itemRecipe = (storeId: string, name: string) =>
    byItemLink.get(`${storeId}|${name}`) ?? byRecipeName.get(name.trim().toLowerCase()) ?? undefined
  const byAddOnLink = new Map(addOnLinks.map((m) => [`${m.storeId}|${m.skuId}`, m.recipeId]))
  const addOnRecipe = (storeId: string, skuId: string) => byAddOnLink.get(`${storeId}|${skuId}`)

  const items2 = soldItems.map((r) => ({ ...r, seg: Number(r.seg), qty: Number(r.qty) }))
  const addOns2 = soldAddOns.map((r) => ({ ...r, seg: Number(r.seg), uses: Number(r.uses) }))
  const expected = expectedUse({ items: items2, addOns: addOns2, book: useBook, units, itemRecipe, addOnRecipe })

  return {
    now,
    starts,
    stores: stores.map(({ id, name }) => ({ id, name: shortStoreName(name) })),
    items,
    counts,
    bills,
    hasRecipe: useBook.reached,
    bounds,
    useBySeg: expected.use,
    soldItems: items2,
    soldAddOns: addOns2,
    itemRecipe,
    addOnRecipe,
    book: useBook,
    units,
    firstOrder: new Map(firstOrders.flatMap((f) => (f._min.referenceTimeLocal ? [[f.storeId, f._min.referenceTimeLocal] as const] : []))),
  }
})

/** The picked span out of what was loaded. Exported for the tests. */
export function viewOf(d: Loaded, picked: string | undefined): BvsView {
  const { starts, now } = d
  // starts: [before-oldest, w-4, w-3, w-2, w-1, this week, next Monday]
  const thisIdx = starts.length - 2
  const weeks: BvsWeekOption[] = []
  for (let i = thisIdx; i >= 1; i--) {
    weeks.push({ key: businessDay(starts[i]), label: i === thisIdx ? "This week" : weekLabel(starts[i], starts[i + 1]), inProgress: i === thisIdx })
  }
  weeks.push({ key: LAST_4_WEEKS, label: "Last 4 weeks", inProgress: false })
  // Last week by default: the newest week that is over.
  const found = weeks.find((w) => w.key === picked) ?? weeks[1] ?? weeks[0]
  const four = found.key === LAST_4_WEEKS
  const idx = four ? 1 : starts.findIndex((s) => businessDay(s) === found.key)
  const from = starts[idx]
  const to = four ? starts[thisIdx] : starts[idx + 1]
  const last = four ? starts[thisIdx - 1] : from

  const wall = (t: Date) => businessWallClock(t).getTime()
  const segsIn = (a: Date, b: Date): number[] => {
    const lo = wall(a)
    const hi = wall(b)
    const out: number[] = []
    for (let i = 0; i + 1 < d.bounds.length; i++) if (d.bounds[i] >= lo && d.bounds[i + 1] <= hi) out.push(i)
    return out
  }
  const use = (storeId: string, a: Date, b: Date): Use => {
    const total: Use = new Map()
    for (const i of segsIn(a, b)) {
      for (const [id, q] of d.useBySeg.get(bucketKey(storeId, i)) ?? []) total.set(id, (total.get(id) ?? 0) + q)
    }
    return total
  }

  const spanOf = (a: Date, b: Date, before: Date, lastWeek: Date) =>
    buildSpan({ items: d.items, stores: d.stores, from: a, to: b, before, last: lastWeek, now, counts: d.counts, bills: d.bills, hasRecipe: d.hasRecipe, use })
  const span = spanOf(from, to, starts[idx - 1], last)
  // The week before, where its orders were loaded too (not behind the oldest week shown).
  const prior = !four && idx >= 2 ? spanOf(starts[idx - 1], starts[idx], starts[idx - 2], starts[idx - 1]) : null

  // What had no recipe or was cancelled, over the same stretches the stores were read on.
  const inScope = new Set<string>()
  for (const s of span.stores) for (const i of segsIn(new Date(s.from), new Date(s.to))) inScope.add(bucketKey(s.id, i))
  const part = expectedUse({
    items: d.soldItems.filter((r) => inScope.has(bucketKey(r.storeId, r.seg))),
    addOns: d.soldAddOns.filter((r) => inScope.has(bucketKey(r.storeId, r.seg))),
    book: d.book, units: d.units, itemRecipe: d.itemRecipe, addOnRecipe: d.addOnRecipe,
  })

  const gaps: BvsView["gaps"] = []
  for (const s of span.stores) {
    const short = s.name
    const none = s.rows.filter((r) => r.state === "no_bills").map((r) => r.name.toLowerCase())
    if (none.length) {
      gaps.push({ storeId: s.id, text: `${short} has no bills on file for ${listWords(none)}, so what it bought of ${none.length === 1 ? "it" : "them"} is not known.` })
    }
    const first = d.firstOrder.get(s.id)
    if (first && first.getTime() > wall(new Date(s.from))) {
      gaps.push({ storeId: s.id, text: `${short}'s orders start on ${wallDayFmt.format(first)}, so its sold figure is short before then.` })
    }
    const unsized = s.rows.filter((r) => r.unsized).map((r) => r.name.toLowerCase())
    if (unsized.length) {
      gaps.push({ storeId: s.id, text: `${short}: some boxes of ${listWords(unsized)} have no size yet, so part of that shelf is not in the count.` })
    }
  }

  const weekStart = countWeekStart(now)
  return {
    weeks,
    week: found.key,
    label: four ? weekLabel(from, to) : found.inProgress ? `${weekLabel(from, to)}, so far` : weekLabel(from, to),
    inProgress: found.inProgress,
    company: span.company,
    stores: span.stores,
    thisWeek: d.stores.map((s) => {
      const c = [...d.counts].reverse().find((x) => x.storeId === s.id && x.at >= weekStart)
      return { id: s.id, name: s.name, count: c ? { id: c.id, at: c.at.toISOString(), by: c.by } : null }
    }),
    before: prior
      ? {
          label: weekLabel(starts[idx - 1], starts[idx]),
          basisDollars: Object.fromEntries([prior.company, ...prior.stores].map((s) => [s.id, s.totals.basisDollars])),
        }
      : null,
    unlinkedItems: part.unlinkedItems,
    unlinkedAddOns: part.unlinkedAddOns,
    canceledItems: part.canceledItems,
    gaps,
  }
}

export function getBoughtVsSoldSectionPromises(opts: { accountId: string; week?: string; now?: Date }): StreamedSections<BoughtVsSoldSections> {
  return {
    summary: guardSection(
      classify(async (): Promise<BvsView | null> => {
        const loaded = await loadBoughtVsSold(opts.accountId, opts.now?.getTime())
        return loaded ? viewOf(loaded, opts.week) : null
      }, { retryAction: "count.summary", isEmpty: (d) => d === null, emptyReason: "no_stores" }),
      "count.summary",
    ),
  }
}
