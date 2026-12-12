// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import "server-only"
import { getSession } from "@/lib/auth-scope"
import { hasOwnerAccess } from "@/lib/auth"
import { getAccountStoreRows } from "@/lib/account-stores"
import { cached, stableKey } from "@/lib/cache/cached"
import { otterRangeTags, rangeTtl } from "@/lib/cache/range"
import { todayInLA } from "@/lib/dashboard-utils"
import { getNetSalesByPeriod } from "@/app/actions/store/pnl-actions"
import { loadHarriPositionRows, actualSecondsByStoreDay } from "@/lib/harri-position-rows"
import { loadLaborCost } from "@/lib/counter/labor-cost"
import {
  buildSplhSeries,
  buildSplhSeriesRolling,
  rollToWeeks,
  blendedHourlyRate,
  type SplhInput,
  type SplhPoint,
} from "@/lib/splh"

/** Days shown as bars in the day view. */
const DAY_WINDOW = 14
/** Weeks shown as bars in the week view. */
const WEEK_WINDOW = 12
/**
 * Trailing history used to derive weekday targets. Long enough that one odd
 * week can't move the median, short enough to track a real trend.
 */
const TARGET_HISTORY_DAYS = 56
/** Trailing weeks a week bar is scored against. */
const ROLLING_WEEKS = 8

/**
 * An explicit window to report on, instead of the trailing one this action
 * derives for itself.
 *
 * Deliberately `{ startDate, endDate }`, treating `endDate` as an INCLUSIVE
 * bound — the same convention pre-Counter actions in this layer use
 * elsewhere (see `store/pnl-actions.ts`'s `buildPeriods`, which documents
 * `endDate` as inclusive for the same reason). It is NOT Counter's
 * `{ start, end }` (`src/lib/counter/date-range.ts`), whose
 * `end` is a local midnight. A Counter caller converts with `toQueryBounds`
 * before calling; handing the raw `end` in would silently drop the last day
 * of every range, which is the whole reason that helper exists.
 */
interface SplhRange {
  startDate: Date
  endDate: Date
}

interface SplhSeries {
  storeId: string
  storeName: string
  points: SplhPoint[]
  /** Blended $/hr across the history window — the units for variance dollars. */
  blendedRate: number | null
  /** Days in the window that have BOTH sales and labor hours. */
  daysCovered: number
  /** Days in the window with sales but no labor hours. */
  daysMissingHours: number
  /**
   * Days in the window with labor hours but no sales reading at all — the
   * sales side of the join missed. These are dropped from `points` rather
   * than scored, so this is the only place they are visible.
   */
  daysMissingSales: number
}

type JoinedRow = { date: Date; net: number | null; hours: number | null; cost: number | null }

/**
 * The calendar day a `Date` names, read off its UTC fields.
 *
 * The rows come back from a `@db.Date` column as UTC midnights, so their own
 * day string is `toISOString().slice(0, 10)`. A `range` bound is the only
 * caller of this function's other argument, and its only source is Counter's
 * `toQueryBounds` (task 3c, A-R19) — which rebuilds the local calendar day it
 * receives as a UTC instant precisely so it lands on the same frame `@db.Date`
 * does. Reading it with LOCAL getters, as this used to, would read the WRONG
 * calendar day off that UTC instant in any zone west of UTC (and a day-early
 * one east of it) — the exact defect class `toQueryBounds` was fixed to stop
 * producing, reintroduced one function downstream. Both sides of the
 * comparison have to name the same calendar day, so both are read in UTC.
 */
function calendarDay(d: Date): string {
  const m = String(d.getUTCMonth() + 1).padStart(2, "0")
  const day = String(d.getUTCDate()).padStart(2, "0")
  return `${d.getUTCFullYear()}-${m}-${day}`
}

/**
 * SPLH for the owner's stores. Labor hours come from HarriPositionDaily
 * (`actualSeconds`), labor dollars from `loadLaborCost`, and sales from the
 * statement's Net Sales (the P&L's figure) — all LA-calendar daily grain, so
 * they join on (storeId, date) directly.
 *
 * Returns one series per store that has any labor hours at all; stores still
 * in construction have no Harri rows and are omitted rather than rendered as
 * an empty axis.
 *
 * `range` is OPTIONAL and additive. Omit it and the action behaves exactly as
 * it always has: a trailing 14-day (or 12-week) window ending today. Pass one
 * and the bars are the days of THAT window — which is what Counter needs,
 * because a trailing SPLH printed beside a range-scoped net sales figure
 * answers a different question under the same label (note 60's defect class,
 * and the reason Plan 7 ruled Overview's SPLH `not_computed` rather than
 * showing the trailing number).
 *
 * The scored window and the QUERIED window are not the same thing either way.
 * A day is scored against the median of the same weekday before it, so the
 * query always reaches TARGET_HISTORY_DAYS further back than the first bar
 * shown; those extra rows are history, never bars. `endDate` is used verbatim
 * as the upper bound so the last day of the range is included.
 */
