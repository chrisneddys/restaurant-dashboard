import { getAccountStores } from "@/lib/account-stores"
import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { anchorLineWhere } from "@/lib/inventory/anchor-line"
import {
  COUNT_AREAS,
  areaLabel,
  normalizeArea,
  fmtQty,
  layersFor,
  shelfTotal,
  unitChoices,
  valuesFit,
  wasteReasonLabel,
  type Layer,
} from "@/lib/counter/count-layers"
import { plainName } from "@/lib/counter/plain-names"
import { shelfWords, shownUnit, recipeUnitWords } from "@/lib/counter/shown-unit"
import { storeAccent, type DisplayUnit } from "@/lib/counter/inventory-plain"
import { clock, shortDay, weekdayDay } from "@/lib/counter/when"
import { shortStoreName } from "@/lib/checks/names"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { REASON_CLASS_LABEL, isThrownOut, reasonClass, sumAdjustments, type ValuedAdjustment } from "@/lib/counter/waste-reasons"
import { summarizeWaste, type WasteReasonBar, type WasteSummary } from "@/lib/counter/waste-picture"
import { gapCantTell, gapChange, gapCoverage, gapHeadline, gapTotals, type GapChange, type GapCoverage, type GapHeadline } from "@/lib/counter/gap-picture"
import { classify, guardSection, type StreamedSections } from "./types"
import { newestFinishedCounts, withFlowAt } from "./inventory-home-counts"
import { loadItemFlows } from "./item-flow"
import type { SectionData } from "@/lib/counter/section-data"
import { weekCounts, weekDoneView, weekTargetOf } from "@/lib/inventory/count-core"
import type { CountWeekView } from "@/lib/inventory/count-week"
import { byWalk } from "@/lib/inventory/walk-order"
import { loadNotBuying } from "@/lib/inventory/not-buying"
import { placeOf, placesFor, type Place, type StoredPlace } from "@/lib/inventory/places"

/**
 * Count & waste — the weekly count walk, the waste log, the report and the
 * setup. Every query is scoped by `accountId`: store-owned rows through
 * `store: { accountId }`, count items and ingredients directly. The shelf
 * arithmetic lives in `count-layers.ts`; the "should have" figure is the item
 * flow's (`loadItemFlows`), the one Inventory shows.
 */

const DAY_MS = 86_400_000

export type StoreOption = { id: string; name: string }

async function accountStores(accountId: string): Promise<StoreOption[]> {
  // The request's one store read (`@/lib/account-stores`): active, by name.
  return (await getAccountStores(accountId)).map(({ id, name }) => ({ id, name: shortStoreName(name) }))
}

function pickStore(stores: StoreOption[], requested: string | undefined): StoreOption | null {
  return stores.find((s) => s.id === requested) ?? stores[0] ?? null
}

export function dayLabel(d: Date): string {
  return weekdayDay(d)
}

export type ItemRow = {
  id: string
  area: string
  /** Where it stands on the walk (`byWalk`). Rows from `countItems` already come in that order. */
  sortOrder?: number
  layers: unknown
  canonicalIngredientId: string
  /** `category` is the supplier category ("Produce"); Not accounted for reads it to know where trim can apply. */
  /** `photoBlobPathname` set means an uploaded photo is served for it (the item's picture). */
  canonicalIngredient: { name: string; recipeUnit: string | null; costPerRecipeUnit: number | null; category?: string | null; photoBlobPathname?: string | null; yieldNote?: string | null }
}

/** Once per request: the home list, the waste form and each store's report all read the same list. Read it, never change it. */
export const countItems = cache(async (accountId: string): Promise<ItemRow[]> => {
  const rows = await prisma.countItem.findMany({
    where: { accountId, active: true, canonicalIngredient: { accountId } },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
    select: {
      id: true,
      area: true,
      sortOrder: true,
      layers: true,
      canonicalIngredientId: true,
      canonicalIngredient: { select: { name: true, recipeUnit: true, costPerRecipeUnit: true, category: true, photoBlobPathname: true, yieldNote: true } },
    },
  })
  // Rows saved under the first four sections ("walk_in") read as today's six.
  // Sorted by the name the crew see, which is what decides a soda's place.
  return rows
    .map((r) => ({ row: { ...r, area: normalizeArea(r.area) }, name: plainName(r.canonicalIngredient.name) }))
    .sort((a, b) => byWalk({ area: a.row.area, name: a.name, sortOrder: a.row.sortOrder ?? 0 }, { area: b.row.area, name: b.name, sortOrder: b.row.sortOrder ?? 0 }))
    .map((r) => r.row)
})

/** What each listed ingredient is said in, from every place it is kept: the unit its amounts show in, and the recipe's own for a little. */
export function unitsOf(items: ReadonlyArray<ItemRow>): (id: string) => { shown: DisplayUnit; use: DisplayUnit } | null {
  const by = new Map<string, { name: string; recipeUnit: string; layers: unknown[] }>()
  for (const it of items) {
    const recipeUnit = it.canonicalIngredient.recipeUnit
    if (!recipeUnit) continue
    const got = by.get(it.canonicalIngredientId)
    if (got) got.layers.push(it.layers)
    else by.set(it.canonicalIngredientId, { name: it.canonicalIngredient.name, recipeUnit, layers: [it.layers] })
  }
  return (id) => {
    const own = by.get(id)
    return own ? { shown: shownUnit(own), use: recipeUnitWords(own) } : null
  }
}

// ---------------------------------------------------------------------------
// The walk
// ---------------------------------------------------------------------------

export type WalkItem = {
  id: string
  ingredientId: string
  /** What the owner calls it ("Fries"). */
  name: string
  /** The invoice text it was named from, shown small under the name. */
  fullName: string
  area: string
  areaLabel: string
  unit: string
  cost: number | null
  layers: Layer[]
  /** What was typed for this stop on the open count, or null if not yet. */
  values: number[] | null
  /** The last finished count of this ingredient at this store. */
  last: { qty: number; day: string; values: number[] | null } | null
}

