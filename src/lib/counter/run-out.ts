import { getAccountStoreRows } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"
import { loadItemMappings } from "@/lib/inventory/store-inventory-context"
import {
  computeReorderRecommendation,
  type ReorderStatus,
} from "@/lib/inventory/reorder-recommendation"
import {
  computeForecastShapedDepletion,
  coverDaysFromSeries,
  readForecastRows,
} from "@/lib/inventory/forecast-depletion"
import { DEFAULT_FALLBACK_LEAD_DAYS } from "@/lib/inventory/vendor-lead-time"
import { vendorMatchKey } from "@/lib/vendor-normalize"
import { loadPacks } from "@/lib/counter/adapters/shown-units"
import { loadStoreDraft } from "@/lib/counter/adapters/draft-orders"
import { loadOrderBoard } from "@/lib/counter/adapters/inventory-home"
import { loadOverOrdered } from "@/lib/counter/adapters/inventory-plain"
import { loadOnTheWay } from "@/lib/counter/adapters/sent-orders"
import { runningLow } from "@/lib/counter/inventory-home"
import { DEFAULT_COVER_DAYS } from "@/lib/counter/draft-orders"
import { shortStoreName } from "@/lib/checks/names"
import { businessWallClock } from "@/lib/counter/business-date"
import { plainName } from "@/lib/counter/plain-names"
import { amountWords } from "@/lib/counter/shown-unit"
import type { DisplayUnit } from "@/lib/counter/inventory-plain"
import { weekDayLabel } from "@/lib/counter/week-window"
import { weekdayDay } from "@/lib/counter/when"
import type { Tone } from "@/components/counter"

/**
 * "What you will run out of" — the week ahead, read against the shelf.
 *
 * The verdict at the top of this page can already say a stockout HAPPENED:
 * "1 Slider and Fries ran out, −$2,034". This section is the same event four
 * days earlier.
 *
 * ## One shelf
 *
 * What is on hand is To order's own reading (`loadStoreDraft().reads`): the
 * last inventory rolled forward by the item flow, with add-ons, trim, logged
 * losses and moves between stores in it. This page used to walk the shelf by
 * itself and missed all four, so it and To order could disagree.
 *
 * How fast it goes is the same flow's rate a day, spread over the coming days
 * the way the forecast says they will sell (`runOutSeries`). An item the flow
 * cannot rate uses the forecast's own recipe demand. On hand already has
 * today's sales off it, so today only takes what is left of its trade
 * (`todayLeft`). The forecast is written about a week ahead; days past its
 * last one repeat the same weekday.
 *
 * An item already out is the first row, not a missing one. One that works out
 * below zero is listed only where To order lists it: at a store whose
 * inventory is this week's and whole. Items left off To order as Over-ordered
 * are left off here too, until they run low (`loadOverOrdered`).
 *
 * ## The thresholds still belong to `computeReorderRecommendation`
 *
 * The status is not recomputed here. The forecast-shaped cover is converted
 * back into the effective rate that produces it (`onHand / coverDays`) and put
 * through the same pure function the inventory dashboard uses, so "reorder
 * now" means one thing in this product rather than two. Only the RATE changed;
 * the judgement about it did not move.
 *
 * ## Tenancy
 *
 * `accountId` filters the ingredient read, the lead-time read and the recipe
 * graph. `storeIds` must already be resolved — this module never resolves its
 * own store context and never reads the session.
 */

/** How far the forecast can shape demand. Past this the tail is extrapolated. */
const RUN_OUT_HORIZON_DAYS = 14
/** How many rows the desk draws, and how far that stretches when more have to be ordered now. */
const RUN_OUT_SHOWN = 4
const RUN_OUT_SHOWN_MAX = 8
/** The hour the stores start selling, for how much of today is left. */
const TRADE_STARTS = 10
/** The bar's full span, in days. A row with more cover than this fills it. */
const RUN_OUT_SCALE_DAYS = 7