export async function getSplhSeries(
  granularity: "day" | "week" = "day",
  range?: SplhRange,
): Promise<SplhSeries[]> {
  const session = await getSession()
  if (!session || !hasOwnerAccess(session.user.role)) return []

  const windowDays =
    granularity === "week" ? WEEK_WINDOW * 7 : DAY_WINDOW
  const lookbackDays = windowDays + TARGET_HISTORY_DAYS

  const since = new Date(range ? range.startDate : Date.now())
  if (!range) since.setUTCHours(0, 0, 0, 0)
  since.setUTCDate(since.getUTCDate() - (range ? TARGET_HISTORY_DAYS : lookbackDays))
  // No upper bound without a range: the trailing window ends at "the newest
  // row there is", which is what every existing caller already gets.
  const until = range?.endDate ?? null

  const rangeStartDay = range ? calendarDay(range.startDate) : null
  const rangeEndDay = range ? calendarDay(range.endDate) : null
  const accountId = session.user.accountId

  return cached(
    // Without a range the window is "trailing, ending now", so the key must
    // carry the day — or this morning's reader would be served last night's
    // window until the TTL ran out. With a range the bounds ARE the key.
    `splh3:account:${accountId}:${stableKey({
      g: granularity,
      s: range?.startDate ?? null,
      e: range?.endDate ?? null,
      d: range ? null : todayInLA(),
    })}`,
    rangeTtl(until ?? new Date()),
    // Both sides of the join have a writer. `/api/cron/harri` busts `harri`
    // and `/api/cron/otter/hourly` busts `otter`; each also busts `dash` and
    // the month tags of the days it wrote. The month tags here span the
    // QUERIED window (`since`, not the range's start), because a backfill into
    // the 56-day history moves the weekday medians every bar is scored
    // against, and a key tagged only with the displayed months would survive
    // it.
    ["harri", ...otterRangeTags(since, until ?? new Date())],
    () => loadSplhSeries({ accountId, granularity, range, since, until, rangeStartDay, rangeEndDay }),
  )
}

