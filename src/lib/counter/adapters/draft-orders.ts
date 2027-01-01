import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { getAccountStoreRows } from "@/lib/account-stores"
import { anchorLineWhere } from "@/lib/inventory/anchor-line"
import { lastCounts } from "@/lib/inventory/last-count"
import {
  loadStoreInventoryContext,
  loadStoreRows,
  runningOnHandFromContext,
  dailyDepletionRateFromContext,
} from "@/lib/inventory/store-inventory-context"
import type { RunningOnHandResult } from "@/lib/inventory/running-on-hand"
import { computeForecastShapedDepletion, readForecastRows } from "@/lib/inventory/forecast-depletion"
import { loadLatestVendors } from "@/lib/inventory/latest-vendors"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"
import { NO_VENDOR, daysUntilOut, draftLine, type DraftLine } from "@/lib/counter/draft-orders"
import { countedAgo } from "@/lib/counter/counted-ago"
import { fmtQty } from "@/lib/counter/count-layers"
import { plainName } from "@/lib/counter/plain-names"
import { amountWords, caseNote } from "@/lib/counter/shown-unit"
import { plural, qtyWords, type DisplayUnit } from "@/lib/counter/inventory-plain"
import { unitWord } from "@/lib/counter/bill-units"
import { weekdayDay } from "@/lib/counter/when"
import { loadPacks, type PackOf } from "./shown-units"
import { loadNotBuying } from "@/lib/inventory/not-buying"
import { classify, guardSection, type StreamedSections } from "./types"
import { loadItemFlows, type LoadedItemFlow } from "./item-flow"
import { newestFinishedCounts, withFlowAt, type FinishedCount } from "./inventory-home-counts"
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
 * the daily rate is sold + trim a day, over the same span or the last
 * `RATE_MIN_DAYS`, whichever is longer: an inventory finished this evening
 * has no sales after it yet, and a rate read over those hours would order
 * nothing. Sold there is every order line and add-on through the recipes, so
 * an "Add Tomato", a halal swap and a measured trim all reach the order.
 *
 * An item the flow cannot read whole keeps the old name-based reading for
 * both on hand and rate (`runningOnHandFromContext`, and the forecast or
 * recent-sales rate), so one row never mixes the two: an item never on that
 * inventory or entered there with a box of no size (no start), with no bills
 * on file or a line that will not convert (came in unknown), in no recipe
 * (sold unknown), or with nothing sold in the rate's span (as before, the
 * forecast or recent sales decide whether it is drafted).
 * Bills not checked yet count as came in, as everywhere else; the figure is
 * then rough, and rough is fine to order from, so it is not said here.
 *
 * Tenancy: `loadStoreDraft` is the one way in, and it finds the store among
 * the account's own (`getAccountStoreRows`, by `accountId`) before anything
 * else: the inventory context it then loads, and the store rows the flow and
 * the forecast are handed from it, filter by `storeId` alone, so a store from
 * another account stops here. Ingredients and lead times are filtered by the account, and invoice
 * lines go through `invoice.store.accountId`.
 */

const DAY_MS = 86_400_000
const FORECAST_DAYS = 14
/** Used when a vendor has too few invoices to measure. Said on the line. */
const FALLBACK_LEAD_DAYS = 3
/** The use rate is read over at least this many days: every weekday once. */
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
  /** Whole days until it has to be ordered: 0 today, 1 tomorrow. */
  sendIn: number
  /** The day `daysLeft` is measured from, YYYY-MM-DD: today, or tomorrow once today's sales are in. */
  startDay: string
  /** Days of use the order holds past `leadDays` and the days it should last, to be safe. */
  spare: number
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
  /** An uploaded photo is served for the item. */
  hasPhoto: boolean
  /** Whole cases to order. Null when no case size is set: the order is in `unit`. */
  cases: number | null
  /** What the order is stepped in: the case, or the shown unit with no case size. */
  buy: Pick<DisplayUnit, "one" | "noun">
  /** One `buy` in recipe units. */
  per: number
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
  /** How many days a delivery takes: what the owner typed, or the usual guess. */
  leadDays: number
  /** False while `leadDays` is the guess. */
  leadSet: boolean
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
  /** Recipe units a day from what sold, add-ons and trim in. Null when the flow can't rate it. */
  perDay: number | null
  /** The store is not buying it for now, so running out of it asks for nothing. */
  notBuying?: true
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
  outRows: Array<{ vendor: string; vendorKey: string; lead: string; leadDays: number; leadSet: boolean; row: DraftRow }>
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

