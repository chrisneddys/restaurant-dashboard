import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { anchorLineWhere } from "@/lib/inventory/anchor-line"
import {
  loadStoreInventoryContext,
  runningOnHandFromContext,
  dailyDepletionRateFromContext,
} from "@/lib/inventory/store-inventory-context"
import type { RunningOnHandResult } from "@/lib/inventory/running-on-hand"
import { computeForecastShapedDepletion } from "@/lib/inventory/forecast-depletion"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { daysUntilOut, draftLine, type DraftLine } from "@/lib/counter/draft-orders"
import { countedAgo } from "@/lib/counter/counted-ago"
import { fmtQty } from "@/lib/counter/count-layers"
import { plainName } from "@/lib/counter/plain-names"
import { classify, guardSection, type StreamedSections } from "./types"
import { loadItemFlows, type LoadedItemFlow } from "./item-flow"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * Count & waste — Orders: a draft of what each vendor should bring a store,
 * for the owner to test against what they would have ordered. "Skip this
 * week's count" (`Store.draftSkipCount`) drafts as if the last 7 days' counts
 * never happened, rolling on hand forward from the count before. The arithmetic is
 * `draftLine` in `draft-orders.ts`; this file only gathers its inputs.
 *
 * What is left and how fast it goes come from the item flow
 * (`loadItemFlows`, Inventory's own figures), from the store's last finished
 * inventory to now: on hand is start + came in − sold − trim − logged, and
 * the daily rate is sold + trim a day. The rate is read over at least a week
 * (`RATE_MIN_DAYS`): from the last inventory when it is that old, else from
 * the newest one that is, to now. An inventory finished this evening has no
 * sales after it yet, and a rate read over those hours would order nothing.
 * Sold there is every order line and add-on through the recipes, so an "Add
 * Tomato", a halal swap and a measured trim all reach the order. An item the flow cannot
 * read keeps the old name-based reading (`runningOnHandFromContext`, and the
 * forecast or recent-sales rate): one never on that inventory, or entered
 * there with a box of no size (no start), or with no bills on file or a line
 * that will not convert (came in unknown), or in no recipe (sold unknown).
 * Bills not checked yet count as came in, as everywhere else; the figure is
 * then rough, and rough is fine to order from, so it is not said here.
 *
 * Tenancy: `loadStoreDraft` is the one way in, and it reads the store by
 * `id` AND `accountId` before anything else: the inventory context it then
 * loads filters by `storeId` alone, so a store from another account stops
 * here. Ingredients and lead times are filtered by the account, and invoice
 * lines go through `invoice.store.accountId`.
 */

const DAY_MS = 86_400_000
const FORECAST_DAYS = 14
/** Used when a vendor has too few invoices to measure. Said on the line. */
const FALLBACK_LEAD_DAYS = 3
/**
 * The use rate is read over at least this many days: every weekday once. An
 * inventory younger than this is not where the rate starts from; the newest
 * one at least this old is.
 */
const RATE_MIN_DAYS = 7
/** Past this many days since the last count, a line says the count was skipped. */
export const STALE_COUNT_DAYS = 7
/** "Skip this week's count" ignores counts newer than this. */
const SKIP_WINDOW_DAYS = 7

export type DraftRow = {
  id: string
  name: string
  unit: string
  onHand: string
  perDay: string
  /** Where the expected use came from, in words. */
  basis: string
  /** "Order today" / "Order by Fri 14" / "Covered". */
  when: string
  urgent: boolean
  /** "3 cases" or "40 oz" when the case size is unknown. */
  order: string
  /** "3 × 30 lb" — what a case is, when known. */
  caseNote: string | null
  needCaseSize: boolean
  /** How the number was reached, one line, for the "how" fold. */
  how: string
  dollars: number | null
  /** Some deliveries since the count could not be turned into recipe units. */
  partial: boolean
  /** "Counted today" / "Counted 9 days ago": how far the on-hand has rolled forward. */
  counted: string
  /** More than a week since the last count, so the estimate has drifted further. */
  stale: boolean
  /** The invoice name, for the item's photo. */
  rawName: string
  /** Whole cases to order. Null when no case size is set: the order is in `unit`. */
  cases: number | null
  /** "case" / "bag": what one of `cases` is called. */
  caseWord: string
  /** What the order brings in, in `unit`. */
  orderQty: number
  /** What one case (or, with no case size, one `unit`) costs. Null with no price. */
  eachDollars: number | null
  /** Days until the shelf runs out at expected use. Null when it cannot be read. */
  daysLeft: number | null
  /**
   * On hand works out below zero: the inventory found none or too few and
   * sales since have used more. The amount is worked out from an empty shelf.
   * Only in `StoreDraft.outRows`, never in `vendors`.
   */
  out?: true
}

export type DraftVendor = {
  vendor: string
  lead: string
  rows: DraftRow[]
  dollars: number
  unpriced: number
}

/** One line of the Stock view: what is on the shelf and how long it lasts. */
export type StockRow = {
  id: string
  name: string
  onHand: string
  perDay: string
  /** Days until it runs out at expected use; null when it can't be read. */
  daysLeft: number | null
  /** Days until an order must be placed to arrive in time (lead + buffer). */
  orderAt: number | null
  /** "Runs out Fri Nov 14", "Lasts 60+ days", "Not counted". */
  runsOut: string
  status: "now" | "soon" | "ok" | "unknown"
  statusText: string
  counted: string
  stale: boolean
}

/** What the draft worked out for one ingredient, whether or not anything uses it. */
export type DraftRead = {
  /** The count it starts from, rolled forward to now, in recipe units. Null with no count to start from. */
  onHand: number | null
  /** When that count was taken. Null with no count to start from. */
  countedAt: Date | null
  /** The vendor on its most recent invoice at this store. */
  vendor: string | null
}

/** One store's draft, plus the per-ingredient reading the shelf views are built on. */
export type StoreDraft = {
  vendors: DraftVendor[]
  /** Items with enough, left off. */
  covered: number
  /** Used by sales and never on a finished inventory at this store. */
  notCounted: string[]
  /** The same items, by ingredient id. */
  notCountedIds: string[]
  /** On hand works out below zero. */
  belowZero: string[]
  /**
   * Those items as order lines worked out from an empty shelf, each with the
   * vendor it would go to. Left out of `vendors`: whether to put them on a
   * list is the caller's call (To order does, for a store whose inventory is
   * this week's and whole).
   */
  outRows: Array<{ vendor: string; vendorKey: string; lead: string; row: DraftRow }>
  stock: StockRow[]
  reads: Map<string, DraftRead>
  /** "Skip this week's count" is on for this store. */
  skip: boolean
  /**
   * With the skip on, only counts finished before this moment are read. Null:
   * every finished count. The shelf views read the same counts the draft did.
   */
  countsBefore: Date | null
}

/**
 * One store's draft, once per request. Order next, the Inventory overview, the
 * Shelf tab and the store switcher all read THIS, so "order today" on one of
 * them is the same line as on the others.
 *
 * Everything that does not depend on how long the order should last (the
 * queries, on hand, the use rate) is `loadDraftInputs`, also once per request:
 * Order next at "two weeks" beside a switcher at the default does that work
 * once and only the last step twice. Throws when the store is not in the
 * account.
 */
export const loadStoreDraft = cache(
  async (accountId: string, storeId: string, coverDays: number): Promise<StoreDraft> =>
    draftFor(await loadDraftInputs(accountId, storeId), coverDays),
)

function q(n: number): string {
  return fmtQty(Math.round(n * 10) / 10)
}

function dayLabel(d: Date): string {
  return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "America/Los_Angeles" })
}