/** One card on "Which store are you counting?". */
export type StoreCard = {
  id: string
  name: string
  accent: string
  /** Items saved on this store's open count, or null when none is open. */
  inProgress: number | null
  lastFinished: string | null
}

export type WalkData = {
  stores: StoreOption[]
  /** True when the page was opened for a store; false shows the store pick first. */
  picked: boolean
  storeCards: StoreCard[]
  store: StoreOption
  count: { id: string; started: string } | null
  /** This week's count is already finished for the store: nothing more to count until next week. */
  weekDone: { by: string | null; day: string; date?: string } | null
  /** Which week the count is for (`countTargetWeek`): said at the start of the walk. */
  week: CountWeekView
  lastFinished: string | null
  items: WalkItem[]
  waste: { n: number; dollars: number }
}
export type WalkSections = { walk: SectionData<WalkData | null> }

export function getCountWalkSectionPromises(opts: { accountId: string; storeId?: string }): StreamedSections<WalkSections> {
  return {
    walk: guardSection(
      classify(async (): Promise<WalkData | null> => {
        const stores = await accountStores(opts.accountId)
        const store = pickStore(stores, opts.storeId)
        if (!store) return null
        const now = new Date()
        const cutoff = new Date(now.getTime() - 7 * DAY_MS)
        const [items, open, last, waste, lastLines, openAll, lastAll, weeks] = await Promise.all([
          countItems(opts.accountId),
          prisma.stockCount.findFirst({
            where: { storeId: store.id, store: { accountId: opts.accountId }, status: "IN_PROGRESS", startedAt: { gte: cutoff } },
            orderBy: { startedAt: "desc" },
            select: { id: true, startedAt: true, countedAt: true, lines: { select: { canonicalIngredientId: true, breakdown: true } } },
          }),
          prisma.stockCount.findFirst({
            where: { storeId: store.id, store: { accountId: opts.accountId }, status: "COMPLETED" },
            orderBy: { countedAt: "desc" },
            select: { countedAt: true },
          }),
          loadWeekWaste(opts.accountId, store.id),
          // The last finished count of each item, newest first: shown above the
          // boxes so a slip (100 bags for 20) stands out while typing.
          prisma.stockCountLine.findMany({
            where: { stockCount: { storeId: store.id, store: { accountId: opts.accountId }, status: "COMPLETED", countedAt: { gte: new Date(Date.now() - 90 * DAY_MS) } } },
            orderBy: { stockCount: { countedAt: "desc" } },
            select: { canonicalIngredientId: true, qtyInRecipeUnit: true, breakdown: true, stockCount: { select: { countedAt: true } } },
          }),
          // For the store pick: each store's open count and last finished one.
          prisma.stockCount.findMany({
            where: { store: { accountId: opts.accountId }, status: "IN_PROGRESS", startedAt: { gte: cutoff } },
            orderBy: { startedAt: "desc" },
            select: { storeId: true, _count: { select: { lines: true } } },
          }),
          prisma.stockCount.groupBy({
            by: ["storeId"],
            where: { store: { accountId: opts.accountId }, status: "COMPLETED" },
            _max: { countedAt: true },
          }),
          weekCounts({ accountId: opts.accountId, storeId: store.id }, prisma, now),
        ])
        // The week the count is for: a late Monday count fills in last week.
        const { done: weekDone, view: week } = weekTargetOf(weeks, now, { openCountedAt: open?.countedAt ?? null })
        const openBy = new Map<string, number>()
        for (const o of openAll) if (!openBy.has(o.storeId)) openBy.set(o.storeId, o._count.lines)
        const lastAllBy = new Map(lastAll.map((r) => [r.storeId, r._max.countedAt]))
        const lastBy = new Map<string, (typeof lastLines)[number]>()
        for (const l of lastLines) if (!lastBy.has(l.canonicalIngredientId)) lastBy.set(l.canonicalIngredientId, l)
        const typed = new Map<string, number[]>()
        for (const line of open?.lines ?? []) {
          const b = line.breakdown
          if (!b || typeof b !== "object" || Array.isArray(b)) continue
          for (const [itemId, vals] of Object.entries(b as Record<string, unknown>)) {
            if (Array.isArray(vals)) typed.set(itemId, vals.map((n) => (typeof n === "number" ? n : 0)))
          }
        }
        // An ingredient counted at two stops has one line holding both; this
        // stop's own last count is its own breakdown, never the combined line.
        const stops = new Map<string, number>()
        for (const it of items) stops.set(it.canonicalIngredientId, (stops.get(it.canonicalIngredientId) ?? 0) + 1)
        return {
          stores,
          picked: stores.some((s) => s.id === opts.storeId) || stores.length === 1,
          storeCards: stores.map((s, i) => {
            const at = lastAllBy.get(s.id)
            return { id: s.id, name: s.name, accent: storeAccent(i), inProgress: openBy.get(s.id) ?? null, lastFinished: at ? dayLabel(at) : null }
          }),
          store,
          count: open ? { id: open.id, started: open.startedAt.toISOString() } : null,
          weekDone: weekDone ? weekDoneView(weekDone) : null,
          week,
          lastFinished: last ? dayLabel(last.countedAt) : null,
          items: items.flatMap((it) => {
            const unit = it.canonicalIngredient.recipeUnit
            if (!unit) return []
            const layers = layersFor(it.layers, unit)
            const values = typed.get(it.id)
            const prev = lastBy.get(it.canonicalIngredientId)
            const prevB = prev?.breakdown && typeof prev.breakdown === "object" && !Array.isArray(prev.breakdown)
              ? (prev.breakdown as Record<string, unknown>)[it.id]
              : undefined
            const prevVals = Array.isArray(prevB) ? prevB.map((n) => (typeof n === "number" ? n : 0)) : null
            return [{
              id: it.id,
              ingredientId: it.canonicalIngredientId,
              name: plainName(it.canonicalIngredient.name),
              fullName: it.canonicalIngredient.name,
              area: it.area,
              areaLabel: areaLabel(it.area),
              unit,
              cost: it.canonicalIngredient.costPerRecipeUnit,
              layers,
              values: valuesFit(layers, values) ? values : null,
              last: (() => {
                if (!prev) return null
                const fits = valuesFit(layers, prevVals)
                const day = dayLabel(prev.stockCount.countedAt)
                if (fits && prevVals) return { qty: shelfTotal(layers, prevVals), day, values: prevVals }
                if ((stops.get(it.canonicalIngredientId) ?? 0) > 1) return null
                return { qty: prev.qtyInRecipeUnit, day, values: null }
              })(),
            }]
          }),
          // The Waste tab's own figure: the priced entries of the last 7 days.
          waste: { n: waste.entries, dollars: waste.dollars ?? 0 },
        }
      }, { retryAction: "count.walk", isEmpty: (d) => d === null, emptyReason: "no_stores" }),
      "count.walk",
    ),
  }
}