/**
 * The box an order rounds to: the one on Items & sizes, which the owner sets.
 * With no sized box there, the case size stored on the ingredient.
 */
function orderBox(ing: Pick<DraftIngredient, "caseUnit" | "recipeUnitsPerCase">, pack: ReturnType<PackOf>): DisplayUnit | null {
  if (pack.box) return pack.box
  const per = ing.recipeUnitsPerCase
  if (per == null || !(per > 0)) return null
  const code = (ing.caseUnit ?? "case").trim().toLowerCase()
  // Billed one at a time ("EA"), so what comes is the thing itself: a bucket of pickles.
  if (code === "ea" || code === "each") return per === pack.unit.per ? pack.unit : { one: "pack", noun: "packs", per, whole: false }
  const one = unitWord(code) || "case"
  return { one, noun: plural(one), per, whole: false }
}

function countedLabel(at: Date, asOf: Date): string {
  return `Inventory done ${countedAgo(at, asOf)}`
}

function whenLabel(line: DraftLine, asOf: Date): { when: string; urgent: boolean; sendIn: number } {
  if (line.short <= 0) return { when: "Covered", urgent: false, sendIn: 0 }
  if (line.status === "urgent" || line.status === "reorder_now" || !line.orderBy) return { when: "Order today", urgent: true, sendIn: 0 }
  const days = Math.round((line.orderBy.getTime() - asOf.getTime()) / DAY_MS)
  if (days <= 0) return { when: "Order today", urgent: true, sendIn: 0 }
  return { when: `Order by ${weekdayDay(line.orderBy)}`, urgent: false, sendIn: days }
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
  photoBlobPathname: string | null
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
  /** The vendor's delivery days as the owner typed them; undefined until then. */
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
  /** The unit each ingredient is said in, and the box it comes in. */
  packOf: PackOf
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
      photoBlobPathname: true,
    },
  }),
)
const loadLeadTimes = cache((accountId: string) =>
  prisma.vendorLeadTime.findMany({
    where: { accountId },
    select: { vendorNameNormalized: true, medianLeadDays: true },
  }),
)

/**
 * The store's last finished inventory before `countsBefore` (the skip is on)
 * or at or before `asOf`. Its newest two come from the read every store's
 * draft and Not accounted for share (`newestFinishedCounts`): the first of
 * them inside the bound is the answer, as it is the newest count inside it.
 * When neither is, an older one may be, and only then is the store asked on
 * its own, with the query this always ran. Exported for the test.
 */
