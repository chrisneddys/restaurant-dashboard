import type { Attribution } from "@/lib/dashboard/model-call"
import { forecastRevenueOf, type ForecastRevenueColumns } from "@/lib/forecasts/reconciliation-prefs"

/**
 * Today's prediction, moved by the orders that have come in.
 *
 * The nightly writes today's forecast at 3 AM and never looks again. This is
 * the one function that brings it up to date; Week ahead, the Labor page, the
 * staffing forecast and Ask all go through it, so they show the same figure.
 *
 *     factor     = (TRUST x D + S) / (TRUST x D + E)
 *     hours left = morning forecast x factor
 *     today      = sold so far + morning sales x share of the day left x factor
 *
 * D is the morning's orders forecast for the whole day, S the orders so far,
 * E what the morning forecast had for the same part of the day, both from 5 AM
 * on: trade past midnight was last night's. A big TRUST keeps the rest of the
 * day near the morning forecast.
 *
 * TRUST was picked on days to Nov 29 2026 and checked on Nov 30 to Dec 23, on
 * the forecast of 2026-12-25. Miss on the full day's sales, all days:
 *
 *                 3 AM    4 PM    8 PM   10 PM
 *     Hollywood    7%      6%      5%      3%
 *     Van Nuys    12%      8%      6%      4%
 *     Glendale    10%      8%      7%      3%
 *
 * Nearly all of it comes from knowing what is already sold. The factor adds a
 * little; the hours still to come are not much easier to call at 6 PM than at
 * 3 AM.
 *
 * The likely range shrinks with the square root of the share of the day left,
 * which held 83 to 90 days in 100 at every hour from noon to 10 PM.
 */
const TRUST = 1.5

/** Under this share of the day's expected orders, the morning forecast stands. */
const MIN_SHARE = 0.05

/**
 * With no order since an hour that should have had this many by now, a store
 * is taken as shut for the day: it closed early, and the evening the morning
 * forecast still holds will not come. Over 425 store days this fired on
 * Thanksgiving at all three stores and once wrongly, on an afternoon Otter
 * went quiet; the next sync puts such a day right.
 */
const SILENT_ORDERS = 10

/** Orders before this hour are last night's late trade: they say nothing about how today is going. */
const DAY_STARTS = 5

export interface StoreToday {
  /** What the hours left are multiplied by, against the morning. */
  factor: number
  /** Share of the day's expected orders still to come, by the morning forecast. */
  left: number
  /** Net sales so far. */
  sold: number
  /** Orders per hour, 0 to 23: what came in, then what is still expected. */
  orders: number[]
  /** The same for each hour of the morning forecast that is still to come, 0 to 1. */
  hourLeft: number[]
  /** It stopped selling well before the forecast did; see `SILENT_ORDERS`. */
  shut: boolean
}

export interface TodaySoFar {
  /** YYYY-MM-DD at the stores. */
  day: string
  /** When the orders were last read from Otter. */
  at: Date
  byStore: Map<string, StoreToday>
}

/** What a day's figure was this morning, and when it was last moved. */
export interface MorningFigure {
  /** ISO instant: a saved view comes back through JSON. */
  at: string
  morning: number
  /** How many of the stores in the figure are taken as shut for the day. */
  shut: number
}

/**
 * One store's day so far, or null when the morning forecast should stand: too
 * early, no forecast, or no orders since last night. A store with nothing by the
 * afternoon is shut or not syncing, and this cannot tell which.
 */