function countedLabel(at: Date, asOf: Date): string {
  return `Inventory done ${countedAgo(at, asOf)}`
}

function whenLabel(line: DraftLine, asOf: Date): { when: string; urgent: boolean } {
  if (line.short <= 0) return { when: "Covered", urgent: false }
  if (line.status === "urgent" || line.status === "reorder_now" || !line.orderBy) return { when: "Order today", urgent: true }
  const days = Math.round((line.orderBy.getTime() - asOf.getTime()) / DAY_MS)
  if (days <= 0) return { when: "Order today", urgent: true }
  return { when: `Order by ${dayLabel(line.orderBy)}`, urgent: false }
}

type DraftIngredient = {
  id: string
  name: string
  recipeUnit: string | null
  costPerRecipeUnit: number | null
  caseUnit: string | null
  recipeUnitsPerCase: number | null
  innerPackUnit: string | null
  innerPacksPerCase: number | null
}

/** What the draft reads of on hand: the flow's, or the old engine's. */
type OnHandRead = Pick<RunningOnHandResult, "baseAt" | "onHand" | "partial">

/** Where the use rate came from: the flow over so many days, the forecast, or the old engine's recent sales. */
type RateFrom = { flowDays: number } | "forecast" | "recent"

/** One ingredient, as far as it can be read without knowing how long the order should last. */
type IngredientRead = {
  ing: DraftIngredient
  rateFrom: RateFrom
  series: number[]
  tailRate: number
  vendorRaw: string | null
  /** The vendor's measured delivery time; undefined when there are too few invoices. */
  measured: number | undefined
  /** The count rolled forward. Null only when nothing uses the item and it has no count. */
  oh: OnHandRead | null
}