export interface RunOutRow {
  key: string
  /** The ingredient. */
  name: string
  /** "IFS, takes 2 days to arrive": most recent vendor, measured lead time. */
  meta: string
  /** Which store's shelf, when more than one is in view. Null otherwise. */
  store: string | null
  /** Days of cover at the flat rate a day, with no forecast shape. Null when that rate is not known. */
  flatCoverDays: number | null
  /** Days of cover consumed at the week's own forecast demand. */
  forecastCoverDays: number | null
  /** True when on-hand outlasted the forecast horizon and the tail is a flat extrapolation. */
  extrapolated: boolean
  /** Measured median vendor lead time, in days. */
  leadDays: number
  /** `max(1, 0.5 × leadDays)` — `computeReorderRecommendation`'s own. */
  safetyDays: number
  /** leadDays + safetyDays. Where the marker sits on both bars. */
  reorderLineDays: number
  status: ReorderStatus
  /** "Friday at close": the day it goes and how far into that day's trade. "Out now" when it is gone. */
  outLabel: string
  /** Nothing left on the shelf now. */
  out: boolean
  /** "Order now" / "Order Fri" / "Fine". */
  tag: string
  tagTone: Tone
  /** How much to bring in, by the box or the unit it is shown in. Empty when nothing is owed. */
  qty: string
  href: string
}

export interface RunOut {
  rows: RunOutRow[]
  /** How many are past the reorder line — the number in the section head. */
  hot: number
  /** True when any row's explosion was incomplete. */
  partial: boolean
  horizonDays: number
  scaleDays: number
}

interface RunOutInput {
  accountId: string
  /** Already resolved. See the file note. */
  storeIds: string[]
  /** The business day the week starts on, as a UTC midnight. */
  asOf: Date
  /** The moment on hand is read at: how much of today is still to sell. Now when left out. */
  now?: Date
}

const MS_PER_DAY = 24 * 60 * 60 * 1000
const weekdayName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" })

/**
 * The menu item forecast run-out works from: the stores' rows dated
 * `asOf`'s UTC day to `RUN_OUT_HORIZON_DAYS` later. Exported so Decisions'
 * "What will sell" (today to the end of next week, always inside this window)
 * reads the same call and cuts its days from it: `readForecastRows` shares one
 * read per render for one window, so the two sections are one query.
 */
export function readRunOutForecastRows(accountId: string, storeIds: string[], asOf: Date) {
  const forecastStart = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate()))
  return readForecastRows(
    accountId,
    storeIds,
    forecastStart,
    new Date(forecastStart.getTime() + RUN_OUT_HORIZON_DAYS * MS_PER_DAY),
  )
}