// ---------------------------------------------------------------------------
// Waste log
// ---------------------------------------------------------------------------

/** `rawName` is the invoice name, and `hasPhoto` an uploaded photo, for the item's picture. */
export type WasteItem = { ingredientId: string; name: string; rawName?: string; hasPhoto?: boolean; unit: string; cost: number | null; layers: Layer[] }
export type WasteEntry = {
  id: string
  ingredientId: string
  name: string
  /** The invoice name, for the item's photo. */
  rawName: string
  /** An uploaded photo is served for the item. */
  hasPhoto: boolean
  amount: string
  /** The reason in words ("Went bad"). */
  reason: string
  /** The stored reason id ("DROPPED"), for grouping. */
  reasonId: string
  when: string
  /** When it happened, ISO: for the day-by-day grid. */
  at: string
  storeId: string
  /** Null when the item has no price on file: listed, never added in as $0. */
  dollars: number | null
  note: string | null
}
type WasteData = {
  stores: StoreOption[]
  store: StoreOption
  items: WasteItem[]
  recent: WasteEntry[]
  /** The last 7 days added up: what the total is, and how many entries it is the value of. */
  week: WasteSummary
}
type WasteSections = { waste: SectionData<WasteData | null> }

/** A store's waste log for the last 7 days: the entries, and what they add up to. */
type WeekWaste = WasteSummary & { list: WasteEntry[] }

/** A reason kept apart from waste: theft, sent back. */
type ApartFigure = Pick<WasteReasonBar, "id" | "label" | "entries" | "unpriced" | "dollars">

type StoreWaste = {
  /** Thrown out, last 7 days. */
  week: WeekWaste
  /** The 7 days before those, for "more or less than". */
  before: Pick<WasteSummary, "entries" | "valued" | "unpriced" | "dollars">
  /** Logged in the last 7 days under a reason that is not thrown out (theft, sent back). Never in `week`. */
  apart: ApartFigure[]
  /**
   * Every entry of the last 7 days, newest first: thrown out AND kept apart,
   * for the Waste tab's "What was logged" list, so a theft or a send-back
   * logged by mistake can be undone. `week.list` stays thrown-out only and
   * adds up to the headline.
   */
  logged: WasteEntry[]
}

const WASTE_WINDOW_DAYS = 7

/**
 * Every adjustment logged in the account over the last two windows, once per
 * request: this week's waste, the week before it and the reasons kept apart
 * are all cut from it, for one store or for all of them.
 */
const loadAdjustmentLog = cache((accountId: string) =>
  prisma.inventoryAdjustment.findMany({
    where: { store: { accountId }, occurredAt: { gte: new Date(Date.now() - 2 * WASTE_WINDOW_DAYS * DAY_MS) } },
    orderBy: { occurredAt: "desc" },
    select: {
      id: true, storeId: true, qty: true, reason: true, note: true, occurredAt: true, canonicalIngredientId: true,
      canonicalIngredient: { select: { name: true, recipeUnit: true, costPerRecipeUnit: true, photoBlobPathname: true } },
    },
  }),
)

/**
 * The one read of "thrown out". The Waste tab's headline, bars and log, its
 * by-store comparison and the Inventory overview's tile are all this.
 *
 * WHAT COUNTS. `isThrownOut` (`waste-reasons.ts`), the set the Report's
 * "Waste you logged" and the one-item page read too, over a rolling 7 days:
 * everything the waste log writes, plus "damaged" from Stock on hand. Theft
 * and "sent back" are never waste; they are returned under `apart`.
 *
 * Once per request and store, so the headline, the log, the comparison and
 * the by-store bars all cut their 7 days at the same instant.
 */