type DraftInputs = {
  asOf: Date
  skip: boolean
  countsBefore: Date | null
  /** The first day of the forecast window, and whether today's sales are already in. */
  from: Date
  soldToday: boolean
  rows: IngredientRead[]
  reads: Map<string, DraftRead>
}

/**
 * The two reads a draft makes that are the account's, not the store's: every
 * ingredient and every vendor's measured delivery time. Once per request, so
 * drafting three stores for Inventory's home reads them once, not three times.
 */
const loadAccountIngredients = cache((accountId: string) =>
  prisma.canonicalIngredient.findMany({
    where: { accountId },
    orderBy: { name: "asc" },
    select: {
      id: true, name: true, recipeUnit: true, costPerRecipeUnit: true,
      caseUnit: true, recipeUnitsPerCase: true, innerPackUnit: true, innerPacksPerCase: true,
    },
  }),
)
const loadLeadTimes = cache((accountId: string) =>
  prisma.vendorLeadTime.findMany({
    where: { accountId },
    select: { vendorNameNormalized: true, medianLeadDays: true },
  }),
)

const loadDraftInputs = cache(async (accountId: string, storeId: string): Promise<DraftInputs> => {
  const asOf = new Date()
  // The account boundary, before any store-scoped read below.
  const store = await prisma.store.findFirst({
    where: { id: storeId, accountId },
    select: { draftSkipCount: true },
  })
  if (!store) throw new Error("This store is not in your account")
  const skip = store.draftSkipCount
  const countsBefore = skip ? new Date(asOf.getTime() - SKIP_WINDOW_DAYS * DAY_MS) : null

  // The store's last finished inventory (before the skipped week, with the
  // skip on), and each item's flow from it to now: on hand. The rate's flow
  // starts at the newest inventory at least a week old, which is the same one
  // unless the last is younger; only then is a second flow read.
  const finishedBy = (before: Date, strictly: boolean) =>
    prisma.stockCount.findFirst({
      where: { storeId, store: { accountId }, status: "COMPLETED", countedAt: strictly ? { lt: before } : { lte: before } },
      orderBy: { countedAt: "desc" },
      select: { id: true, countedAt: true },
    })
  const rateBefore = new Date(asOf.getTime() - RATE_MIN_DAYS * DAY_MS)
  const flowFrom = (c: { id: string; countedAt: Date }) =>
    loadItemFlows({ accountId, storeId, from: { countId: c.id, at: c.countedAt }, to: { at: asOf } }).then((flows) => ({ at: c.countedAt, flows }))
  const flowRead = Promise.all([
    countsBefore ? finishedBy(countsBefore, true) : finishedBy(asOf, false),
    finishedBy(rateBefore, false),
  ]).then(async ([last, rateStart]) => {
    if (!last) return null
    const onHand = flowFrom(last)
    const rate = !rateStart || rateStart.id === last.id ? onHand : flowFrom(rateStart)
    return { onHand: await onHand, rate: await rate }
  })

  const [ingredients, leadRows, liveCtx, vendorLines, olderCounts, flow] = await Promise.all([
    loadAccountIngredients(accountId),
    loadLeadTimes(accountId),
    // Skipping swaps in counts older than the store's last ones, so the
    // sales must reach back past them: read them all, as before.
    loadStoreInventoryContext({ storeId, accountId, asOf, earliestStart: countsBefore ? new Date(0) : undefined }),
    prisma.invoiceLineItem.findMany({
      where: { canonicalIngredientId: { not: null }, invoice: { storeId, store: { accountId } } },
      orderBy: { invoice: { invoiceDate: "desc" } },
      select: { canonicalIngredientId: true, invoice: { select: { vendorName: true } } },
    }),
    // Only for "Skip this week's count": the counts from before the last 7 days.
    countsBefore
      ? prisma.stockCountLine.findMany({
          where: {
            ...anchorLineWhere,
            stockCount: {
              storeId,
              store: { accountId },
              status: "COMPLETED",
              countedAt: { lt: countsBefore },
            },
          },
          orderBy: { stockCount: { countedAt: "desc" } },
          select: { canonicalIngredientId: true, qtyInRecipeUnit: true, stockCount: { select: { countedAt: true } } },
        })
      : Promise.resolve(null),
    flowRead,
  ])
  const flowOf = flowReader(flow, asOf)
  // Skipping swaps only the starting count. Invoices, sales and waste after it
  // are then rolled forward by the same `runningOnHandFromContext`.
  let ctx = liveCtx
  if (olderCounts) {
    const base = new Map<string, { qtyInRecipeUnit: number; countedAt: Date }>()
    for (const l of olderCounts) {
      if (!base.has(l.canonicalIngredientId)) base.set(l.canonicalIngredientId, { qtyInRecipeUnit: l.qtyInRecipeUnit, countedAt: l.stockCount.countedAt })
    }
    ctx = { ...liveCtx, lastCountByIngredient: base }
  }
  // The window starts on the store's own (LA) business day. When sales for
  // today are already in, on hand has had them taken off, so counting today's
  // forecast again would order today's use twice: start tomorrow instead.
  const todayKey = asOf.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })
  const soldToday = ctx.sales.some((r) => r.date.toISOString().slice(0, 10) === todayKey)
  const from = new Date(Date.parse(`${todayKey}T00:00:00Z`) + (soldToday ? DAY_MS : 0))
  const forecast = await computeForecastShapedDepletion({
    accountId,
    storeIds: [storeId],
    // Only the items the flow cannot rate need the forecast.
    ingredientIds: ingredients.filter((i) => !flowOf(i.id)).map((i) => i.id),
    from,
    days: FORECAST_DAYS,
  })

  const leadByVendor = new Map(leadRows.map((r) => [r.vendorNameNormalized, r.medianLeadDays]))
  const vendorOf = new Map<string, string>()
  for (const l of vendorLines) {
    if (l.canonicalIngredientId && !vendorOf.has(l.canonicalIngredientId)) vendorOf.set(l.canonicalIngredientId, l.invoice.vendorName)
  }

  const rows: IngredientRead[] = []
  const reads = new Map<string, DraftRead>()
  for (const ing of ingredients) {
    const f = flowOf(ing.id)
    let rateFrom: RateFrom
    let series: number[] = []
    let tailRate: number
    if (f) {
      rateFrom = { flowDays: f.days }
      tailRate = f.ratePerDay
    } else {
      const shaped = forecast.get(ing.id)
      const useForecast = shaped != null && shaped.totalQty > 0
      rateFrom = useForecast ? "forecast" : "recent"
      series = useForecast ? shaped.days.map((d) => d.qty) : []
      tailRate = useForecast ? shaped.meanPerDay : dailyDepletionRateFromContext(ctx, ing).ratePerDay
    }
    const vendorRaw = vendorOf.get(ing.id) ?? null
    // Nothing on the menu uses it, by forecast or by recent sales: there is no
    // sales-based reason to order it, so it is left to the owner. The shelf
    // views still read what is on hand (a delivery since a counted zero means
    // it is no longer out); only a counted item is worth that walk.
    const oh: OnHandRead | null =
      f && f.onHand !== null ? { baseAt: f.at, onHand: f.onHand, partial: false }
      : tailRate > 0 || ctx.lastCountByIngredient.has(ing.id) ? runningOnHandFromContext(ctx, ing)
      : null
    reads.set(ing.id, {
      onHand: oh && oh.baseAt !== null ? oh.onHand : null,
      countedAt: oh?.baseAt ?? null,
      vendor: vendorRaw,
    })
    rows.push({
      ing,
      rateFrom,
      series,
      tailRate,
      vendorRaw,
      measured: vendorRaw ? leadByVendor.get(normalizeVendorName(vendorRaw)) : undefined,
      oh,
    })
  }
  return { asOf, skip, countsBefore, from, soldToday, rows, reads }
})