export async function loadRunOut(input: RunOutInput): Promise<RunOut> {
  const empty: RunOut = {
    rows: [],
    hot: 0,
    partial: false,
    horizonDays: RUN_OUT_HORIZON_DAYS,
    scaleDays: RUN_OUT_SCALE_DAYS,
  }
  if (input.storeIds.length === 0) return empty

  // Every read at once. The forecast needs the ingredient list only to say
  // which ingredients to work out, not to read anything: its rows, the
  // stores' item links and every store's shelf start with the ingredients
  // instead of after them, and the forecast is worked out from what they
  // read (`known`), so its own ingredient and link reads are not made again.
  const forecastRows = readRunOutForecastRows(input.accountId, input.storeIds, input.asOf)
  const [packOf, ingredients, leadTimeRows, storeRows, mappingsByStore, drafts, board, overBy, wayBy] = await Promise.all([
    loadPacks(input.accountId),
    prisma.canonicalIngredient.findMany({
      where: { accountId: input.accountId },
      orderBy: [{ name: "asc" }],
      select: {
        id: true,
        name: true,
        recipeUnit: true,
        // Without the pack fields every case-priced delivery is dropped and
        // on-hand reads far too low. See `convertDelivered` in usage-math.ts.
        caseUnit: true,
        recipeUnitsPerCase: true,
        innerPackUnit: true,
        innerPacksPerCase: true,
      },
    }),
    prisma.vendorLeadTime.findMany({
      where: { accountId: input.accountId },
      select: { vendorNameNormalized: true, medianLeadDays: true, sampleSize: true },
    }),
    // Only needed to label a row when the reader is looking at more than one
    // kitchen — stock is per shelf, so an aggregate view has to say whose.
    input.storeIds.length > 1
      ? getAccountStoreRows(input.accountId).then((rows) =>
          rows.filter((r) => input.storeIds.includes(r.id)),
        )
      : Promise.resolve([]),
    // Each store's item links, as the forecast read them for it (one read
    // for every store, shared with the shelf's own).
    Promise.all(input.storeIds.map((storeId) => loadItemMappings(input.accountId, [storeId]))),
    // To order's own reading of each shelf, and its list (which says where an
    // item below zero is really out), and what it leaves off as over-ordered.
    Promise.all(input.storeIds.map((storeId) => loadStoreDraft(input.accountId, storeId, DEFAULT_COVER_DAYS))),
    loadOrderBoard(input.accountId),
    loadOverOrdered(input.accountId),
    loadOnTheWay(input.accountId),
    // Awaited by the forecasts below; here only so a failure is not left unhandled.
    forecastRows.then(() => null),
  ])
  if (ingredients.length === 0) return empty

  const storeNames = new Map(storeRows.map((r) => [r.id, shortStoreName(r.name)]))
  const leadByVendor = new Map(
    leadTimeRows.map((r) => [vendorMatchKey(r.vendorNameNormalized), r.medianLeadDays]),
  )
  const ingredientIds = ingredients.map((i) => i.id)

  // Worked out from the rows above: no read. The ingredients are the
  // account's own (`accountId`), as the forecast's own read took them.
  const forecastByStore = await Promise.all(
    input.storeIds.map((storeId, i) =>
      computeForecastShapedDepletion({
        accountId: input.accountId,
        storeIds: [storeId],
        ingredientIds,
        from: input.asOf,
        days: RUN_OUT_HORIZON_DAYS,
        known: { ingredients, mappings: mappingsByStore[i]!, forecastRows },
      }).then((m) => [storeId, m] as const),
    ),
  )
  const forecastLookup = new Map(forecastByStore)
  const forecastByDay = await forecastRows
  const leftToday = todayLeft(input.asOf, input.now ?? new Date())

  const rows: RunOutRow[] = []
  let partial = false

  for (const [i, storeId] of input.storeIds.entries()) {
    const { reads } = drafts[i]!
    const forecast = forecastLookup.get(storeId)
    const covered = coveredDays(input.asOf, forecastByDay.filter((r) => r.storeId === storeId))
    const week = weekShape([...(forecast?.values() ?? [])].map((f) => f.days.map((d) => d.qty)), covered)
    const left = new Set((overBy.get(storeId) ?? []).map((o) => o.id))
    const listed = (board?.stores.find((s) => s.id === storeId)?.vendors ?? []).flatMap((v) => v.rows)
    const outNow = new Set(listed.filter((r) => r.out).map((r) => r.id))
    const low = new Set(listed.filter(runningLow).map((r) => r.id))

    const way = wayBy.get(storeId)

    for (const ing of ingredients) {
      // An order for it is on the way: there is nothing left to do about it.
      if (way?.has(ing.id)) continue
      const read = reads.get(ing.id)
      // An ingredient nobody has ever counted has no anchored on-hand, and a
      // cover figure taken from a zero base is a stockout this page would
      // announce every week for something sitting on the shelf.
      if (!read || read.onHand === null || read.notBuying) continue
      // Below zero is out only where To order says so; anywhere else the
      // inventory is old or part done and the amount can't be told.
      if (read.onHand < 0 && !outNow.has(ing.id)) continue
      const onHand = Math.max(0, read.onHand)
      const out = onHand === 0
      if (left.has(ing.id) && !out && !low.has(ing.id)) continue

      const shaped = forecast?.get(ing.id)
      const days = shaped && shaped.totalQty > 0 ? shaped.days.map((d) => d.qty) : null
      const ahead = runOutSeries(read.perDay, days, week, covered)
      if (!ahead) continue
      if (shaped?.partial) partial = true
      const perDay = ahead.perDay
      const series = [ahead.series[0]! * leftToday, ...ahead.series.slice(1)]

      const vendorRaw = read.vendor
      const leadDays =
        (vendorRaw ? leadByVendor.get(vendorMatchKey(vendorRaw)) : undefined)
        ?? DEFAULT_FALLBACK_LEAD_DAYS

      const crossed = out ? { coverDays: 0, beyondHorizon: false } : coverDaysFromSeries(onHand, series, perDay)
      if (crossed.coverDays === null) continue
      // The crossing in days from now, today being only what is left of it.
      const into = crossed.coverDays
      const cover = { coverDays: into < 1 ? into * leftToday : into - (1 - leftToday), beyondHorizon: crossed.beyondHorizon }

      // The SAME thresholds the inventory dashboard applies, fed the rate the
      // forecast-shaped cover implies rather than the trailing mean.
      const effectiveRate = cover.coverDays > 0 ? onHand / cover.coverDays : perDay
      const reco = computeReorderRecommendation({
        onHand,
        ratePerDay: effectiveRate,
        leadDays,
        asOf: input.asOf,
      })
      const flatCover = read.perDay ? onHand / read.perDay : null

      rows.push({
        key: `${storeId}:${ing.id}`,
        name: plainName(ing.name),
        // Unit, vendor and lead time FIRST. The caption is one line and
        // ellipsises; with more than one store in view the store name led it
        // and ate the whole row, leaving four captions that all read
        // "CHRIS N EDDYS - HOLL…". The store is the least load-bearing of the
        // four and so it is the one that gets trimmed.
        meta: [
          vendorRaw ?? "No vendor yet",
          `takes ${round1(leadDays)} ${leadDays === 1 ? "day" : "days"} to arrive`,
        ].join(", "),
        store: input.storeIds.length > 1 ? (storeNames.get(storeId) ?? null) : null,
        flatCoverDays: flatCover,
        forecastCoverDays: cover.coverDays,
        extrapolated: cover.beyondHorizon,
        leadDays,
        safetyDays: reco.safetyDays,
        reorderLineDays: leadDays + reco.safetyDays,
        status: reco.status,
        outLabel: out ? "Out now" : outLabel(input.asOf, into < 1 ? 1 - leftToday + into * leftToday : into),
        out,
        tag: out ? "Order now" : tagFor(reco.status, input.asOf, reco.reorderBy),
        tagTone: out ? "bad" : toneFor(reco.status),
        qty: owedQty(series, leftToday, onHand, leadDays, reco.safetyDays, packOf({ id: ing.id, name: ing.name, recipeUnit: ing.recipeUnit ?? "" })),
        href: `/dashboard/count/item/${encodeURIComponent(ing.id)}?store=${encodeURIComponent(storeId)}`,
      })
    }
  }

  // Most urgent first: least slack against the reorder line.
  rows.sort((a, b) => {
    const as = (a.forecastCoverDays ?? Infinity) - a.reorderLineDays
    const bs = (b.forecastCoverDays ?? Infinity) - b.reorderLineDays
    return as - bs
  })

  const hot = rows.filter((r) => r.out || r.status === "reorder_now" || r.status === "urgent").length
  return {
    rows: rows.slice(0, Math.max(RUN_OUT_SHOWN, Math.min(RUN_OUT_SHOWN_MAX, hot))),
    hot,
    partial,
    horizonDays: RUN_OUT_HORIZON_DAYS,
    scaleDays: RUN_OUT_SCALE_DAYS,
  }
}