export function storeToday(input: {
  /** The morning forecast's orders per hour, by hour. */
  morning: ReadonlyMap<number, number>
  soFar: ReadonlyArray<{ hour: number; orderCount: number; netSales: number }>
  /** The stores' clock when the orders were read, in hours: 15.5 is 3:30 PM. */
  now: number
}): StoreToday | null {
  const { morning, soFar, now } = input
  const hourLeft = Array.from({ length: 24 }, (_, h) => Math.min(1, Math.max(0, h + 1 - now)))
  const expected = hourLeft.map((_, h) => morning.get(h) ?? 0)
  const day = expected.reduce((a, b) => a + b, 0)
  if (!(day > 0)) return null
  const ahead = expected.reduce((a, o, h) => a + o * hourLeft[h]!, 0) / day
  if (1 - ahead < MIN_SHARE) return null

  const came = Array.from({ length: 24 }, () => 0)
  let sold = 0
  for (const r of soFar) {
    if (r.hour < 0 || r.hour > 23) continue
    came[r.hour]! += r.orderCount
    sold += r.netSales
  }
  const orders = came.reduce((a, o, h) => (h < DAY_STARTS ? a : a + o), 0)
  const due = expected.reduce((a, o, h) => (h < DAY_STARTS ? a : a + o * (1 - hourLeft[h]!)), 0)
  const lastOrder = came.findLastIndex((o) => o > 0)
  if (lastOrder < DAY_STARTS) return null

  const silent = expected.reduce((a, o, h) => (h > lastOrder ? a + o * (1 - hourLeft[h]!) : a), 0)
  const shut = silent >= SILENT_ORDERS
  if (shut) hourLeft.fill(0)

  const factor = (TRUST * day + orders) / (TRUST * day + due)
  return {
    factor,
    left: shut ? 0 : ahead,
    shut,
    sold,
    orders: expected.map((o, h) => came[h]! + o * hourLeft[h]! * factor),
    hourLeft,
  }
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10)

function storeOn(soFar: TodaySoFar | null, storeId: string, date: Date): StoreToday | null {
  if (soFar === null || dayKey(date) !== soFar.day) return null
  return soFar.byStore.get(storeId) ?? null
}

/** A whole-day sales forecast row, moved if it is today's. Any other row comes back as it is. */
export function updateRevenueRow<Row extends ForecastRevenueColumns & { storeId: string; forecastDate: Date }>(
  row: Row,
  soFar: TodaySoFar | null,
): Row & { updated?: MorningFigure } {
  const store = storeOn(soFar, row.storeId, row.forecastDate)
  if (store === null || soFar === null) return row
  const was = forecastRevenueOf(row)
  // A day marked closed is a forecast of nothing, whatever the hours say.
  if (!(was.revenue > 0)) return row
  const now = store.sold + was.revenue * store.left * store.factor
  const shrink = Math.sqrt(store.left * store.factor)
  return {
    ...row,
    predictedRevenue: now,
    p10: was.p10 === null ? null : Math.max(store.sold, now - (was.revenue - was.p10) * shrink),
    p90: was.p90 === null ? null : now + (was.p90 - was.revenue) * shrink,
    reconciledRevenue: null,
    reconciledP10: null,
    reconciledP90: null,
    reconciledAt: null,
    updated: { at: soFar.at.toISOString(), morning: was.revenue, shut: store.shut ? 1 : 0 },
  }
}

/** Hourly forecast rows, today's moved: orders that came in, then what is still expected. */
export function updateHourRows<
  Row extends {
    storeId: string
    forecastDate: Date
    hourBucket: number
    predictedOrders: number
    p10?: number | null
    p90?: number | null
  },
>(rows: Row[], soFar: TodaySoFar | null): Row[] {
  if (soFar === null) return rows
  return rows.map((row) => {
    const store = storeOn(soFar, row.storeId, row.forecastDate)
    const orders = store?.orders[row.hourBucket]
    if (store === null || orders === undefined) return row
    const shrink = Math.sqrt(store.hourLeft[row.hourBucket]! * store.factor)
    const low = row.p10 == null ? row.p10 : Math.max(0, orders - (row.predictedOrders - row.p10) * shrink)
    const high = row.p90 == null ? row.p90 : orders + (row.p90 - row.predictedOrders) * shrink
    return { ...row, predictedOrders: orders, p10: low, p90: high }
  })
}

/** The reasons behind today's figure, with the orders so far as the last one, so they still add up. */
export function withOrdersSoFar(
  attribution: Attribution | null,
  figure: number,
  updated: MorningFigure | undefined,
): Attribution | null {
  if (attribution === null || updated === undefined) return attribution
  return {
    base: attribution.base,
    groups: [...attribution.groups, { label: "Orders so far today", value: figure - updated.morning }],
  }
}