export const loadStoreWaste = cache(async (accountId: string, storeId: string): Promise<StoreWaste> => {
  const [all, items] = await Promise.all([loadAdjustmentLog(accountId), countItems(accountId)])
  const log = all.filter((r) => r.storeId === storeId)
  const unitsFor = unitsOf(items)
  const now = Date.now()
  const weekStart = now - WASTE_WINDOW_DAYS * DAY_MS
  const dollarsOf = (r: (typeof log)[number]) => {
    const cost = r.canonicalIngredient.costPerRecipeUnit
    return cost != null ? r.qty * cost : null
  }
  const thisWeek = log.filter((r) => r.occurredAt.getTime() >= weekStart)
  const wasted = thisWeek.filter((r) => isThrownOut(r.reason))
  const before = summarizeWaste(
    log.filter((r) => r.occurredAt.getTime() < weekStart && isThrownOut(r.reason)).map((r) => ({ reason: r.reason, dollars: dollarsOf(r) })),
  )
  const amountOf = (r: (typeof log)[number]) => {
    const own = { name: r.canonicalIngredient.name, recipeUnit: r.canonicalIngredient.recipeUnit ?? "" }
    const u = unitsFor(r.canonicalIngredientId) ?? { shown: shownUnit({ ...own, layers: [] }), use: recipeUnitWords(own) }
    return shelfWords(r.qty, u.shown, u.use).trim()
  }
  const entry = (r: (typeof log)[number]): WasteEntry => ({
    id: r.id,
    ingredientId: r.canonicalIngredientId,
    name: plainName(r.canonicalIngredient.name),
    rawName: r.canonicalIngredient.name,
    hasPhoto: r.canonicalIngredient.photoBlobPathname != null,
    amount: amountOf(r),
    reason: wasteReasonLabel(r.reason),
    reasonId: r.reason,
    at: r.occurredAt.toISOString(),
    storeId: r.storeId,
    when: `${weekdayDay(r.occurredAt).slice(0, 3)} ${clock(r.occurredAt)}`,
    dollars: dollarsOf(r),
    note: r.note,
  })
  const list = wasted.map(entry)
  return {
    week: { ...summarizeWaste(wasted.map((r) => ({ reason: r.reason, dollars: dollarsOf(r) }))), list },
    before: { entries: before.entries, valued: before.valued, unpriced: before.unpriced, dollars: before.dollars },
    apart: summarizeWaste(thisWeek.filter((r) => !isThrownOut(r.reason)).map((r) => ({ reason: r.reason, dollars: dollarsOf(r) }))).reasons,
    logged: thisWeek.map(entry),
  }
})

/** Thrown out at one store, last 7 days. */
export async function loadWeekWaste(accountId: string, storeId: string): Promise<WeekWaste> {
  return (await loadStoreWaste(accountId, storeId)).week
}

/** What the waste form can log, from the inventory list: one choice per ingredient, in every box it is kept in. */
export function wasteItemsOf(items: ReadonlyArray<ItemRow>): WasteItem[] {
  // One choice per ingredient. Its units are every layer it is counted
  // in anywhere, so beef can be thrown out by the chub or by the lb.
  const byIng = new Map<string, WasteItem>()
  for (const it of items) {
    const unit = it.canonicalIngredient.recipeUnit
    if (!unit) continue
    const cur = byIng.get(it.canonicalIngredientId) ?? {
      ingredientId: it.canonicalIngredientId,
      name: plainName(it.canonicalIngredient.name),
      rawName: it.canonicalIngredient.name,
      hasPhoto: it.canonicalIngredient.photoBlobPathname != null,
      unit,
      cost: it.canonicalIngredient.costPerRecipeUnit,
      layers: [],
    }
    // Two areas can both say "Case" and mean different cases; keep both.
    for (const l of layersFor(it.layers, unit)) {
      if (cur.layers.some((x) => x.label === l.label && x.per === l.per)) continue
      const clash = cur.layers.some((x) => x.label === l.label)
      cur.layers.push(clash ? { ...l, label: `${l.label} (${areaLabel(it.area)})` } : l)
    }
    byIng.set(it.canonicalIngredientId, cur)
  }
  for (const w of byIng.values()) {
    if (!w.layers.some((l) => l.per === 1)) w.layers.push({ label: w.unit, qty: 1, of: w.unit, per: 1, quarters: false })
    // Smallest first: waste is usually a little, not a case.
    w.layers.sort((a, b) => a.per - b.per)
  }
  return [...byIng.values()]
}

/** The waste form's data for one store (what can be thrown out, in which units) and its last 7 days. */
async function loadWasteData(accountId: string, stores: StoreOption[], store: StoreOption): Promise<WasteData> {
  const [items, week] = await Promise.all([countItems(accountId), loadWeekWaste(accountId, store.id)])
  return {
    stores,
    store,
    items: wasteItemsOf(items),
    recent: week.list,
    week: { entries: week.entries, valued: week.valued, unpriced: week.unpriced, dollars: week.dollars, reasons: week.reasons },
  }
}