async function loadSplhSeries(input: {
  accountId: string
  granularity: "day" | "week"
  range: SplhRange | undefined
  since: Date
  until: Date | null
  rangeStartDay: string | null
  rangeEndDay: string | null
}): Promise<SplhSeries[]> {
  const { accountId, granularity, range, since, until, rangeStartDay, rangeEndDay } = input

  // The one store query a request makes — `@/lib/account-stores` — with this
  // caller's own `isActive` filter applied over it.
  const stores = (await getAccountStoreRows(accountId)).filter(
    (s) => s.isActive,
  )
  if (stores.length === 0) return []

  const storeIds = stores.map((s) => s.id)

  // Per (store, day): hours from HarriPositionDaily (the base table — a day
  // with no position row is not a day worked), labor DOLLARS from
  // `loadLaborCost`, and net sales from the statement's Net Sales — the same
  // figure the P&L and the Labor page print. This used to read
  // `OtterHourlySummary.netSales`, a different "net sales" (~6% higher at
  // Hollywood), so the Overview's SPLH and the Labor page's disagreed.
  const endDate = until ?? new Date(`${todayInLA()}T00:00:00.000Z`)
  const [hourRows, laborCost, pnl] = await Promise.all([
    loadHarriPositionRows({ accountId, storeIds, startDate: since, endDate }).then(actualSecondsByStoreDay),
    loadLaborCost({ accountId, storeIds, startDate: since, endDate }),
    // Net Sales only: the whole statement (fees, food cost, fixed costs,
    // labor) was built for one row of it.
    getNetSalesByPeriod({ startDate: since, endDate, granularity: "daily" }),
  ])

  // Net Sales per store and day. A day the statement does not price (no sales
  // row, or $0) is UNKNOWN here, not a day of $0: with staff on the clock a $0
  // would score as the chart's worst day. It is counted in `daysMissingSales`.
  const netBy = new Map<string, number>()
  if (!("error" in pnl)) {
    for (const st of pnl.perStore) {
      const net = st.net
      pnl.periods.forEach((p, i) => {
        const v = net[i]
        if (typeof v === "number" && Number.isFinite(v) && v > 0) {
          netBy.set(`${st.storeId}|${calendarDay(p.startDate)}`, v)
        }
      })
    }
  }

  const rows: Array<JoinedRow & { storeId: string }> = hourRows
    .map((r) => {
      const day = calendarDay(r.date)
      return {
        storeId: r.storeId,
        date: r.date,
        hours: (r._sum.actualSeconds ?? 0) / 3600,
        cost: laborCost.stores[r.storeId]?.byDay[day]?.amount ?? 0,
        net: netBy.get(`${r.storeId}|${day}`) ?? null,
      }
    })
    .sort((x, y) => x.date.getTime() - y.date.getTime())

  // A day whose sales side of the LEFT JOIN missed has `net` NULL, and NULL is
  // not zero here. Reading it as $0 of sales on a full roster gives that day
  // an SPLH of 0, earned hours of 0 and a variance of every hour worked — the
  // chart's worst possible day, invented out of a sync gap. Worse, the 0 goes
  // into that weekday's median, so it drags the TARGET every other Tuesday is
  // scored against down with it.
  //
  // So an unknown day is not a day we can score. It is dropped from the
  // series and counted in `daysMissingSales` instead, which also means a week
  // containing one falls short of seven days and `dropPartial` withholds that
  // bar rather than drawing a week short of a day's sales.
  const byStore = new Map<string, SplhInput[]>()
  const missingSalesByStore = new Map<string, string[]>()
  for (const r of rows) {
    const day = r.date.toISOString().slice(0, 10)
    if (r.net === null) {
      missingSalesByStore.set(r.storeId, [...(missingSalesByStore.get(r.storeId) ?? []), day])
      continue
    }
    const list = byStore.get(r.storeId) ?? []
    list.push({
      date: day,
      netSales: Number(r.net),
      laborHours: Number(r.hours ?? 0),
      laborCost: Number(r.cost ?? 0),
    })
    byStore.set(r.storeId, list)
  }

  const out: SplhSeries[] = []
  for (const store of stores) {
    const all = byStore.get(store.id) ?? []
    const missingSales = missingSalesByStore.get(store.id) ?? []
    // A store with NO priced days but days of labour whose sales reading
    // missed still gets a series, with no points and `daysMissingSales` set.
    // `daysMissingSales` exists to make exactly that outage visible, and
    // dropping the store here made the total outage — every day of the window
    // unpriced, the worst case the field was added for — the one case it
    // could never report. Only a store the query returned nothing at all for
    // is skipped.
    if (all.length === 0 && missingSales.length === 0) continue

    const daily = all

    // Which rows are BARS. Without a range it is the trailing window, exactly
    // as before. With one it is the days of that range — and only those; the
    // rest of what was queried is history for the medians.
    const inRange = (date: string): boolean =>
      rangeStartDay === null || rangeEndDay === null
        ? true
        : date >= rangeStartDay && date <= rangeEndDay

    let points: SplhPoint[]
    if (granularity === "week") {
      // Weeks roll against the 8 weeks before each one, so the line tracks a
      // store that improves instead of pinning it to a stale block.
      const weeks = rollToWeeks(daily, { dropPartial: true })
      // `buildSplhSeriesRolling` shows the LAST `showCount` entries, and the
      // query already ends at the range's last day — so counting the weeks
      // that start inside the range is enough to select them. A range with no
      // whole week in it (dropPartial) shows nothing rather than borrowing the
      // week before it.
      const showCount = range
        ? weeks.filter((w) => inRange(w.date)).length
        : WEEK_WINDOW
      points = buildSplhSeriesRolling(weeks, showCount, ROLLING_WEEKS, {
        weekly: true,
      })
    } else {
      // Days compare against the median for the SAME weekday — a flat target
      // would just redraw the volume curve and condemn every Tuesday.
      const shown = range ? daily.filter((r) => inRange(r.date)) : daily.slice(-DAY_WINDOW)
      const firstShown = shown[0]?.date ?? ""
      const history = daily.filter((r) => r.date < firstShown)
      points = buildSplhSeries(shown, history.length > 0 ? history : daily)
    }

    // Coverage counts the days the caller ASKED about. Without a range that is
    // the whole lookback, unchanged. With one it is the range's own days —
    // reporting "56 days covered" under a label that says "Aug 18–24" is the
    // same defect as showing a trailing SPLH beside a range-scoped total.
    const counted = range ? daily.filter((r) => inRange(r.date)) : daily

    out.push({
      storeId: store.id,
      storeName: store.name,
      points,
      blendedRate: blendedHourlyRate(daily),
      daysCovered: counted.filter((r) => r.laborHours > 0 && r.netSales > 0).length,
      daysMissingHours: counted.filter((r) => r.laborHours <= 0 && r.netSales > 0).length,
      daysMissingSales: missingSales.filter((d) => inRange(d)).length,
    })
  }

  return out
}
