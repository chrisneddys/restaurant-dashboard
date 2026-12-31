import { SPLH_TOLERANCE } from "@/lib/splh"

/**
 * Scheduled hours against the hours a day's forecast would earn.
 *
 * The ribbon used to render staffing as `+1` / `-1` / "no schedule" — a
 * direction with no magnitude, and mostly "no schedule", because the staffing
 * classifier read `HarriDailyLabor.forecastCost` and that table carries no rows
 * past today. `HarriShift` has the published schedule, in hours, roughly two
 * weeks out.
 *
 * "Needed" is the store's own median sales-per-labor-hour for that weekday
 * (`weekdayTargets` in `lib/splh`), not a target nobody configured. So the lane
 * says "staffed for a typical Saturday" or "not", which the data supports.
 * It is a productivity benchmark, not an optimum — if the store is habitually
 * short on Saturdays, a typical Saturday is what it measures against.
 */
export type LaborLaneStatus =
  /** Fewer hours than the forecast earns. */
  | "short"
  /** More hours than the forecast earns. */
  | "heavy"
  /** Within tolerance either way. */
  | "level"
  /** No shifts published for the day at all. */
  | "unscheduled"
  /** No forecast, or no history for this weekday to judge against. */
  | "unknown"

export interface LaborLane {
  scheduledHours: number
  /** Hours the forecast earns at this weekday's typical productivity. */
  neededHours: number | null
  /** scheduled − needed. Negative means short. */
  gapHours: number | null
  status: LaborLaneStatus
  /** Shifts published with nobody assigned (`HarriShift.isVirtual`). */
  unfilledSlots: number
  /**
   * The same three figures before `round1`, for anything that AGGREGATES them.
   *
   * The rounded fields above are what a day's ribbon prints, and rounding
   * there is right — nobody reads "7.43 hours short". But `computeVitals`
   * sums a week of days and rounds again, which is sum-of-rounded where
   * round-of-summed is meant, and each day's error compounds rather than
   * cancels. Small over seven days; wrong in the way that stops being small
   * the moment someone sums a month.
   */
  exact: {
    scheduledHours: number
    neededHours: number | null
    gapHours: number | null
  }
  /**
   * Set when the lane covers several stores: the forecast sales its hours are
   * for (stores with a schedule that day), and of those the ones `neededHours`
   * was worked out from. A rate divides by these, never by the whole day.
   */
  counted?: { hoursRevenue: number; neededRevenue: number }
  /** Several stores: the ones with sales forecast and no schedule posted, so not counted. */
  unposted?: string[]
  /** Several stores: the ones with a schedule and no sales forecast to hold it against, so not counted. */
  unforecast?: string[]
}

const round1 = (n: number) => Math.round(n * 10) / 10

export function computeLaborLane(input: {
  forecastRevenue: number
  scheduledHours: number
  /** Median $/labor-hour for this weekday; null when history is too thin. */
  targetSplh: number | null
  unfilledSlots: number
}): LaborLane {
  const { forecastRevenue, scheduledHours, targetSplh, unfilledSlots } = input

  const blank = {
    scheduledHours: round1(scheduledHours),
    neededHours: null,
    gapHours: null,
    exact: { scheduledHours, neededHours: null, gapHours: null },
    unfilledSlots,
  }

  if (targetSplh == null || targetSplh <= 0 || forecastRevenue <= 0) {
    return { ...blank, status: "unknown" }
  }

  const exactNeeded = forecastRevenue / targetSplh
  const neededHours = round1(exactNeeded)

  // Distinct from "short": nobody has published anything, which is a different
  // conversation with the manager than a schedule that is merely thin.
  if (scheduledHours <= 0) {
    return {
      ...blank,
      neededHours,
      exact: { scheduledHours, neededHours: exactNeeded, gapHours: null },
      status: "unscheduled",
    }
  }

  const exactGap = scheduledHours - exactNeeded
  const gapHours = round1(exactGap)
  // Same tolerance the SPLH chart uses, so the two surfaces agree about which
  // days are worth flagging.
  const slack = neededHours * SPLH_TOLERANCE

  return {
    scheduledHours: round1(scheduledHours),
    neededHours,
    gapHours,
    unfilledSlots,
    exact: { scheduledHours, neededHours: exactNeeded, gapHours: exactGap },
    status: gapHours < -slack ? "short" : gapHours > slack ? "heavy" : "level",
  }
}

/**
 * Several stores' day as one lane, added up from each store's own.
 *
 * A store that has not posted its schedule is left out of both sides and
 * named: with its sales in and its hours missing, the day read as short of
 * staff when nobody had said anything about that store's staff (#493).
 */
export function combineLanes(stores: ReadonlyArray<{ name: string; revenue: number; lane: LaborLane }>): LaborLane {
  const trading = stores.filter((s) => s.revenue > 0)
  const posted = trading.filter((s) => s.lane.exact.scheduledHours > 0)
  const judged = posted.filter((s) => s.lane.exact.gapHours !== null)
  const sum = (of: ReadonlyArray<{ revenue: number; lane: LaborLane }>, f: (s: { revenue: number; lane: LaborLane }) => number) =>
    of.reduce((t, s) => t + f(s), 0)

  const scheduledHours = sum(posted, (s) => s.lane.exact.scheduledHours)
  const exact = {
    scheduledHours,
    neededHours: judged.length > 0 ? sum(judged, (s) => s.lane.exact.neededHours ?? 0) : null,
    gapHours: judged.length > 0 ? sum(judged, (s) => s.lane.exact.gapHours ?? 0) : null,
  }
  const slack = (exact.neededHours ?? 0) * SPLH_TOLERANCE
  return {
    scheduledHours: round1(scheduledHours),
    neededHours: exact.neededHours === null ? null : round1(exact.neededHours),
    gapHours: exact.gapHours === null ? null : round1(exact.gapHours),
    unfilledSlots: stores.reduce((n, s) => n + s.lane.unfilledSlots, 0),
    exact,
    counted: { hoursRevenue: sum(posted, (s) => s.revenue), neededRevenue: sum(judged, (s) => s.revenue) },
    unposted: trading.filter((s) => s.lane.exact.scheduledHours <= 0).map((s) => s.name),
    unforecast: stores.filter((s) => s.revenue <= 0 && s.lane.exact.scheduledHours > 0).map((s) => s.name),
    status:
      posted.length === 0
        ? trading.length > 0 ? "unscheduled" : "unknown"
        : exact.gapHours === null
          ? "unknown"
          : exact.gapHours < -slack ? "short" : exact.gapHours > slack ? "heavy" : "level",
  }
}