export async function lastFinishedCount(
  accountId: string,
  storeId: string,
  countsBefore: Date | null,
  asOf: Date,
): Promise<FinishedCount | null> {
  const inBound = (at: Date) => {
    if (countsBefore) return at.getTime() < countsBefore.getTime()
    return at.getTime() <= asOf.getTime()
  }
  const newest = await newestFinishedCounts(accountId, storeId)
  const hit = newest.find((c) => inBound(c.countedAt))
  if (hit) return hit
  // Fewer than two finished counts: every one was looked at, and none is in.
  if (newest.length < 2) return null
  const older = await prisma.stockCount.findFirst({
    where: { storeId, store: { accountId }, status: "COMPLETED", countedAt: countsBefore ? { lt: countsBefore } : { lte: asOf } },
    orderBy: { countedAt: "desc" },
    select: { id: true, countedAt: true, completedAt: true, lines: { select: { updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 1 } },
  })
  return older ? withFlowAt([{ id: older.id, countedAt: older.countedAt, completedAt: older.completedAt, lastLineAt: older.lines?.[0]?.updatedAt ?? null }])[0] : null
}

const loadDraftInputs = cache(async (accountId: string, storeId: string): Promise<DraftInputs> => {
  const asOf = new Date()
  // The account boundary, before any store-scoped read below. The account's
  // stores are one read a request (`getAccountStoreRows`, by `accountId`),
  // shared with the store list and every other store's draft.
  const store = (await getAccountStoreRows(accountId)).find((s) => s.id === storeId)
  if (!store) throw new Error("This store is not in your account")
  const skip = store.draftSkipCount
  const countsBefore = skip ? new Date(asOf.getTime() - SKIP_WINDOW_DAYS * DAY_MS) : null

  // The store's mappings, finished-count lines and adjustments, read once:
  // the inventory context below reads them through the same `cache()`d
  // loader, and the flow and the forecast take theirs from it.
  const storeRows = loadStoreRows(accountId, storeId)

  // The store's last finished inventory (before the skipped week, with the
  // skip on), and each item's flow from it to now. The flow's orders are read
  // back a week further when the inventory is younger than that, for the rate:
  // one read either way.
  const flowRead = lastFinishedCount(accountId, storeId, countsBefore, asOf)
    .then(async (last) =>
      last
        ? {
            at: last.countedAt,
            flows: await loadItemFlows({
              accountId,
              storeId,
              // Cut where its stretch is cut (`flowAt`), not at a filing stamp.
              from: { countId: last.id, at: last.flowAt },
              to: { at: asOf },
              rateFrom: { at: new Date(asOf.getTime() - RATE_MIN_DAYS * DAY_MS) },
              known: storeRows,
            }),
          }
        : null,
    )

  // The forecast window starts today or tomorrow (below: tomorrow once
  // today's sales are in), which is known only once the sales are. Its rows
  // are read now, with the rest, over both possible windows (one day more),
  // and the forecast keeps the days of its own window: the rows its own read
  // returned. The read starts with the page instead of after the sales.
  const todayKey = asOf.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })
  const today = new Date(Date.parse(`${todayKey}T00:00:00Z`))
  const forecastRows = readForecastRows(accountId, [storeId], today, new Date(today.getTime() + (FORECAST_DAYS + 1) * DAY_MS))
  // Awaited by the forecast below; this only keeps a failure while the rest load from being reported as unhandled.
  forecastRows.catch(() => {})

  const [ingredients, leadRows, packOf, liveCtx, vendorLines, olderCounts, flow, notBuying] = await Promise.all([
    loadAccountIngredients(accountId),
    loadLeadTimes(accountId),
    loadPacks(accountId),
    // Skipping swaps in counts older than the store's last ones, so the
    // sales must reach back past them: read them all, as before.
    loadStoreInventoryContext({ storeId, accountId, asOf, earliestStart: countsBefore ? new Date(0) : undefined }),
    // The newest invoice's vendor per ingredient: one row each (see the helper).
    loadLatestVendors(accountId, storeId),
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
          select: { stockCountId: true, canonicalIngredientId: true, qtyInRecipeUnit: true, updatedAt: true, stockCount: { select: { countedAt: true, completedAt: true } } },
        })
      : Promise.resolve(null),
    flowRead,
    loadNotBuying({ accountId, storeIds: [storeId] }),
  ])
  const flowOf = flowReader(flow)
  // Skipping swaps only the starting count. Invoices, sales and waste after it
  // are then rolled forward by the same `runningOnHandFromContext`.
  let ctx = liveCtx
  if (olderCounts) {
    ctx = { ...liveCtx, lastCountByIngredient: lastCounts(olderCounts) }
  }
  // The window starts on the store's own (LA) business day. When sales for
  // today are already in, on hand has had them taken off, so counting today's
  // forecast again would order today's use twice: start tomorrow instead.
  const soldToday = ctx.sales.some((r) => r.date.toISOString().slice(0, 10) === todayKey)
  const from = new Date(today.getTime() + (soldToday ? DAY_MS : 0))
  const forecast = await computeForecastShapedDepletion({
    accountId,
    storeIds: [storeId],
    // Only the items the flow cannot rate need the forecast.
    ingredientIds: ingredients.filter((i) => !flowOf(i.id)).map((i) => i.id),
    from,
    days: FORECAST_DAYS,
    known: {
      ingredients,
      mappings: (await storeRows).mappings.map((m) => ({ storeId, otterItemName: m.otterItemName, recipeId: m.recipeId })),
      forecastRows,
    },
  })

  const leadByVendor = new Map(leadRows.map((r) => [vendorMatchKey(r.vendorNameNormalized), r.medianLeadDays]))
  const vendorOf = new Map<string, string>()
  for (const l of vendorLines) {
    if (l.canonicalIngredientId && !vendorOf.has(l.canonicalIngredientId)) vendorOf.set(l.canonicalIngredientId, l.vendorName)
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
      f ? { baseAt: f.at, onHand: f.onHand, partial: false }
      : tailRate > 0 || ctx.lastCountByIngredient.has(ing.id) ? runningOnHandFromContext(ctx, ing)
      : null
    const paused = notBuying(storeId, ing.id)
    reads.set(ing.id, {
      onHand: oh && oh.baseAt !== null ? oh.onHand : null,
      countedAt: oh?.baseAt ?? null,
      vendor: vendorRaw,
      perDay: f?.ratePerDay ?? null,
      ...(paused ? { notBuying: true as const } : {}),
    })
    // Not buying it for now: what is on hand is still read, nothing is drafted.
    if (paused) continue
    rows.push({
      ing,
      rateFrom,
      series,
      tailRate,
      vendorRaw,
      measured: vendorRaw ? leadByVendor.get(vendorMatchKey(vendorRaw)) : undefined,
      oh,
    })
  }
  return { asOf, skip, countsBefore, from, soldToday, rows, reads, packOf }
})