export function getCountWasteSectionPromises(opts: { accountId: string; storeId?: string }): StreamedSections<WasteSections> {
  return {
    waste: guardSection(
      classify(async (): Promise<WasteData | null> => {
        const stores = await accountStores(opts.accountId)
        const store = pickStore(stores, opts.storeId)
        if (!store) return null
        return loadWasteData(opts.accountId, stores, store)
      }, { retryAction: "count.waste", isEmpty: (d) => d === null, emptyReason: "no_stores" }),
      "count.waste",
    ),
  }
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

export type GapRow = {
  ingredientId: string
  name: string
  /** The invoice name, for the item's photo. */
  rawName: string
  unit: string
  last: number
  delivered: number
  /** Carried in from other stores less carried out to them. */
  moved: number
  /** Sold through the recipes and add-ons, with measured trim. */
  used: number
  waste: number
  should: number
  counted: number
  /** should − counted. Positive means it went somewhere nobody logged. */
  missing: number
  /** Signed: positive is a shortage, negative an overage. */
  missingDollars: number | null
  /**
   * "Should have" works out below zero (`gapCantTell`): more was used than
   * the app knows came in. In neither total; `missing` and `missingDollars`
   * are built on that negative amount and are never shown as a finding.
   */
  untold: boolean
  /**
   * Thrown out and logged, in the row's display unit: `isThrownOut`, the Waste
   * tab's own set (the waste class plus "other"). With `theft` and `returned`
   * it is everything logged, so the row adds across.
   */
  thrown: number
  thrownDollars: number
  /** Logged out by reason class, in the row's display unit (`waste` is the waste class only). */
  theft: number
  returned: number
  other: number
  /** The same entries, valued — the totals are the sum of these. */
  wasteDollars: number
  theftDollars: number
  returnDollars: number
  otherDollars: number
  /** What was delivered rests on a bill not checked yet, so `should` may change. */
  partial: boolean
}

export type OrderRow = {
  ingredientId: string
  name: string
  vendor: string
  orders: number
  usually: string
  amount: string
  last: string
  every: string
}

type ReportData = {
  stores: StoreOption[]
  store: StoreOption
  counts: Array<{ id: string; label: string }>
  current: { id: string; label: string } | null
  previous: { label: string } | null
  rows: GapRow[]
  /** Σ shortages only. */
  missingDollars: number
  /** Σ overages, as a positive figure — shown beside the shortages, never netted into them. */
  extraDollars: number
  /** Rows counted over what the numbers say on an item with no price: an overage `extraDollars` cannot hold. */
  extraUnpriced: number
  /** Rows in neither `missingDollars` nor `extraDollars`: their expected amount is below zero (`gapCantTell`). */
  leftOut: number
  /** Σ of the rows' class dollars; rows add up to these exactly. */
  wasteDollars: number
  theftDollars: number
  returnDollars: number
  otherDollars: number
  wasteEntries: number
  /**
   * "Waste you logged" as the Report tab prints it: `isThrownOut`, the set the
   * Waste tab totals. Σ of the rows' `thrownDollars`; `thrownUnpriced` of the
   * `thrownEntries` are on an item with no price and are not in the dollars.
   */
  thrownDollars: number
  thrownEntries: number
  thrownUnpriced: number
  /** Theft and sent back on the rows, each with its own entries, so one with no price is never $0. */
  apart: GapApart[]
  /** Entries in the window on items not counted both times — not on any row. */
  offReportEntries: number
  /** Σ of the priced ones; `offReportUnpriced` of the entries have no price and are not in it. */
  offReportDollars: number
  offReportUnpriced: number
  orders: OrderRow[]
  /**
   * The picture the Report tab leads with. All three are null unless the
   * report was loaded with `picture` and there are two counts to compare.
   */
  /** "Went missing" as a figure that can be unknown: null when nothing compared has a price. */
  headline: GapHeadline | null
  /** "N of M lines compared", and why the rest were not. */
  coverage: GapCoverage | null
  /**
   * The pair of counts before this one, where there is one. `change` compares
   * the two only over the items both pairs compared (`gapChange`).
   */
  before: { from: string; to: string; headline: GapHeadline; change: GapChange } | null
}

/** One class kept apart from waste on the Report: what was logged and what of it can be valued. */
type GapApart = {
  id: "shrink" | "return"
  /** "Theft", "Sent back". */
  label: string
  entries: number
  unpriced: number
  /** Σ of the priced entries. Null when none has a price: an unknown, never $0. */
  dollars: number | null
}
type ReportSections = { report: SectionData<ReportData | null> }

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** How often each item is ordered at a store, from 8 weeks of invoices: biggest spend first, 25 at most. */
export async function orderFrequency(accountId: string, storeId: string, ingredientIds: string[]): Promise<OrderRow[]> {
  const since = new Date(Date.now() - 56 * DAY_MS)
  const lines = await prisma.invoiceLineItem.findMany({
    where: {
      canonicalIngredientId: ingredientIds.length ? { in: ingredientIds } : { not: null },
      invoice: { accountId, storeId, invoiceDate: { gte: since }, status: { not: "REJECTED" } },
    },
    select: {
      canonicalIngredientId: true,
      quantity: true,
      unit: true,
      extendedPrice: true,
      canonicalIngredient: { select: { name: true } },
      invoice: { select: { invoiceDate: true, vendorName: true } },
    },
  })
  type Acc = { id: string; name: string; vendors: Map<string, number>; days: Map<string, number>; qty: Map<string, number[]>; spend: number }
  const acc = new Map<string, Acc>()
  for (const l of lines) {
    const id = l.canonicalIngredientId
    const d = l.invoice.invoiceDate
    if (!id || !d || !l.canonicalIngredient) continue
    const a = acc.get(id) ?? { id, name: plainName(l.canonicalIngredient.name), vendors: new Map(), days: new Map(), qty: new Map(), spend: 0 }
    const day = d.toISOString().slice(0, 10)
    a.days.set(day, (a.days.get(day) ?? 0) + l.quantity)
    const vendor = normalizeVendorName(l.invoice.vendorName)
    a.vendors.set(vendor, (a.vendors.get(vendor) ?? 0) + 1)
    const u = (l.unit ?? "").trim() || "units"
    a.qty.set(u, [...(a.qty.get(u) ?? []), l.quantity])
    a.spend += l.extendedPrice
    acc.set(id, a)
  }
  const rows = [...acc.values()].sort((x, y) => y.spend - x.spend)
  return rows.slice(0, 25).map((a) => {
    const days = [...a.days.keys()].sort()
    const wd = new Map<number, number>()
    for (const d of days) {
      const w = new Date(d + "T12:00:00Z").getUTCDay()
      wd.set(w, (wd.get(w) ?? 0) + 1)
    }
    const usual = [...wd.entries()].filter(([, n]) => n / days.length >= 0.3).sort((x, y) => x[0] - y[0]).map(([w]) => WEEKDAYS[w])
    const [unit, qtys] = [...a.qty.entries()].sort((x, y) => y[1].length - x[1].length)[0]
    let gap = 0
    for (let i = 1; i < days.length; i++) gap += (Date.parse(days[i]) - Date.parse(days[i - 1])) / DAY_MS
    const avgGap = days.length > 1 ? gap / (days.length - 1) : null
    const vendor = [...a.vendors.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? ""
    return {
      ingredientId: a.id,
      name: a.name,
      vendor,
      orders: days.length,
      usually: usual.length ? usual.join(" + ") : "No set day",
      amount: `${fmtQty(median(qtys))} ${unit}`,
      last: shortDay(days[days.length - 1]),
      every: avgGap == null ? "Once" : avgGap < 1.5 ? "Daily" : `${fmtQty(Math.round(avgGap * 2) / 2)} days`,
    }
  })
}

/**
 * One store's report: the gap between a finished count and the one before it,
 * and how often things are ordered. `picture` adds what the Report tab leads
 * with (coverage, and the pair of counts before, for "more or less than"),
 * which costs a second walk of the store's history; the chat tool reads the
 * rows and totals only and leaves it off.
 */
async function loadReport(opts: {
  accountId: string
  stores: StoreOption[]
  store: StoreOption
  countId?: string
  picture?: boolean
}): Promise<ReportData> {
  const { accountId, stores, store } = opts
  const [completed, items] = await Promise.all([
    prisma.stockCount.findMany({
      where: { storeId: store.id, store: { accountId }, status: "COMPLETED" },
      orderBy: { countedAt: "desc" },
      take: 12,
      select: { id: true, countedAt: true, completedAt: true, lines: { select: { updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 1 } },
    }).then((rows) => withFlowAt(rows.map((r) => ({ id: r.id, countedAt: r.countedAt, completedAt: r.completedAt, lastLineAt: r.lines?.[0]?.updatedAt ?? null })))),
    countItems(accountId),
  ])
  const ingredientIds = [...new Set(items.map((i) => i.canonicalIngredientId))]
  const orders = await orderFrequency(accountId, store.id, ingredientIds)
  const counts = completed.map((c) => ({ id: c.id, label: dayLabel(c.countedAt) }))
  const curIdx = Math.max(0, completed.findIndex((c) => c.id === opts.countId))
  const cur = completed[curIdx] ?? null
  const prev = completed[curIdx + 1] ?? null
  const older = completed[curIdx + 2] ?? null
  const base: ReportData = {
    stores, store, counts,
    current: cur ? { id: cur.id, label: dayLabel(cur.countedAt) } : null,
    previous: prev ? { label: dayLabel(prev.countedAt) } : null,
    rows: [], missingDollars: 0, extraDollars: 0, extraUnpriced: 0, leftOut: 0, wasteDollars: 0, theftDollars: 0,
    returnDollars: 0, otherDollars: 0, wasteEntries: 0, thrownDollars: 0, thrownEntries: 0, thrownUnpriced: 0, apart: [], offReportEntries: 0,
    offReportDollars: 0, offReportUnpriced: 0, orders, headline: null, coverage: null, before: null,
  }
  if (!cur || !prev) return base
  if (!opts.picture) return { ...base, ...(await loadGap(accountId, store.id, cur, prev)) }

  const [gap, countLines, beforeGap] = await Promise.all([
    loadGap(accountId, store.id, cur, prev),
    // Every line on this count, the ones with an unsized box included: the
    // coverage line says how many lines that kept out of the comparison.
    prisma.stockCountLine.findMany({
      where: { stockCountId: cur.id, stockCount: { storeId: store.id, store: { accountId } } },
      select: { canonicalIngredientId: true, nativeUnit: true },
    }),
    older ? loadGap(accountId, store.id, prev, older) : null,
  ])
  return {
    ...base,
    ...gap,
    headline: gapHeadline(gap.rows),
    coverage: gapCoverage({
      // The walk leaves out an item with no recipe unit, so it is not a line here either.
      lineItems: items.filter((i) => i.canonicalIngredient.recipeUnit).map((i) => i.canonicalIngredientId),
      countLines,
      compared: gap.rows.map((r) => r.ingredientId),
    }),
    before: beforeGap && older
      ? { from: dayLabel(older.countedAt), to: dayLabel(prev.countedAt), headline: gapHeadline(beforeGap.rows), change: gapChange(gap.rows, beforeGap.rows) }
      : null,
  }
}

export function getCountReportSectionPromises(opts: { accountId: string; storeId?: string; countId?: string }): StreamedSections<ReportSections> {
  return {
    report: guardSection(
      classify(async (): Promise<ReportData | null> => {
        const stores = await accountStores(opts.accountId)
        const store = pickStore(stores, opts.storeId)
        if (!store) return null
        return loadReport({ accountId: opts.accountId, stores, store, countId: opts.countId })
      }, { retryAction: "count.report", isEmpty: (d) => d === null, emptyReason: "no_stores" }),
      "count.report",
    ),
  }
}

type GapPart = Pick<
  ReportData,
  | "rows" | "missingDollars" | "extraDollars" | "extraUnpriced" | "leftOut" | "wasteDollars" | "theftDollars" | "returnDollars" | "otherDollars"
  | "wasteEntries" | "thrownDollars" | "thrownEntries" | "thrownUnpriced" | "apart" | "offReportEntries" | "offReportDollars" | "offReportUnpriced"
>

/**
 * The gap between two finished counts of one store: a row per item counted
 * both times, and the totals those rows add up to. The Report tab and the
 * Inventory overview's "Went missing" both read this, so they print one figure.
 */
async function loadGap(
  accountId: string,
  storeId: string,
  cur: CountMoment,
  prev: CountMoment,
): Promise<GapPart> {
    // Every figure is the item flow between the two counts (`loadItemFlows`),
    // cut where Inventory cuts it, so an item is missing here what Inventory,
    // the weekly email and the one-item page say is missing. It leaves out a
    // line saved with a box that has no size: that holds only the part that
    // could be converted, and would read the unsized boxes as missing.
    const [flows, waste, items] = await Promise.all([
      loadItemFlows({ accountId, storeId, from: { countId: prev.id, at: prev.flowAt }, to: { countId: cur.id, at: cur.flowAt } }),
      // EVERY reason, over the flow's own window. The rows and the totals
      // are both `sumAdjustments` over these, so they add up.
      prisma.inventoryAdjustment.findMany({
        where: { storeId: storeId, store: { accountId: accountId }, occurredAt: { gte: prev.flowAt, lt: cur.flowAt } },
        select: { canonicalIngredientId: true, reason: true, qty: true, canonicalIngredient: { select: { costPerRecipeUnit: true } } },
      }),
      countItems(accountId),
    ])
    const unitsFor = unitsOf(items)
    const adjBy = new Map<string, ValuedAdjustment[]>()
    for (const a of waste) {
      const list = adjBy.get(a.canonicalIngredientId) ?? []
      list.push({ reason: a.reason, qty: a.qty, cost: a.canonicalIngredient.costPerRecipeUnit })
      adjBy.set(a.canonicalIngredientId, list)
    }
    const onRows = new Set<string>()
    const rows: GapRow[] = []
    for (const [id, ing] of new Map(items.map((i) => [i.canonicalIngredientId, i.canonicalIngredient]))) {
      const f = flows.get(id)
      // Counted whole both times, with what came in and what sold known: anything else can't be compared.
      if (!f || !ing.recipeUnit || f.start === null || f.cameIn === null || f.end === null || f.sold === null || f.short === null) continue
      onRows.add(id)
      const should = f.end + f.short
      const logged = adjBy.get(id) ?? []
      const adj = sumAdjustments(logged)
      const thrown = logged.filter((e) => isThrownOut(e.reason))
      // Said in the unit the item is shown in; dollars are worked out first.
      const shown = unitsFor(id)?.shown ?? shownUnit({ name: ing.name, recipeUnit: ing.recipeUnit, layers: [] })
      const k = shown.per
      rows.push({
        ingredientId: id,
        name: plainName(ing.name),
        rawName: ing.name,
        unit: shown.noun,
        last: f.start / k,
        delivered: f.cameIn / k,
        moved: (f.movedIn - f.movedOut) / k,
        used: (f.sold + (f.trim.state === "measured" ? (f.trim.qty ?? 0) : 0)) / k,
        waste: adj.qty.waste / k,
        thrown: thrown.reduce((t, e) => t + e.qty, 0) / k,
        thrownDollars: thrown.reduce((t, e) => t + e.qty * (e.cost ?? 0), 0),
        theft: adj.qty.shrink / k,
        returned: adj.qty.return / k,
        other: adj.qty.other / k,
        should: should / k,
        counted: f.end / k,
        missing: f.short / k,
        missingDollars: f.shortDollars,
        untold: gapCantTell({ should }),
        wasteDollars: adj.dollars.waste,
        theftDollars: adj.dollars.shrink,
        returnDollars: adj.dollars.return,
        otherDollars: adj.dollars.other,
        partial: f.rough,
      })
    }
    rows.sort((a, b) => (b.missingDollars ?? 0) - (a.missingDollars ?? 0))
    const offEntries = [...adjBy].filter(([id]) => !onRows.has(id)).flatMap(([, list]) => list)
    const off = sumAdjustments(offEntries)
    const onEntries = [...adjBy].filter(([id]) => onRows.has(id)).flatMap(([, list]) => list)
    const thrownOn = onEntries.filter((e) => isThrownOut(e.reason))
    const apartOf = (id: GapApart["id"]): GapApart => {
      const list = onEntries.filter((e) => !isThrownOut(e.reason) && reasonClass(e.reason) === id)
      const priced = list.filter((e) => e.cost != null)
      return {
        id,
        label: REASON_CLASS_LABEL[id],
        entries: list.length,
        unpriced: list.length - priced.length,
        dollars: priced.length ? priced.reduce((t, e) => t + e.qty * (e.cost ?? 0), 0) : null,
      }
    }
    return {
      ...reportTotals(rows),
      rows,
      wasteEntries: onEntries.filter((e) => reasonClass(e.reason) === "waste").length,
      thrownEntries: thrownOn.length,
      thrownUnpriced: thrownOn.filter((e) => e.cost == null).length,
      apart: [apartOf("shrink"), apartOf("return")],
      offReportEntries: Object.values(off.entries).reduce((t, n) => t + n, 0),
      offReportDollars: Object.values(off.dollars).reduce((t, n) => t + n, 0),
      offReportUnpriced: offEntries.filter((e) => e.cost == null).length,
    }
}

/** "Went missing" between a store's two most recent finished counts. Null until there are two. */
export type LatestGap = GapHeadline & {
  from: string
  to: string
}

/** The pair itself: its rows, and the two moments it runs between. */
type LatestPair = LatestGap & { rows: GapRow[]; fromAt: string; toAt: string; extraDollars: number; thrownEntries: number }

/**
 * A store's two most recent finished counts, newest first: the pair every
 * "since the last inventory" figure runs between. Null until there are two.
 * One read, once per request.
 */
export const latestTwoCounts = cache(async (accountId: string, storeId: string): Promise<{ cur: CountMoment; prev: CountMoment } | null> => {
  // Read with every other store's newest counts asked for in this render
  // (Inventory's home asks for each store's, and each store's draft order for
  // its last one): one query for all of them. See the helper.
  const [cur, prev] = await newestFinishedCounts(accountId, storeId)
  return cur && prev ? { cur, prev } : null
})

/** A finished count: which one, when, and where its stretch is cut (`flowAt`, `newestFinishedCounts`). */
type CountMoment = { id: string; countedAt: Date; flowAt: Date }

/**
 * A store's two most recent finished counts and the gap between them, once
 * per request: the Overview tile, the Report tab's by-store comparison and
 * the one-item page all start here.
 */
const loadLatestPair = cache(async (accountId: string, storeId: string): Promise<LatestPair | null> => {
  const two = await latestTwoCounts(accountId, storeId)
  if (!two) return null
  const { cur, prev } = two
  const gap = await loadGap(accountId, storeId, cur, prev)
  return {
    from: dayLabel(prev.countedAt), to: dayLabel(cur.countedAt), ...gapHeadline(gap.rows), rows: gap.rows,
    fromAt: prev.countedAt.toISOString(), toAt: cur.countedAt.toISOString(), extraDollars: gap.extraDollars, thrownEntries: gap.thrownEntries,
  }
})

export async function loadLatestGap(accountId: string, storeId: string): Promise<LatestGap | null> {
  const pair = await loadLatestPair(accountId, storeId)
  if (!pair) return null
  return { from: pair.from, to: pair.to, items: pair.items, unpriced: pair.unpriced, missingDollars: pair.missingDollars }
}

/**
 * The report's totals, from its rows and nothing else — so the rows add up to
 * them. Missing is SHORTAGES only; overages are their own figure rather than
 * dropped (or netted against the shortages, which would hide both). Both are
 * `gapTotals`, so a row whose expected amount is below zero is in neither,
 * as on Not accounted for. What was logged is real whatever the sum says, so
 * the logged columns add up over every row.
 */
export function reportTotals(rows: GapRow[]): Pick<
  ReportData,
  "missingDollars" | "extraDollars" | "extraUnpriced" | "leftOut" | "wasteDollars" | "thrownDollars" | "theftDollars" | "returnDollars" | "otherDollars"
> {
  const sum = (f: (r: GapRow) => number) => rows.reduce((t, r) => t + f(r), 0)
  const t = gapTotals(rows)
  return {
    missingDollars: t.shortDollars ?? 0,
    extraDollars: t.extraDollars,
    extraUnpriced: rows.filter((r) => !r.untold && r.missing < 0 && r.missingDollars === null).length,
    leftOut: t.leftOut,
    wasteDollars: sum((r) => r.wasteDollars),
    thrownDollars: sum((r) => r.thrownDollars),
    theftDollars: sum((r) => r.theftDollars),
    returnDollars: sum((r) => r.returnDollars),
    otherDollars: sum((r) => r.otherDollars),
  }
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export type SetupItem = {
  id: string
  ingredientId: string
  name: string
  /** As the bills say it. */
  rawName: string
  hasPhoto: boolean
  area: string
  place: Place
  /** Where it can be moved to. */
  places: StoredPlace[]
  unit: string
  /** The unit in words: "slices" for an item counted one by one. */
  unitWord: string
  units: string[]
  layers: Layer[]
  /** What the app says this item in when no box is picked: "sleeves". */
  said: string
  /** The stores not buying it for now, by id. */
  notBuying: string[]
}
export type SetupOption = {
  id: string
  name: string
  fullName: string
  spend: number
  /** A recipe uses it. One that is not on the list is never entered, so nothing can say if it is missing. */
  inRecipes: boolean
  places: StoredPlace[]
}
export type SetupData = {
  /** In the order the crew walk. */
  items: SetupItem[]
  stores: StoreOption[]
  /** Ingredients that can be added, biggest 60-day spend first. */
  options: SetupOption[]
}
export type SetupSections = { setup: SectionData<SetupData> }

export function getCountSetupSectionPromises(opts: { accountId: string }): StreamedSections<SetupSections> {
  return {
    setup: guardSection(
      classify(async (): Promise<SetupData> => {
        const since = new Date(Date.now() - 60 * DAY_MS)
        const [items, ings, spend, stores, notBuying] = await Promise.all([
          countItems(opts.accountId),
          prisma.canonicalIngredient.findMany({
            where: { accountId: opts.accountId, recipeUnit: { not: null } },
            select: { id: true, name: true, recipeIngredients: { select: { id: true }, take: 1 } },
            orderBy: { name: "asc" },
          }),
          prisma.invoiceLineItem.groupBy({
            by: ["canonicalIngredientId"],
            where: { canonicalIngredientId: { not: null }, invoice: { accountId: opts.accountId, invoiceDate: { gte: since }, status: { not: "REJECTED" } } },
            _sum: { extendedPrice: true },
          }),
          accountStores(opts.accountId),
          loadNotBuying({ accountId: opts.accountId }),
        ])
        const spendBy = new Map(spend.map((s) => [s.canonicalIngredientId, s._sum.extendedPrice ?? 0]))
        return {
          stores,
          items: items.flatMap((it) => {
            const unit = it.canonicalIngredient.recipeUnit
            if (!unit) return []
            const name = plainName(it.canonicalIngredient.name)
            return [{
              id: it.id,
              ingredientId: it.canonicalIngredientId,
              name,
              rawName: it.canonicalIngredient.name,
              hasPhoto: it.canonicalIngredient.photoBlobPathname != null,
              area: it.area,
              place: placeOf({ area: it.area, name }),
              places: placesFor(name),
              unit,
              unitWord: recipeUnitWords({ name: it.canonicalIngredient.name, recipeUnit: unit }).noun,
              units: unitChoices(unit),
              layers: layersFor(it.layers, unit),
              said: shownUnit({ name: it.canonicalIngredient.name, recipeUnit: unit, layers: [layersFor(it.layers, unit).map((l) => ({ ...l, say: false }))] }).noun,
              notBuying: stores.filter((s) => notBuying(s.id, it.canonicalIngredientId)).map((s) => s.id),
            }]
          }),
          options: ings
            .map((i): SetupOption => {
              const name = plainName(i.name)
              return { id: i.id, name, fullName: i.name, spend: spendBy.get(i.id) ?? 0, inRecipes: i.recipeIngredients.length > 0, places: placesFor(name) }
            })
            .sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name)),
        }
      }, { retryAction: "count.setup" }),
      "count.setup",
    ),
  }
}