/**
 * How much of `asOf`'s trade is still to come at `now`, 0 to 1. Orders are
 * dated by the clock's own day and come in evenly from about 10am to
 * midnight, so it is the share of those hours left. 1 for any other day.
 */
export function todayLeft(asOf: Date, now: Date): number {
  const wall = businessWallClock(now)
  if (wall.toISOString().slice(0, 10) !== asOf.toISOString().slice(0, 10)) return 1
  const hour = wall.getUTCHours() + wall.getUTCMinutes() / 60
  return Math.min(1, (24 - hour) / (24 - TRADE_STARTS))
}

/** How many days from `asOf` the forecast reaches: to its last dated row, closed days (written as 0) included. */
function coveredDays(asOf: Date, rows: ReadonlyArray<{ forecastDate: Date }>): number {
  const start = Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth(), asOf.getUTCDate())
  return rows.reduce((n, r) => Math.max(n, Math.min(RUN_OUT_HORIZON_DAYS, Math.round((r.forecastDate.getTime() - start) / MS_PER_DAY) + 1)), 0)
}

/**
 * How the coming days share the week, 1 being an average day: the mean of the
 * items' own forecast days. Used for an item only add-ons use (tomatoes),
 * which the menu item forecast cannot see.
 */
export function weekShape(series: ReadonlyArray<ReadonlyArray<number>>, covered: number): number[] {
  const shapes = series.map((s) => shapeOf(s, covered)?.shape).filter((s) => s !== undefined)
  if (shapes.length === 0) return []
  return shapes[0]!.map((_, d) => shapes.reduce((t, s) => t + (s[d] ?? 0), 0) / shapes.length)
}

/**
 * One item's days over its mean day. Only the `covered` days are the
 * forecast's: a zero there is a closed day, while a day past them has simply
 * not been forecast yet and repeats the same weekday, or an average day. The
 * mean counts closed days, as the rate a day does. Null when it is not
 * forecast to sell.
 */