/**
 * One item's reading from the flow: on hand now from the last inventory and
 * sold + trim a day over the rate's span. Null, so the old engine reads it,
 * unless all of that is known and something was used.
 */
function flowReader(
  flow: { at: Date; flows: Map<string, LoadedItemFlow> } | null,
): (id: string) => { at: Date; onHand: number; ratePerDay: number; days: number } | null {
  if (!flow) return () => null
  return (id) => {
    const f = flow.flows.get(id)
    const r = f?.rate
    if (!f || f.onHandNow === null || !r || r.sold === null) return null
    const ratePerDay = (r.sold + r.trim) / r.days
    return ratePerDay > 0 ? { at: flow.at, onHand: f.onHandNow, ratePerDay, days: r.days } : null
  }
}

/** The draft itself, for one "how long should it last". Arithmetic only: no query. */
function draftFor(inputs: DraftInputs, coverDays: number): StoreDraft {
  const { asOf, from, soldToday, packOf } = inputs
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
    // The arithmetic stays in recipe units; every figure below is said in the
    // unit the rest of the app shows ("40 bottles", never "20,000 ml").
    const pack = packOf({ id: ing.id, name: ing.name, recipeUnit: ing.recipeUnit ?? "" })
    const shown = pack.unit
    const amt = (recipeQty: number) => amountWords(recipeQty, shown).trim()
    // A day's use keeps its decimal: a slow item uses "0.3 bottles", not 0.
    const aDay = (recipeQty: number) => amountWords(recipeQty, { ...shown, whole: false }).trim()

    if (oh.baseAt === null) {
      notCounted.push(plainName(ing.name))
      notCountedIds.push(ing.id)
      stock.push({
        id: ing.id, name: plainName(ing.name), onHand: "—", perDay: aDay(tailRate), daysLeft: null, orderAt: null,
        runsOut: "Not on an inventory", status: "unknown", statusText: "Enter it", counted: "Never on an inventory", stale: false,
      })
      continue
    }
    const counted = countedLabel(oh.baseAt, asOf)
    const stale = asOf.getTime() - oh.baseAt.getTime() > STALE_COUNT_DAYS * DAY_MS
    const leadDays = measured ?? FALLBACK_LEAD_DAYS
    const lead = measured != null ? `Takes ${q(measured)} ${measured === 1 ? "day" : "days"} to arrive` : `Delivery time not set, ${FALLBACK_LEAD_DAYS} days used`
    const box = orderBox(ing, pack)
    const perCase = box?.per ?? null
    const basis =
      rateFrom === "forecast" ? "store's 14-day sales forecast × recipes"
      : rateFrom === "recent" ? "recent sales × recipes"
      : `last ${Math.round(rateFrom.flowDays)} days' sales × recipes, add-ons and trim in`
    const rowOf = (line: ReturnType<typeof draftLine>, onHand: number, extra: Pick<DraftRow, "when" | "urgent" | "sendIn" | "daysLeft" | "how"> & { out?: true }): DraftRow => {
      // With no case size the order is in the shown unit, and nobody sells part of a bottle.
      const orderQty = line.cases != null ? line.orderQty / shown.per : Math.ceil(line.orderQty / shown.per - 1e-9)
      return {
        id: ing.id,
        name: plainName(ing.name),
        unit: shown.noun,
        onHand: amt(onHand),
        perDay: aDay(line.perDay),
        basis,
        order: line.cases != null && box ? qtyWords(line.cases, box) : amt(orderQty * shown.per),
        caseNote: caseNote(shown, box),
        needCaseSize: perCase == null,
        dollars: ing.costPerRecipeUnit != null ? orderQty * shown.per * ing.costPerRecipeUnit : null,
        partial: oh.partial,
        counted,
        stale,
        rawName: ing.name,
        hasPhoto: ing.photoBlobPathname != null,
        startDay: from.toISOString().slice(0, 10),
        spare: line.safetyDays,
        cases: line.cases,
        buy: box ? { one: box.one, noun: box.noun } : { one: shown.one, noun: shown.noun },
        per: perCase ?? shown.per,
        orderQty,
        eachDollars: ing.costPerRecipeUnit != null ? (perCase ?? shown.per) * ing.costPerRecipeUnit : null,
        ...extra,
      }
    }
    if (oh.onHand < 0) {
      belowZero.push(plainName(ing.name))
      stock.push({
        id: ing.id, name: plainName(ing.name), onHand: amt(oh.onHand), perDay: aDay(tailRate), daysLeft: null, orderAt: null,
        runsOut: "Reads below zero", status: "unknown", statusText: "Do it again", counted, stale,
      })
      const empty = draftLine({ onHand: 0, series, tailRate, leadDays, coverDays, recipeUnitsPerCase: perCase, asOf })
      if (empty.orderQty > 0) {
        outRows.push({
          vendor: vendorRaw ?? NO_VENDOR,
          // The same key the no-vendor card is made with, so the two are one card (#488).
          vendorKey: normalizeVendorName(vendorRaw ?? NO_VENDOR),
          lead, leadDays, leadSet: measured != null,
          row: rowOf(empty, oh.onHand, {
            when: "Order today",
            urgent: true,
            sendIn: 0,
            daysLeft: 0,
            how: `Works out below zero (${amt(oh.onHand)}), so worked out from an empty shelf: use ${amt(empty.need)} over ${q(empty.windowDays)} days`,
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
      recipeUnitsPerCase: perCase,
      asOf,
    })
    const { when, urgent, sendIn } = whenLabel(line, asOf)
    const daysLeft = daysUntilOut(oh.onHand, series, tailRate)
    const ordering = line.orderQty > 0
    stock.push({
      id: ing.id,
      name: plainName(ing.name),
      onHand: amt(oh.onHand),
      perDay: aDay(line.perDay),
      daysLeft,
      orderAt: leadDays + line.safetyDays,
      runsOut:
        daysLeft == null ? "Not used lately"
        : daysLeft >= 60 ? "Lasts 60+ days"
        : daysLeft < 1 ? "Runs out today"
        : `Runs out ${weekdayDay(new Date(from.getTime() + daysLeft * DAY_MS))}`,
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
      `Use ${amt(line.need)} over ${q(line.windowDays)} days from ${soldToday ? "tomorrow" : "today"} ` +
      `(${q(leadDays)} to arrive + ${coverDays} to last + ${q(line.safetyDays)} buffer) − ${amt(oh.onHand)} on hand = ${amt(line.short)} short` +
      (box ? `, ${amt(box.per)} a ${box.one}, rounded up` : ", rounded up")

    // Grouped on the normalized name, so "SYSCO" and "Sysco" are one vendor.
    const key = vendorRaw ? normalizeVendorName(vendorRaw) : ""
    let g = groups.get(key)
    if (!g) {
      g = {
        vendor: vendorRaw ?? NO_VENDOR,
        lead, leadDays, leadSet: measured != null,
        rows: [],
        dollars: 0,
        unpriced: 0,
      }
      groups.set(key, g)
    }
    const row = rowOf(line, oh.onHand, { when, urgent, sendIn, daysLeft, how })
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