type Flow = { at: Date; flows: Map<string, LoadedItemFlow> }

/**
 * One item's reading from the flows: on hand now from the last inventory
 * (null when the flow cannot say) and sold + trim a day over the rate's
 * window. Null when the rate's flow has no sold for it (not on the list, in
 * no recipe), or there is no inventory to start from: the old engine reads it
 * then.
 */
function flowReader(
  flow: { onHand: Flow; rate: Flow } | null,
  asOf: Date,
): (id: string) => { at: Date; onHand: number | null; ratePerDay: number; days: number } | null {
  if (!flow) return () => null
  // At least a day, for a store whose only inventory is hours old.
  const days = Math.max(1, (asOf.getTime() - flow.rate.at.getTime()) / DAY_MS)
  return (id) => {
    const r = flow.rate.flows.get(id)
    if (!r || r.sold === null) return null
    // Sold is known, so a measured trim's amount is too; an unmeasured trim takes nothing.
    const trim = r.trim.state === "measured" ? (r.trim.qty ?? 0) : 0
    return { at: flow.onHand.at, onHand: flow.onHand.flows.get(id)?.onHandNow ?? null, ratePerDay: (r.sold + trim) / days, days }
  }
}

/** The draft itself, for one "how long should it last". Arithmetic only: no query. */
function draftFor(inputs: DraftInputs, coverDays: number): StoreDraft {
  const { asOf, from, soldToday } = inputs
  const groups = new Map<string, DraftVendor>()
  const notCounted: string[] = []
  const notCountedIds: string[] = []
  const belowZero: string[] = []
  const outRows: StoreDraft["outRows"] = []
  const stock: StockRow[] = []
  let covered = 0

  for (const { ing, rateFrom, series, tailRate, vendorRaw, measured, oh } of inputs.rows) {
    // No use rate: nothing to draft. Its on-hand reading is in `reads`.
    if (!(tailRate > 0) || !oh) continue
    const unit = ing.recipeUnit ?? ""

    if (oh.baseAt === null) {
      notCounted.push(plainName(ing.name))
      notCountedIds.push(ing.id)
      stock.push({
        id: ing.id, name: plainName(ing.name), onHand: "—", perDay: `${q(tailRate)} ${unit}`, daysLeft: null, orderAt: null,
        runsOut: "Not on an inventory", status: "unknown", statusText: "Enter it", counted: "Never on an inventory", stale: false,
      })
      continue
    }
    const counted = countedLabel(oh.baseAt, asOf)
    const stale = asOf.getTime() - oh.baseAt.getTime() > STALE_COUNT_DAYS * DAY_MS
    const leadDays = measured ?? FALLBACK_LEAD_DAYS
    const lead = measured != null ? `Arrives in about ${q(measured)} days` : `Delivery time not measured yet, ${FALLBACK_LEAD_DAYS} days used`
    const perCase = ing.recipeUnitsPerCase
    const caseWord = (ing.caseUnit ?? "case").toLowerCase() === "cs" ? "case" : (ing.caseUnit ?? "case").toLowerCase()
    const basis =
      rateFrom === "forecast" ? "store's 14-day sales forecast × recipes"
      : rateFrom === "recent" ? "recent sales × recipes"
      : `last ${Math.round(rateFrom.flowDays)} days' sales × recipes, add-ons and trim in`
    const rowOf = (line: ReturnType<typeof draftLine>, onHand: number, extra: Pick<DraftRow, "when" | "urgent" | "daysLeft" | "how"> & { out?: true }): DraftRow => ({
      id: ing.id,
      name: plainName(ing.name),
      unit,
      onHand: `${q(onHand)} ${unit}`,
      perDay: `${q(line.perDay)} ${unit}`,
      basis,
      order: line.cases != null ? `${line.cases} ${line.cases === 1 ? caseWord : `${caseWord}s`}` : `${q(line.orderQty)} ${unit}`,
      caseNote: perCase ? `1 ${caseWord} = ${q(perCase)} ${unit}` : null,
      needCaseSize: perCase == null,
      dollars: ing.costPerRecipeUnit != null ? line.orderQty * ing.costPerRecipeUnit : null,
      partial: oh.partial,
      counted,
      stale,
      rawName: ing.name,
      cases: line.cases,
      caseWord,
      orderQty: line.orderQty,
      eachDollars: ing.costPerRecipeUnit != null ? (perCase ?? 1) * ing.costPerRecipeUnit : null,
      ...extra,
    })
    if (oh.onHand < 0) {
      belowZero.push(plainName(ing.name))
      stock.push({
        id: ing.id, name: plainName(ing.name), onHand: `${q(oh.onHand)} ${unit}`, perDay: `${q(tailRate)} ${unit}`, daysLeft: null, orderAt: null,
        runsOut: "Reads below zero", status: "unknown", statusText: "Do it again", counted, stale,
      })
      const empty = draftLine({ onHand: 0, series, tailRate, leadDays, coverDays, recipeUnitsPerCase: perCase, asOf })
      if (empty.orderQty > 0) {
        outRows.push({
          vendor: vendorRaw ?? "No invoice at this store yet",
          vendorKey: vendorRaw ? normalizeVendorName(vendorRaw) : "",
          lead,
          row: rowOf(empty, oh.onHand, {
            when: "Order today",
            urgent: true,
            daysLeft: 0,
            how: `Works out below zero (${q(oh.onHand)} ${unit}), so worked out from an empty shelf: use ${q(empty.need)} ${unit} over ${q(empty.windowDays)} days`,
            out: true,
          }),
        })
      }
      continue
    }

    const line = draftLine({
      onHand: oh.onHand,
      series,
      tailRate,
      leadDays,
      coverDays,
      recipeUnitsPerCase: ing.recipeUnitsPerCase,
      asOf,
    })
    const { when, urgent } = whenLabel(line, asOf)
    const daysLeft = daysUntilOut(oh.onHand, series, tailRate)
    const ordering = line.orderQty > 0
    stock.push({
      id: ing.id,
      name: plainName(ing.name),
      onHand: `${q(oh.onHand)} ${unit}`,
      perDay: `${q(line.perDay)} ${unit}`,
      daysLeft,
      orderAt: leadDays + line.safetyDays,
      runsOut:
        daysLeft == null ? "Not used lately"
        : daysLeft >= 60 ? "Lasts 60+ days"
        : daysLeft < 1 ? "Runs out today"
        : `Runs out ${dayLabel(new Date(from.getTime() + daysLeft * DAY_MS))}`,
      status: !ordering ? "ok" : urgent ? "now" : "soon",
      statusText: !ordering ? "Enough" : when,
      counted,
      stale,
    })
    // `orderQty`, not `short`: float noise can leave a sliver short that rounds to 0 cases.
    if (!ordering) {
      covered++
      continue
    }

    const how =
      `Use ${q(line.need)} ${unit} over ${q(line.windowDays)} days from ${soldToday ? "tomorrow" : "today"} ` +
      `(${q(leadDays)} to arrive + ${coverDays} to last + ${q(line.safetyDays)} buffer) − ${q(oh.onHand)} on hand = ${q(line.short)} ${unit} short` +
      (perCase ? `, ${q(perCase)} ${unit} a case, rounded up` : ", rounded up")

    // Grouped on the normalized name, so "SYSCO" and "Sysco" are one vendor.
    const key = vendorRaw ? normalizeVendorName(vendorRaw) : ""
    let g = groups.get(key)
    if (!g) {
      g = {
        vendor: vendorRaw ?? "No invoice at this store yet",
        lead,
        rows: [],
        dollars: 0,
        unpriced: 0,
      }
      groups.set(key, g)
    }
    const row = rowOf(line, oh.onHand, { when, urgent, daysLeft, how })
    g.rows.push(row)
    const dollars = row.dollars
    if (dollars != null) g.dollars += dollars
    else g.unpriced++
  }

  const vendors = [...groups.values()]
  for (const g of vendors) g.rows.sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.name.localeCompare(b.name))
  vendors.sort((a, b) => Number(b.rows.some((r) => r.urgent)) - Number(a.rows.some((r) => r.urgent)) || a.vendor.localeCompare(b.vendor))
  // Soonest to run out first; unreadable lines (not counted, below zero) on top
  // because they need a hand before anything else can be trusted.
  const rank = (r: StockRow) => (r.status === "unknown" ? -1 : r.daysLeft ?? 999)
  stock.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
  return { vendors, covered, notCounted, notCountedIds, belowZero, outRows, stock, reads: inputs.reads, skip: inputs.skip, countsBefore: inputs.countsBefore }
}