function shapeOf(days: ReadonlyArray<number>, covered: number): { mean: number; shape: number[] } | null {
  const known = days.slice(0, covered).map((q) => Math.max(0, q))
  const total = known.reduce((t, q) => t + q, 0)
  if (!(total > 0)) return null
  const mean = total / known.length
  return { mean, shape: days.map((_, d) => (known[d] ?? known[d - 7] ?? mean) / mean) }
}

/**
 * What an item uses each coming day: the rate a day it really goes at
 * (`perDay`, add-ons and trim in) spread the way the forecast says the days
 * will sell, its own days first, else the store's (`week`), else flat. With
 * no rate, the forecast's own demand. Null when neither is known.
 */
export function runOutSeries(
  perDay: number | null,
  days: ReadonlyArray<number> | null,
  week: ReadonlyArray<number>,
  covered: number,
): { perDay: number; series: number[] } | null {
  const own = days && shapeOf(days, covered)
  const rate = perDay !== null && perDay > 0 ? perDay : own?.mean
  if (rate === undefined) return null
  const shape = own?.shape ?? (week.length > 0 ? week : Array.from({ length: RUN_OUT_HORIZON_DAYS }, () => 1))
  return { perDay: rate, series: shape.map((w) => w * rate) }
}

function round1(v: number): string {
  return (Math.round(v * 10) / 10).toString()
}

/**
 * When it goes, in the owner's words.
 *
 * The fraction is of that day's TRADE, not of its clock — the crossing was
 * interpolated inside the day by `coverDaysFromSeries`, which consumed the
 * day's predicted demand, not its hours. Restaurant demand is weighted to the
 * evening, so a third of a day's trade is roughly lunch and two thirds of it
 * is roughly dinner service. Three words rather than a time, because a time
 * would be a precision the arithmetic does not have.
 */
function outLabel(asOf: Date, coverDays: number): string {
  const whole = Math.floor(coverDays)
  const fraction = coverDays - whole
  const day = new Date(asOf.getTime() + whole * MS_PER_DAY)
  // Six days out or more, the weekday alone could mean either week.
  const label = whole < 6 ? weekdayName.format(day) : weekdayDay(day.toISOString().slice(0, 10))
  const when = fraction < 0.34 ? "open" : fraction < 0.7 ? "lunch" : "close"
  return `${label} at ${when}`
}

function tagFor(status: ReorderStatus, asOf: Date, reorderBy: Date | null): string {
  if (status === "urgent" || status === "reorder_now") return "Order now"
  if (status === "no_signal") return "Not known"
  if (status === "reorder_soon" && reorderBy) {
    const days = Math.max(0, Math.round((reorderBy.getTime() - asOf.getTime()) / MS_PER_DAY))
    if (days <= 0) return "Order now"
    return `Order ${weekDayLabel(
      new Date(asOf.getTime() + days * MS_PER_DAY).toISOString().slice(0, 10),
    ).split(" ")[0]}`
  }
  return "Fine"
}

function toneFor(status: ReorderStatus): Tone {
  if (status === "urgent" || status === "reorder_now") return "bad"
  if (status === "reorder_soon") return "warn"
  return "good"
}

/**
 * What to bring in: the demand between now and the far side of the reorder
 * line, less what is already on the shelf. Rounded up to something a person
 * can order. Empty when the shelf already covers it — this column is an
 * instruction, and an instruction to order nothing is noise.
 */
function owedQty(
  series: number[],
  leftToday: number,
  onHand: number,
  leadDays: number,
  safetyDays: number,
  pack: { unit: DisplayUnit; box: DisplayUnit | null },
): string {
  const through = Math.ceil(leadDays + safetyDays)
  let need = 0
  for (let i = 0; i < Math.min(through, series.length); i++) need += series[i]
  // Today is part gone, so the same number of days reaches into one more.
  need += (series[through] ?? 0) * (1 - leftToday)
  const owed = need - onHand
  if (owed <= 0) return ""
  // Bought by the box, so said by the whole box; else by the whole unit.
  const by = pack.box ?? pack.unit
  const count = Math.ceil(owed / by.per)
  return amountWords((by.per === pack.unit.per && count >= 20 ? Math.ceil(count / 5) * 5 : count) * by.per, by)
}
