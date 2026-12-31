// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import { readClosedAhead, withoutClosedDays } from "@/lib/counter/adapters/closed-ahead"
import "server-only"
import { cache } from "react"
import { logger } from "@/lib/logger"
import { shortStoreName } from "@/lib/checks/names"
import { answeredBy } from "@/lib/decisions/decided"
import { getSession } from "@/lib/auth-scope"
import { ymdUTC as ymd } from "@/lib/date-utils"
import { businessQueryDate } from "@/lib/counter/business-date"
import { prisma } from "@/lib/prisma"
import { batchedStoreRows, sumByDate } from "@/lib/counter/store-batch"
import { daysFromThrough, readWeatherDays } from "@/lib/counter/adapters/decisions-forecast-reads"
import { getAccountStoreRows } from "@/lib/account-stores"
import { Prisma } from "@/generated/prisma/client"
import { weekdayTargets, type SplhInput } from "@/lib/splh"
import { foldSplhHistory, type SplhHistoryRow } from "@/lib/decisions/splh-history"
import { loadHarriPositionRows, actualSecondsByStoreDay } from "@/lib/harri-position-rows"
import { getNetSalesByPeriod } from "@/app/actions/store/pnl-actions"
import { getCachedSession, resolveStoreContext } from "@/app/actions/forecasts/_shared"
import { getRevenueForecast } from "@/app/actions/forecasts/revenue-forecast-actions"
import { getOpenAnomalies } from "@/app/actions/forecasts/anomaly-actions"
import { getLaborStaffingForecast } from "@/app/actions/forecasts/labor-staffing-actions"
import { getFoodCostForecast } from "@/app/actions/forecasts/food-cost-forecast-actions"
import { getCashPositionForecast } from "@/app/actions/forecasts/cash-position-actions"
import { getLostSales } from "@/app/actions/forecasts/lost-sales-actions"
import { getMenuEngineering } from "@/app/actions/forecasts/menu-engineering-actions"
import { getOpportunities } from "@/app/actions/growth/opportunities-actions"
import { buildBriefing, type BriefingLine } from "@/app/actions/decisions/build-briefing"
import { bucketByMean, lastSevenSold, pctVsLastWeek, type VolumeBucket } from "@/lib/decisions/bucket-volume"
import {
  confidenceFromForecast,
  type DotCount,
} from "@/lib/decisions/confidence"
import {
  deadlineFor,
  type DecisionDeadline,
} from "@/lib/decisions/deadline"
import {
  combineEvaluations,
  latestPerStore,
  type Scorecard,
} from "@/lib/decisions/scorecard"
import { computeVitals, type Vitals } from "@/lib/decisions/vitals"
import { buildVerdictFacts, verdictSources } from "@/lib/decisions/verdict-copy"
import { getVerdictLine } from "@/app/actions/decisions/get-verdict"
import { weekDayKeys } from "@/lib/counter/week-window"
import {
  combineLanes,
  computeLaborLane,
  type LaborLane,
} from "@/lib/decisions/labor-lane"
import {
  OPERATING_HOURS,
  buildHourlyCoverage,
  combineHourlyCoverage,
  type HourlyCoverage,
} from "@/lib/decisions/hourly-coverage"
import {
  mergeAttributions,
  parseAttribution,
  type Attribution,
} from "@/lib/decisions/attribution"
import {
  computeDecisionOutcome,
  type DecisionOutcome,
  type FrozenDay,
} from "@/lib/decisions/decision-outcome"
import { updateHourRows, withOrdersSoFar, type MorningFigure } from "@/lib/counter/today-forecast"
import { readTodaySoFar } from "@/lib/counter/adapters/today-forecast-read"
import { bucketShiftHours } from "@/lib/harri-schedule"
import {
  stripJargon,
  translateConfidence,
  translateOpportunityType,
  weatherPhrase,
  eventPhrase,
} from "@/lib/decisions/translate"
import type { GrowthOpportunity, OpportunityType, OpportunityConfidence } from "@/types/growth"

export interface DecisionDay {
  date: string // YYYY-MM-DD
  weekdayShort: string // MON, TUE
  monthDayShort: string // MAY 18
  bucket: VolumeBucket
  /**
   * The forecast in dollars, plus its 80% band. All three were already loaded
   * by `getRevenueForecast` and thrown away — the cell rendered the adjective
   * ("busy") and nothing an owner could order stock against.
   */
  predictedRevenue: number
  p10: number | null
  p90: number | null
  pctVsTrailing: number | null
  staffDelta: number | null
  /**
   * Why `staffDelta` is null, when there's a reason worth showing. The staffing
   * cell rendered a bare em-dash on all seven days, which reads as a broken
   * feature; the classifier actually knew the answer ("missing_schedule" —
   * Harri has published no schedule for that day).
   */
  staffNote: string | null
  /**
   * Scheduled hours from HarriShift against the hours this day's forecast
   * earns at typical weekday productivity. Replaces the +1/-1 staff arrow,
   * which read "no schedule" six days out of seven because its source table
   * has no forward rows.
   */
  labor: LaborLane
  /**
   * Demand per hour against the shifts posted for it. The lane says a day is
   * short; this says which stretch, which is what a manager actually posts.
   */
  hourly: HourlyCoverage
  /**
   * Why the model landed on this number — TreeSHAP, grouped for an operator.
   * Null until the nightly has written a waterfall for the day.
   */
  attribution: Attribution | null
  /** Today only, once the orders so far have moved the forecast. */
  updated?: MorningFigure
  hasAnomaly: boolean
  anomalyHint: string | null
  weatherTone: "clear" | "rain" | "heat" | "cold" | "heavy_rain" | null
  weatherPhrase: string | null
  /** Day high/low in Celsius, for judging a hot day against its own week. */
  weatherHighC: number | null
  weatherLowC: number | null
  eventPhrase: string | null
  topEventTitle: string | null
  /** Events the signal provider ranked major. Zero on an ordinary day. */
  majorEventCount: number
  foodCostNote: string | null
}

/** A decision the owner already made, and what has happened since. */
export interface DecisionRecord {
  storeId: string
  storeName: string | null
  opportunityType: OpportunityType
  title: string
  rawTitle: string
  state: "COMMITTED" | "DISMISSED"
  decidedAt: Date
  dismissReason: string | null
  predictedImpactUsdPerWeek: number
  /** Null for dismissals — nothing was done, so there is nothing to measure. */
  outcome: DecisionOutcome | null
}

export interface DecisionAction {
  id: string
  /** Needed to record a decision; opportunities can span stores on the
   *  portfolio view. */
  storeId: string
  /** Which store it is for, on the all-stores view only. */
  storeName: string | null
  category: string // "Pricing", "Menu mix", ...
  type: OpportunityType
  title: string
  /**
   * The generator's untouched title. `title` above is jargon-stripped for
   * display, and DecisionLog keys on (store, type, title) — sending the
   * stripped one would write a key that never matches on the way back.
   */
  rawTitle: string
  /** Impact normalised to one week, whatever horizon the generator used. */
  impactUsdPerWeek: number
  /**
   * The same figure's 10th-90th percentile range, normalised the same way.
   * Null when the underlying fit reported no standard error — showing a range
   * there would be precision the estimate does not have. Note the range covers
   * only the elasticity's uncertainty, so it is a floor on the true one.
   */
  impactRangeUsdPerWeek: { low: number; high: number } | null
  why: string
  /**
   * What the $/wk figure IS, and the assumption under it, in plain words —
   * "an estimate, if …" or "a forecast, …". A bare "+$541/wk" read as money
   * the owner would book; it is a modelled figure and the card has to say so.
   */
  basis: string
  /** Derived from the generator's own horizon, not a flat today+7. */
  deadline: DecisionDeadline
  dots: DotCount
  confidence: OpportunityConfidence
  evidence: { kind: string; ref: string; value: string }[]
}

export interface DecisionsView {
  asOf: string // ISO date
  storeName: string
  storeId: string | null
  isAggregate: boolean
  confidence: DotCount
  days: DecisionDay[]
  /**
   * Today and the thirteen days after it: `days` plus the whole of next
   * week, for the Week ahead plan's "Next week". Same mapping, same sources,
   * so a day reads the same in either list.
   */
  ahead: DecisionDay[]
  actions: DecisionAction[]
  /** Sum of the shown actions' weekly impact — the week's pot. */
  potUsdPerWeek: number
  /** Decisions already taken, newest first. The page's memory. */
  decisions: DecisionRecord[]
  /** The forecast's own track record. Null until the evaluator has run. */
  scorecard: Scorecard | null
  /** Briefing lines the verdict did NOT absorb — [0] is in the verdict. */
  briefing: BriefingLine[]
  /** The week read as four numbers — the strip under the verdict. */
  vitals: Vitals
  /**
   * Sales per labor hour, day by day, oldest first — the trajectory behind
   * `vitals.splh`.
   *
   * Already computed here: `splhHistory` is built to derive the per-weekday
   * medians `weekdayTargets` returns, and was then thrown away. `vitals.splh`
   * publishes only the week's own rate against that median, which is a point
   * with no shape — the strip cell it feeds has had a sparkline slot
   * (`.strip .sp`) declared in the stylesheet the whole time and nothing to
   * draw into it. Returned rather than recomputed, so the line under the
   * figure and the median beside it come from one series.
   */
  splhSeries: number[]
  /**
   * The one sentence the page leads with. `model` is null when the
   * deterministic composer wrote it, which is a normal state, not an error.
   */
  verdict: {
    line: string
    sources: string[]
    model: string | null
    /**
     * Whether that sentence is the briefing's most urgent line, absorbed.
     *
     * `briefing` above is `slice(1)`, so when the briefing held exactly one
     * line the remainder is empty and nothing downstream could tell "there was
     * one thing and the verdict said it" from "there was nothing". The
     * headline above the verdict read `actions` alone and, on 2026-09-04,
     * printed "Nothing needs you this week" directly above a sentence about
     * what needed the reader this week.
     */
    fromBriefing: boolean
  }
}

type GetDecisionsViewResult =
  | { ok: true; data: DecisionsView }
  | { ok: false; error: "no_session" | "store_not_in_account" | "no_stores" }

const WEEKDAY = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]
const MONTH = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]

function weekdayShort(d: Date): string {
  return WEEKDAY[d.getUTCDay()]!
}
function monthDayShort(d: Date): string {
  return `${MONTH[d.getUTCMonth()]} ${d.getUTCDate().toString().padStart(2, "0")}`
}

/**
 * Generators emit over different horizons — 1 day for reprice, 7 for the risk
 * types, 30 for menu engineering — and the card has always said "/wk". Normalise
 * rather than relabel; showing a 30-day figure as weekly is what produced
 * "+$10,839/wk" for a single slow-moving combo.
 */
function weeklyFactor(horizonDays: number | null | undefined): number {
  return 7 / Math.max(1, horizonDays ?? 7)
}

const CONFIDENCE_WEIGHT: Record<OpportunityConfidence, number> = {
  high: 1,
  medium: 0.7,
  low: 0.4,
}

export async function getDecisionsView(input: {
  storeId?: string
  /**
   * Days only: the forecast, weather, events, shifts and hourly cover for the
   * fortnight, without the briefing's generators (opportunities, cash, lost
   * sales, menu engineering, food cost, the ledger, the scorecard). The
   * Week ahead plan reads one of these per store for its store cards, and
   * each of those generators already fails closed to null or [] here.
   */
  lite?: boolean
  /**
   * The business day to read from (YYYY-MM-DD). A caller that already
   * fixed "today" passes it so its reads and this one agree across midnight.
   */
  asOf?: string
} = {}): Promise<GetDecisionsViewResult> {
  const session = await getSession()
  if (!session?.user) return { ok: false, error: "no_session" }

  const cachedSession = await getCachedSession()
  const accountId = cachedSession?.user?.accountId
  if (!accountId) return { ok: false, error: "no_session" }

  const resolved = await resolveStoreContext(input.storeId, accountId)
  if (!resolved.ok) return { ok: false, error: "store_not_in_account" }
  const { storeIds, storeName, storeIdOut } = resolved.ctx
  if (storeIds.length === 0) return { ok: false, error: "no_stores" }

  const isAggregate = storeIdOut == null
  const lite = input.lite === true
  const given = input.asOf !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(input.asOf)
    ? new Date(`${input.asOf}T00:00:00.000Z`)
    : null
  const today = given !== null && !Number.isNaN(given.getTime()) ? given : businessQueryDate(new Date())
  const todayKey = ymd(today)

  // Every store's own days, for the hours: a store with no schedule posted
  // can only be told apart store by store. Started now, so its reads join this
  // view's (`batchedStoreRows`).
  const perStoreP = isAggregate && !lite ? loadStoresDays(storeIds, resolved.ctx.storeNameById, todayKey) : Promise.resolve(null)

  const [
    revenueResult,
    anomaliesResult,
    laborResultRaw,
    foodCostResultRaw,
    opportunitiesResult,
    cashResultRaw,
    lostSalesResultRaw,
    menuEngResultRaw,
    storeTargets,
    weatherRows,
    eventRows,
    shiftRows,
    storedHourlyRows,
    ordersHistoryRows,
    splhHistoryRows,
    attributionRows,
    decisionRows,
    actualsRows,
    evaluationRows,
    soFar,
    closed,
  ] = await Promise.all([
    // The business day, not the server clock's: on a UTC server the evening
    // in Los Angeles is already tomorrow, and today's forecast fell out of
    // the window between 4pm and midnight.
    getRevenueForecast({ storeId: input.storeId, horizonDays: 14, asOf: today }),
    lite ? null : getOpenAnomalies({ storeId: input.storeId, limit: 50 }),
    lite ? null : getLaborStaffingForecast({ storeId: input.storeId, horizonDays: 7 }).catch(
      () => null,
    ),
    lite ? null : getFoodCostForecast({ storeId: input.storeId }).catch(() => null),
    lite ? null : getOpportunities({ storeId: input.storeId }).catch(() => null),
    // These three were passed to buildBriefing as `null`, which made the cash,
    // stockout and menu generators unreachable. They are independent of each
    // other and of the forecasts above, so they join the same fan-out rather
    // than adding a serial hop.
    lite ? null : getCashPositionForecast({ storeId: input.storeId, horizonDays: 14 }).catch(
      () => null,
    ),
    lite ? null : getLostSales({ storeId: input.storeId }).catch(() => null),
    lite ? null : getMenuEngineering({ storeId: input.storeId }).catch(() => null),
    // `cogsLine` has two branches and production could only ever reach the
    // target-less one, which reports a percentage and passes no judgment.
    // The target is per-store, so the portfolio view keeps the neutral branch.
    // From the account's store rows `resolveStoreContext` already read (one
    // read per render, whole rows), not a lookup of its own: Week ahead builds
    // a view per store, and each looked this one column up again.
    isAggregate
      ? Promise.resolve(null)
      : getAccountStoreRows(accountId)
          .then((rows) => {
            const store = rows.find((r) => r.id === storeIds[0])
            return store ? { targetCogsPct: store.targetCogsPct } : null
          })
          .catch(() => null),
    // The reads marked "shared" go through `batchedStoreRows`: Week ahead
    // builds the all-stores view and one view per store in the same render,
    // and those share one read of every store, cut back to each view's
    // stores. See @/lib/counter/store-batch.
    // Shared, as above, and with the labor forecast's weather read of the
    // same stores (its week sits inside this fortnight): one read of the
    // union, cut back to these stores and days. See
    // @/lib/counter/adapters/decisions-forecast-reads.
    readWeatherDays({
      accountId,
      storeIds,
      range: daysFromThrough(today, addDays(today, AHEAD_DAYS)),
    }),
    // Shared, as above.
    batchedStoreRows({ group: `decisions-events|${todayKey}`, storeIds, storeOf: (r) => r.storeId, load: (ids: string[]) => prisma.storeEventSignal.findMany({
      where: {
        storeId: { in: ids },
        date: { gte: today, lte: addDays(today, AHEAD_DAYS) },
      },
      select: {
        storeId: true,
        date: true,
        topEventTitle: true,
        majorEventCount: true,
      },
    }) }),
    // Published shifts covering the forecast week. HarriShift runs ~2 weeks
    // ahead of today once the manager publishes; nothing else in the fan-out
    // reaches forward.
    // Shared, as above.
    batchedStoreRows({ group: `decisions-shifts|${todayKey}`, storeIds, storeOf: (r) => r.storeId, load: (ids: string[]) => prisma.harriShift.findMany({
      where: {
        storeId: { in: ids },
        // Back 60 days as well: the throughput rate behind "needed hours" is
        // the store's own orders per labor hour, and that needs history.
        date: { gte: addDays(today, -60), lte: addDays(today, AHEAD_DAYS) },
        status: { not: "DELETED" },
      },
      select: {
        storeId: true,
        date: true,
        minutes: true,
        isVirtual: true,
        startTime: true,
        endTime: true,
      },
    }) }).catch(() => []),
    // Hourly demand forecast for the week, newest generation only.
    // One store: shared with every other one-store view in the render (see
    // `newestOfOneStore`). Several: the union's newest, as it always was.
    (storeIds.length === 1
      ? newestOfOneStore({
          group: `decisions-hourly-newest|${todayKey}`,
          storeId: storeIds[0]!,
          one: (id) => readHourlyNewest([id], today, HOURLY_TAKE_PER_STORE),
          many: (ids) => readHourlyNewestPerStore(accountId, ids, todayKey, HOURLY_TAKE_PER_STORE),
        })
      : readHourlyNewest(storeIds, today, HOURLY_TAKE_PER_STORE * storeIds.length)
    ).catch(() => []),
    // Orders actually taken, for the throughput denominator's other half.
    // Shared, as above: read per (store, date), summed back to per date.
    batchedStoreRows({ group: `decisions-hourly-history|${todayKey}`, storeIds, storeOf: (r) => r.storeId, load: (ids: string[]) => prisma.otterHourlySummary.groupBy({
      by: ["storeId", "date"],
      where: {
        storeId: { in: ids },
        date: { gte: addDays(today, -60), lt: today },
      },
      _sum: { orderCount: true },
    }) }).then((rows) => sumByDate(rows, ["orderCount"] as const)).catch(() => []),
    // Labor hours against net sales, for the per-weekday productivity median.
    // Hours: HarriPositionDaily.actualSeconds per store-day. Sales: the
    // statement's Net Sales — the same figure `getSplhSeries`, the P&L and the
    // Labor page use (it was OtterHourlySummary.netSales).
    loadSplhHistoryRows(accountId, storeIds, addDays(today, -120), addDays(today, -1)).catch(
      () => [] as SplhHistoryRow[],
    ),
    // The forecast's own explanation. Read here rather than through
    // getRevenueForecast so that shared action keeps its shape; merging across
    // stores is sound because SHAP contributions are additive.
    // One store: shared, as the hourly forecast above.
    (storeIds.length === 1
      ? newestOfOneStore({
          group: `decisions-attribution-newest|${todayKey}`,
          storeId: storeIds[0]!,
          one: (id) => readAttributionNewest([id], today, ATTRIBUTION_TAKE_PER_STORE),
          many: (ids) => readAttributionNewestPerStore(accountId, ids, todayKey, ATTRIBUTION_TAKE_PER_STORE),
        })
      : readAttributionNewest(storeIds, today, ATTRIBUTION_TAKE_PER_STORE * storeIds.length)
    ).catch(() => []),
    // What the owner already decided. The page's memory.
    lite ? [] : prisma.decisionLog.findMany({
      where: { storeId: { in: storeIds } },
      orderBy: { decidedAt: "desc" },
      take: 50,
      select: {
        storeId: true,
        opportunityType: true,
        opportunityTitle: true,
        state: true,
        decidedAt: true,
        dismissReason: true,
        predictedImpactUsdPerWeek: true,
        frozenForecast: true,
        store: { select: { name: true } },
      },
    }).catch(() => []),
    // Actuals to judge those decisions against. A frozen forecast reaches at
    // most 14 days past the decision, so 60 days back covers every open one.
    // Shared, as above: read per (store, date), summed back to per date.
    batchedStoreRows({ group: `decisions-daily-actuals|${todayKey}`, storeIds, storeOf: (r) => r.storeId, load: (ids: string[]) => prisma.otterDailySummary.groupBy({
      by: ["storeId", "date"],
      where: {
        storeId: { in: ids },
        date: { gte: addDays(today, -60), lt: today },
      },
      _sum: { fpNetSales: true, tpNetSales: true },
    }) }).catch(() => []),
    // First reader of MlForecastEvaluation anywhere in src/. Ordered newest
    // first and deduped per store below — Prisma has no latest-per-group, and
    // the row count here is stores x model versions, not unbounded.
    lite ? [] : prisma.mlForecastEvaluation.findMany({
      where: {
        storeId: { in: storeIds },
        target: "REVENUE",
        horizonDay: 0,
        sampleSize: { gt: 0 },
      },
      orderBy: { computedAt: "desc" },
      take: 50,
      select: {
        storeId: true,
        wape: true,
        baselineWape: true,
        intervalCoverage80: true,
        sampleSize: true,
      },
    }).catch(() => []),
    readTodaySoFar(accountId),
    readClosedAhead(accountId),
  ])
  // Today as it is going, not as it looked at 3 AM.
  const hourlyForecastRows = withoutClosedDays(updateHourRows(storedHourlyRows, soFar), closed)

  const revenueData = revenueResult && revenueResult.ok ? revenueResult.data : null
  const laborData =
    laborResultRaw && laborResultRaw.ok ? laborResultRaw.data : null
  const foodCostData =
    foodCostResultRaw && foodCostResultRaw.ok ? foodCostResultRaw.data : null
  const cashData = cashResultRaw && cashResultRaw.ok ? cashResultRaw.data : null
  const lostSalesData =
    lostSalesResultRaw && lostSalesResultRaw.ok ? lostSalesResultRaw.data : null
  const menuEngData =
    menuEngResultRaw && menuEngResultRaw.ok ? menuEngResultRaw.data : null
  const targetCogsPct = storeTargets?.targetCogsPct ?? null

  const scorecard = combineEvaluations(latestPerStore(evaluationRows))
  // What the seven days before today sold, at the stores the forecast covers:
  // the "last week" every comparison below means. Same basis as the forecast
  // (daily net sales), from the actuals already loaded above.
  const lastWeek = lastSevenSold({
    rows: actualsRows.map((r) => ({
      storeId: r.storeId,
      date: ymd(r.date),
      net: (r._sum.fpNetSales ?? 0) + (r._sum.tpNetSales ?? 0),
    })),
    forecastStoreIds: revenueData?.forecastStoreIds ?? [],
    dayKeys: Array.from({ length: 7 }, (_, i) => ymd(addDays(today, i - 7))),
  })
  const lastWeekTotal = lastWeek ? lastWeek.reduce((s, v) => s + v, 0) : null
  const lastWeekMean = lastWeekTotal === null ? 0 : lastWeekTotal / 7
  /** The same weekday in those seven days, for a forward day. */
  const soldSameWeekday = (day: Date): number | null => {
    const ahead = Math.round((day.getTime() - today.getTime()) / 86_400_000)
    return lastWeek && ahead >= 0 ? lastWeek[ahead % 7] : null
  }

  // Published hours and unfilled slots per day.
  const shiftsByDate = new Map<string, { hours: number; unfilled: number }>()
  for (const row of shiftRows) {
    const key = ymd(row.date)
    const cur = shiftsByDate.get(key) ?? { hours: 0, unfilled: 0 }
    cur.hours += row.minutes / 60
    if (row.isVirtual) cur.unfilled += 1
    shiftsByDate.set(key, cur)
  }

  // Median $/labor-hour per weekday. A flat target would just redraw the volume
  // curve and condemn every Tuesday, so the comparison is like-for-like.
  const splhHistory: SplhInput[] = splhHistoryRows
    // `unsynced` counts stores that worked that day with no sales row behind
    // them. Their hours are in the denominator and their sales are not in the
    // numerator, so such a day reads as a productivity collapse that never
    // happened. A day we only half know is not a day we can score.
    .filter(
      (r) => Number(r.hours ?? 0) > 0 && Number(r.net ?? 0) > 0 && Number(r.unsynced) === 0,
    )
    .map((r) => ({
      date: r.day,
      netSales: Number(r.net ?? 0),
      laborHours: Number(r.hours ?? 0),
      laborCost: 0,
    }))
  const splhByWeekday = weekdayTargets(splhHistory)

  // Orders per labor hour, the store's own throughput. Numerator from orders
  // actually taken, denominator from shifts posted for those same completed
  // days — the same "typical, not optimal" benchmark the daily lane uses.
  const shiftHoursByDate = new Map<string, number>()
  for (const row of shiftRows) {
    const key = ymd(row.date)
    shiftHoursByDate.set(key, (shiftHoursByDate.get(key) ?? 0) + row.minutes / 60)
  }
  let histOrders = 0
  let histHours = 0
  for (const row of ordersHistoryRows) {
    const hours = shiftHoursByDate.get(ymd(row.date)) ?? 0
    const orders = row._sum.orderCount ?? 0
    if (hours <= 0 || orders <= 0) continue
    histOrders += orders
    histHours += hours
  }
  const ordersPerLaborHour = histHours > 0 ? histOrders / histHours : null

  // Newest generation only — the query is ordered desc, so first wins.
  const hourlyByDate = new Map<string, Map<number, number>>()
  const seenGeneration = new Map<string, number>()
  for (const row of hourlyForecastRows) {
    const key = ymd(row.forecastDate)
    const stamp = row.generatedAt.getTime()
    const kept = seenGeneration.get(key)
    if (kept == null) seenGeneration.set(key, stamp)
    else if (stamp !== kept) continue
    const byHour = hourlyByDate.get(key) ?? new Map<number, number>()
    byHour.set(row.hourBucket, row.predictedOrders)
    hourlyByDate.set(key, byHour)
  }

  // Shift minutes spread across the clock hours they actually cover. Overnight
  // shifts land on the next date key, which is why hours 0-1 of the following
  // morning are read back for the trading day that opened before midnight.
  const staffedByDate = bucketShiftHours(shiftRows)

  // Newest generation per (store, date); rows arrive newest-first.
  const attributionByDate = new Map<string, Attribution[]>()
  const seenStoreDate = new Set<string>()
  for (const row of withoutClosedDays(attributionRows, closed)) {
    const key = ymd(row.forecastDate)
    const dedupe = `${row.storeId}|${key}`
    if (seenStoreDate.has(dedupe)) continue
    seenStoreDate.add(dedupe)
    const parsed = parseAttribution(row.attribution)
    if (!parsed) continue
    attributionByDate.set(key, [...(attributionByDate.get(key) ?? []), parsed])
  }

  const fortnight = revenueData?.days.slice(0, AHEAD_DAYS) ?? []
  const ahead: DecisionDay[] = fortnight.map((d) => {
    const key = ymd(d.date)
    const bucket = bucketByMean(d.predictedRevenue, lastWeekMean)
    const pct = pctVsLastWeek(d.predictedRevenue, soldSameWeekday(d.date))
    const weather = aggregateWeather(weatherRows, key)
    const event = aggregateEvents(eventRows, key)
    const anom = findAnomalyForDay(anomaliesResult, key)
    const staffDelta = computeStaffDelta(laborData, key)
    const staffNote = computeStaffNote(laborData, key)
    const foodCostNote = isAggregate ? null : foodCostNoteFor(foodCostData, key)
    const shifts = shiftsByDate.get(key) ?? { hours: 0, unfilled: 0 }
    const nextKey = ymd(addDays(d.date, 1))
    const hourly = buildHourlyCoverage(
      OPERATING_HOURS.map((hour) => {
        // Hours 0 and 1 belong to the trading day that opened the morning
        // before, so they are read from the following calendar date.
        const srcKey = hour <= 1 ? nextKey : key
        return {
          hour,
          predictedOrders: hourlyByDate.get(srcKey)?.get(hour) ?? 0,
          forecast: hourlyByDate.get(srcKey)?.has(hour) ?? false,
          staffedHours: staffedByDate.get(srcKey)?.[hour] ?? 0,
        }
      }),
      ordersPerLaborHour,
    )
    const attribution = withOrdersSoFar(
      mergeAttributions(attributionByDate.get(key) ?? []),
      d.predictedRevenue,
      d.updated,
    )
    const labor = computeLaborLane({
      forecastRevenue: d.predictedRevenue,
      scheduledHours: shifts.hours,
      targetSplh: splhByWeekday[d.date.getUTCDay()] ?? null,
      unfilledSlots: shifts.unfilled,
    })

    return {
      date: key,
      weekdayShort: weekdayShort(d.date),
      monthDayShort: monthDayShort(d.date),
      bucket,
      predictedRevenue: d.predictedRevenue,
      p10: d.p10,
      p90: d.p90,
      pctVsTrailing: pct,
      staffDelta,
      staffNote,
      labor,
      hourly,
      attribution,
      ...(d.updated ? { updated: d.updated } : {}),
      hasAnomaly: !!anom,
      anomalyHint: anom,
      weatherTone: weather.tone,
      weatherPhrase: weather.phrase,
      weatherHighC: weather.highC,
      weatherLowC: weather.lowC,
      eventPhrase: event.phrase,
      topEventTitle: event.title,
      majorEventCount: event.majorCount,
      foodCostNote,
    }
  })
  const perStore = await perStoreP
  if (perStore) {
    for (const d of ahead) {
      const own = perStore.flatMap((s) => {
        const mine = s.days.find((x) => x.date === d.date)
        return mine ? [{ name: s.name, revenue: mine.predictedRevenue, lane: mine.labor, hourly: mine.hourly }] : []
      })
      d.labor = combineLanes(own)
      d.hourly = combineHourlyCoverage(own.filter((s) => s.revenue > 0 && s.lane.scheduledHours > 0).map((s) => s.hourly))
    }
  }
  // The rolling seven the rest of this view (vitals, briefing, verdict) has
  // always meant by "the week". `ahead` carries the fortnight for the plan.
  const days = ahead.slice(0, 7)

  const briefing: BriefingLine[] = revenueData
    ? buildBriefing({
        revenue: revenueData,
        lastWeekSales: lastWeekTotal,
        cash: cashData,
        foodCost: foodCostData,
        targetCogsPct,
        anomalies:
          anomaliesResult && anomaliesResult.ok ? anomaliesResult.data : null,
        lostSales: lostSalesData,
        menuEngineering: menuEngData,
        isAggregate,
      })
    : []

  const sanitizedBriefing: BriefingLine[] = briefing.map((line) => ({
    ...line,
    chunks: line.chunks.map((c) =>
      c.kind === "text" ? { ...c, value: stripJargon(c.value) } : c,
    ),
  }))

  // Revenue actually taken, per store and day, for the counterfactual
  // comparison: a decision froze ONE store's forecast, so it is held against
  // that store's sales even when the page shows every store.
  const actualByStore = new Map<string, Map<string, number>>()
  for (const row of actualsRows) {
    const key = ymd(row.date)
    const taken = (row._sum.fpNetSales ?? 0) + (row._sum.tpNetSales ?? 0)
    const own = actualByStore.get(row.storeId) ?? new Map<string, number>()
    own.set(key, (own.get(key) ?? 0) + taken)
    actualByStore.set(row.storeId, own)
  }

  const decisions: DecisionRecord[] = decisionRows.map((d) => ({
    storeId: d.storeId,
    storeName: isAggregate ? (d.store?.name ?? null) : null,
    opportunityType: d.opportunityType as OpportunityType,
    title: stripJargon(d.opportunityTitle),
    rawTitle: d.opportunityTitle,
    state: d.state as "COMMITTED" | "DISMISSED",
    decidedAt: d.decidedAt,
    dismissReason: d.dismissReason,
    predictedImpactUsdPerWeek: d.predictedImpactUsdPerWeek,
    // Only a commitment has an effect to measure, and only if the forecast at
    // that moment was captured.
    outcome:
      d.state === "COMMITTED"
        ? computeDecisionOutcome(parseFrozen(d.frozenForecast), actualByStore.get(d.storeId) ?? new Map())
        : null,
  }))

  // An opportunity already decided leaves the open ledger; it lives on as a
  // record below rather than being offered again every morning.
  const decided = answeredBy(decisionRows, new Date())

  const actions: DecisionAction[] = buildActionCards(
    opportunitiesResult,
    todayKey,
    decided,
    isAggregate ? resolved.ctx.storeNameById : null,
  )

  const overallConfidence: DotCount = confidenceFromForecast(
    revenueData,
    fortnight[0]?.forecastSource ?? null,
  )

  const potUsdPerWeek = actions.reduce((sum, a) => sum + a.impactUsdPerWeek, 0)

  // Act I. The page used to open with three panels at equal weight and leave
  // the owner to add seven day cells in their head; hierarchy is now
  // verdict -> week -> actions (design principle #1).
  const vitals = computeVitals({ days, scorecard })

  // buildBriefing orders by detection priority (cash floor first), so [0] is
  // the most urgent thing it found. The verdict absorbs it and the list below
  // renders the remainder, so the page never says the same thing twice.
  const topBriefing =
    sanitizedBriefing.length > 0
      ? sanitizedBriefing[0].chunks.map((c) => c.value).join("")
      : null

  const verdictFacts = buildVerdictFacts({
    storeName,
    isAggregate,
    days,
    // The seven days the decisions picker draws, so the sentence cannot call a
    // day outside them "the week's biggest". See `buildVerdictFacts`.
    weekKeys: weekDayKeys(new Date(`${todayKey}T00:00:00Z`)),
    vitals,
    actions,
    potUsdPerWeek,
    topBriefing,
  })
  // A days-only read prints no verdict, so it must not pay for one.
  const verdict = lite
    ? { line: "", sources: [], model: null, fromBriefing: false }
    : await getVerdictLine({
        facts: verdictFacts,
        storeId: storeIdOut,
        accountId,
        asOf: todayKey,
        userId: session.user.id ?? null,
      })

  return {
    ok: true,
    data: {
      asOf: todayKey,
      storeName,
      storeId: storeIdOut,
      isAggregate,
      confidence: overallConfidence,
      days,
      ahead,
      actions,
      potUsdPerWeek,
      decisions,
      scorecard,
      briefing: sanitizedBriefing.slice(1),
      vitals,
      // Ascending, trailing only — the last SPLH_SPARK_DAYS closed days. A
      // sparkline is a trajectory, so its order is load-bearing.
      splhSeries: splhHistory
        .slice()
        .sort((a, b) => a.date.localeCompare(b.date))
        .slice(-SPLH_SPARK_DAYS)
        .map((r) => r.netSales / r.laborHours),
      verdict: {
        ...verdict,
        sources: verdictSources(verdictFacts),
        fromBriefing: topBriefing !== null,
      },
    },
  }
}

/**
 * One store's fortnight, days only. Read once per render: the all-stores view
 * adds its hours up from these and the Week ahead plan draws its store cards
 * from the same ones.
 */
export const getStoreDays = cache(async (storeId: string, asOf: string): Promise<DecisionDay[]> => {
  const res = await getDecisionsView({ storeId, lite: true, asOf })
  if (!res.ok) throw new Error(`store days: ${res.error}`)
  return res.data.ahead
})

/** Every store's days, or null when one could not be read: a missing store would look like one that is fully staffed. */
async function loadStoresDays(
  storeIds: readonly string[],
  names: ReadonlyMap<string, string>,
  asOf: string,
): Promise<Array<{ name: string; days: DecisionDay[] }> | null> {
  try {
    return await Promise.all(
      storeIds.map(async (id) => ({ name: shortStoreName(names.get(id) ?? "Store"), days: await getStoreDays(id, asOf) })),
    )
  } catch (err) {
    logger.error("[decisions] could not add the hours up store by store", err)
    return null
  }
}

/** How many closed days the strip's sparkline draws. Fourteen is two weeks of
 *  weekday pairs, so the line shows a trend rather than a weekend. */
const SPLH_SPARK_DAYS = 14

/** Today through the Sunday of next week, whichever weekday today is. */
const AHEAD_DAYS = 14

/**
 * How many of a store's newest hourly-forecast rows a view reads: two
 * generations of the fortnight's hours. A view of several stores reads this
 * many per store, as the union's newest.
 */
const HOURLY_TAKE_PER_STORE = 24 * (AHEAD_DAYS + 1) * 2
/** And of its newest whole-day attribution rows. */
const ATTRIBUTION_TAKE_PER_STORE = (AHEAD_DAYS + 1) * 4

/**
 * A one-store view's newest rows, read together with every other one-store
 * view in the render.
 *
 * Week ahead builds a view per store, and each read the newest rows of its
 * own store: one query per store per table. A read of "each store's newest
 * N" (a window over the store) returns, for every store, the rows that
 * store's own `ORDER BY generatedAt DESC LIMIT N` returns, so the stores
 * asked for in the same few milliseconds share it (`batchedStoreRows`) and
 * each view keeps its own store's rows, newest first. A store read alone is
 * the query it always was.
 *
 * One caveat, the same as before: a generation shares one `generatedAt`, so
 * when N falls inside the oldest generation read, WHICH of its rows make the
 * cut is defined by neither query. Checked on the live data (2026-12-11):
 * only that boundary generation's rows differed, and the hours and waterfalls
 * built from them were identical.
 */
function newestOfOneStore<Row extends { storeId: string }>(opts: {
  group: string
  storeId: string
  one: (storeId: string) => Promise<Row[]>
  many: (storeIds: string[]) => Promise<Row[]>
}): Promise<Row[]> {
  return batchedStoreRows({
    group: opts.group,
    storeIds: [opts.storeId],
    storeOf: (r) => r.storeId,
    load: (ids: string[]) => (ids.length === 1 ? opts.one(ids[0]!) : opts.many(ids)),
  })
}

type HourlyRow = { storeId: string; forecastDate: Date; hourBucket: number; predictedOrders: number; generatedAt: Date }
type AttributionRow = { storeId: string; forecastDate: Date; attribution: Prisma.JsonValue }

/** Hourly demand forecast for the fortnight, newest generation first, `take` rows. */
function readHourlyNewest(storeIds: string[], today: Date, take: number): Promise<HourlyRow[]> {
  return prisma.forecastHourlyOrders.findMany({
    where: {
      storeId: { in: storeIds },
      forecastDate: { gte: today, lte: addDays(today, AHEAD_DAYS) },
    },
    orderBy: { generatedAt: "desc" },
    take,
    select: {
      storeId: true,
      forecastDate: true,
      hourBucket: true,
      predictedOrders: true,
      generatedAt: true,
    },
  })
}

/** `readHourlyNewest` for one store, for each of these stores, in one read. */
function readHourlyNewestPerStore(accountId: string, storeIds: string[], todayKey: string, take: number): Promise<HourlyRow[]> {
  const last = ymd(addDays(new Date(`${todayKey}T00:00:00.000Z`), AHEAD_DAYS))
  return prisma.$queryRaw<HourlyRow[]>(Prisma.sql`
    SELECT "storeId", "forecastDate", "hourBucket", "predictedOrders", "generatedAt"
    FROM (
      SELECT h."storeId", h."forecastDate", h."hourBucket", h."predictedOrders", h."generatedAt",
             ROW_NUMBER() OVER (PARTITION BY h."storeId" ORDER BY h."generatedAt" DESC) AS rn
      FROM "ForecastHourlyOrders" h
      JOIN "Store" s ON s."id" = h."storeId"
      WHERE h."storeId" IN (${Prisma.join(storeIds)})
        AND s."accountId" = ${accountId}
        AND h."forecastDate" >= ${todayKey}::date
        AND h."forecastDate" <= ${last}::date
    ) t
    WHERE t.rn <= ${take}
    ORDER BY "storeId", "generatedAt" DESC`)
}

/** The forecast's own explanation for the fortnight, newest generation first, `take` rows. */
function readAttributionNewest(storeIds: string[], today: Date, take: number): Promise<AttributionRow[]> {
  return prisma.forecastDailyRevenue.findMany({
    where: {
      storeId: { in: storeIds },
      hourBucket: 0,
      forecastDate: { gte: today, lte: addDays(today, AHEAD_DAYS) },
      attribution: { not: Prisma.DbNull },
    },
    orderBy: { generatedAt: "desc" },
    take,
    select: { storeId: true, forecastDate: true, attribution: true },
  })
}

/** `readAttributionNewest` for one store, for each of these stores, in one read. */
function readAttributionNewestPerStore(accountId: string, storeIds: string[], todayKey: string, take: number): Promise<AttributionRow[]> {
  const last = ymd(addDays(new Date(`${todayKey}T00:00:00.000Z`), AHEAD_DAYS))
  return prisma.$queryRaw<AttributionRow[]>(Prisma.sql`
    SELECT "storeId", "forecastDate", "attribution"
    FROM (
      SELECT f."storeId", f."forecastDate", f."attribution", f."generatedAt",
             ROW_NUMBER() OVER (PARTITION BY f."storeId" ORDER BY f."generatedAt" DESC) AS rn
      FROM "ForecastDailyRevenue" f
      JOIN "Store" s ON s."id" = f."storeId"
      WHERE f."storeId" IN (${Prisma.join(storeIds)})
        AND s."accountId" = ${accountId}
        AND f."hourBucket" = 0
        AND f."forecastDate" >= ${todayKey}::date
        AND f."forecastDate" <= ${last}::date
        AND f."attribution" IS NOT NULL
    ) t
    WHERE t.rn <= ${take}
    ORDER BY "storeId", "generatedAt" DESC`)
}

/**
 * One row per day, account-wide: hours worked and the statement's Net Sales
 * for the stores that worked it. See `foldSplhHistory` for the rules.
 */
async function loadSplhHistoryRows(
  accountId: string,
  storeIds: string[],
  from: Date,
  to: Date,
): Promise<SplhHistoryRow[]> {
  // Hours are read for every store on the account and cut to this view's:
  // Week ahead builds the all-stores view and one view per store, and each
  // read the same days of the same table for its own stores (four reads for
  // three stores). One store set means one `loadHarriPositionRows` group, so
  // one read. A view's own rows are exactly the ones its own read returned.
  const mine = new Set(storeIds)
  const [hourRows, pnl] = await Promise.all([
    getAccountStoreRows(accountId)
      .then((stores) => loadHarriPositionRows({ accountId, storeIds: stores.map((st) => st.id), startDate: from, endDate: to }))
      .then((rows) => actualSecondsByStoreDay(rows.filter((r) => mine.has(r.storeId)))),
    getNetSalesByPeriod({ startDate: from, endDate: to, granularity: "daily" }),
  ])
  const net = new Map<string, number>()
  if (!("error" in pnl)) {
    for (const st of pnl.perStore) {
      const values = st.net
      pnl.periods.forEach((p, i) => {
        const v = values[i]
        if (typeof v === "number" && Number.isFinite(v) && v > 0) net.set(`${st.storeId}|${ymd(p.startDate)}`, v)
      })
    }
  }
  return foldSplhHistory({
    hours: hourRows.map((r) => ({
      storeId: r.storeId,
      day: ymd(r.date),
      hours: (r._sum.actualSeconds ?? 0) / 3600,
    })),
    net,
  })
}

function addDays(d: Date, n: number): Date {
  const out = new Date(d)
  out.setUTCDate(out.getUTCDate() + n)
  return out
}

function aggregateWeather(
  rows: Array<{
    date: Date
    temperatureC: number | null
    precipitationMm: number | null
  }>,
  dayKey: string,
): {
  tone: DecisionDay["weatherTone"]
  phrase: string | null
  highC: number | null
  lowC: number | null
} {
  const dayRows = rows.filter((r) => ymd(r.date) === dayKey)
  if (dayRows.length === 0) return { tone: null, phrase: null, highC: null, lowC: null }
  const temps = dayRows.map((r) => r.temperatureC).filter((v): v is number => v != null)
  const precips = dayRows.map((r) => r.precipitationMm ?? 0)
  const maxTempC = temps.length > 0 ? Math.max(...temps) : null
  const minTempC = temps.length > 0 ? Math.min(...temps) : null
  const totalPrecipMm = precips.reduce((s, p) => s + p, 0)
  const phrase = weatherPhrase({ maxTempC, minTempC, totalPrecipMm })
  let tone: DecisionDay["weatherTone"] = "clear"
  if (totalPrecipMm >= 5) tone = "heavy_rain"
  else if (totalPrecipMm >= 2) tone = "rain"
  else if (maxTempC != null && maxTempC >= 32) tone = "heat"
  else if (minTempC != null && minTempC <= 2) tone = "cold"
  // The temperatures travel with the tone because "hot" is only worth a chip
  // relative to the week around it — an LA August is hot every day.
  return { tone, phrase, highC: maxTempC, lowC: minTempC }
}

function aggregateEvents(
  rows: Array<{
    date: Date
    topEventTitle: string | null
    majorEventCount: number
  }>,
  dayKey: string,
): { phrase: string | null; title: string | null; majorCount: number } {
  const dayRows = rows.filter((r) => ymd(r.date) === dayKey)
  if (dayRows.length === 0) return { phrase: null, title: null, majorCount: 0 }
  const sorted = [...dayRows].sort(
    (a, b) => (b.majorEventCount ?? 0) - (a.majorEventCount ?? 0),
  )
  const top = sorted[0]
  if (!top) return { phrase: null, title: null, majorCount: 0 }
  return {
    phrase: eventPhrase({
      topEventTitle: top.topEventTitle,
      majorEventCount: top.majorEventCount,
    }),
    title: top.topEventTitle,
    // A title exists on almost every day; a *major* count is what makes the
    // day different from the six around it.
    majorCount: top.majorEventCount ?? 0,
  }
}

type AnomalyResult = Awaited<ReturnType<typeof getOpenAnomalies>>

function findAnomalyForDay(
  result: AnomalyResult,
  dayKey: string,
): string | null {
  if (!result || !result.ok) return null
  const events = result.data.events
  const match = events.find((e) => ymd(new Date(e.occurredOn)) === dayKey)
  if (!match) return null
  const label =
    match.target === "REVENUE"
      ? "unusual revenue"
      : match.target === "MENU_ITEM"
        ? "item demand spike"
        : match.target === "INGREDIENT"
          ? "ingredient usage spike"
          : match.target === "LABOR"
            ? "labor variance"
            : "refunds spike"
  return label
}

type LaborData = NonNullable<
  Extract<Awaited<ReturnType<typeof getLaborStaffingForecast>>, { ok: true }>
>["data"]

/**
 * Short reason for an absent staffing arrow, so the cell can explain itself
 * rather than showing a bare em-dash seven days running.
 */
function computeStaffNote(data: LaborData | null, dayKey: string): string | null {
  if (!data) return "no forecast"
  const day = data.days.find((d) => ymd(d.date) === dayKey)
  if (!day) return "no forecast"
  if (day.staffingRisk === "missing_schedule") return "no schedule"
  if (day.staffingRisk == null) return "no schedule"
  return null
}

/** Map per-day staffingRisk → +1 / 0 / -1 / null staff arrow. */
function computeStaffDelta(
  data: LaborData | null,
  dayKey: string,
): number | null {
  if (!data) return null
  const day = data.days.find((d) => ymd(d.date) === dayKey)
  if (!day || day.staffingRisk == null) return null
  if (day.staffingRisk === "understaffed") return 1
  if (day.staffingRisk === "overstaffed") return -1
  if (day.staffingRisk === "balanced") return 0
  return null
}

type FoodCostData = NonNullable<
  Extract<Awaited<ReturnType<typeof getFoodCostForecast>>, { ok: true }>
>["data"]

function foodCostNoteFor(data: FoodCostData | null, _dayKey: string): string | null {
  if (!data) return null
  const blended = data.blendedFoodCostPct
  if (blended == null) return null
  // No target plumbed through to this action; describe direction relative to 30%
  // as a generic anchor. The full target-aware version lives on the dev view.
  const generalTarget = 0.3
  const diff = blended - generalTarget
  if (Math.abs(diff) < 0.005) return "food cost on track"
  return diff > 0
    ? `food cost ${(diff * 100).toFixed(1)}pp over typical`
    : `food cost ${(Math.abs(diff) * 100).toFixed(1)}pp under typical`
}

type OpportunitiesResult = Awaited<ReturnType<typeof getOpportunities>>

/** Re-validate the frozen counterfactual coming back out of a Json column. */
function parseFrozen(raw: unknown): FrozenDay[] {
  if (!Array.isArray(raw)) return []
  const out: FrozenDay[] = []
  for (const entry of raw) {
    if (entry == null || typeof entry !== "object") continue
    const r = entry as Record<string, unknown>
    if (typeof r.date !== "string" || typeof r.predicted !== "number") continue
    out.push({
      date: r.date,
      predicted: r.predicted,
      p10: typeof r.p10 === "number" ? r.p10 : null,
      p90: typeof r.p90 === "number" ? r.p90 : null,
    })
  }
  return out
}

type Opportunity = GrowthOpportunity

function evidenceNumber(o: Opportunity, kind: string): number | null {
  const e = o.evidence.find((x) => x.kind === kind)
  const n = e == null ? NaN : Number(e.value)
  return Number.isFinite(n) ? n : null
}

/**
 * What the card's $/wk is, and what it assumes. Every number here is one the
 * generator recorded as evidence; where it recorded none the sentence says
 * what the figure is without inventing one.
 */
export function impactBasis(o: Opportunity): string {
  switch (o.opportunityType) {
    case "reprice": {
      const days = evidenceNumber(o, "sample_size")
      return `Estimate: what the change adds a week if sales respond to price the way ${
        days != null ? `the last ${days} non-promo days` : "past sales"
      } suggest.`
    }
    case "menu_engineering":
      return "Estimate: a week's extra profit if the item wins back 30% of its gap to the category's typical seller."
    case "channel_mix":
      return "Estimate: a week's extra take if 10% of app orders move to your own channel, after app commission."
    case "food_cost_risk": {
      const uncosted = evidenceNumber(o, "uncosted_items")
      return `Forecast: food cost over your target for the next 7 days at forecast sales${
        uncosted != null && uncosted > 0
          ? `; ${uncosted} item${uncosted === 1 ? " has" : "s have"} no cost on file, so the real figure is higher`
          : ""
      }.`
    }
    case "profit_risk": {
      const gaps = o.evidence.some((e) => e.kind === "missing_inputs")
      return `Forecast: profit for the next 7 days at forecast sales, after the costs on file${
        gaps ? "; some costs are not on file, so the real figure is lower" : ""
      }.`
    }
    default:
      return "Estimate."
  }
}

function buildActionCards(
  result: OpportunitiesResult,
  todayKey: string,
  decided: (o: GrowthOpportunity) => boolean,
  /** Names by store id when the view covers every store; null for one store. */
  storeNames: ReadonlyMap<string, string> | null,
): DecisionAction[] {
  if (!result || !result.ok || result.opportunities.length === 0) return []

  const ranked = result.opportunities
    .filter((o) => !decided(o))
    .map((o) => {
      const weekly = weeklyFactor(o.horizonDays)
      // Rank on the measured downside where the generator produced one: a wide,
      // speculative $900 should not outrank a tight, dependable $700. The
      // confidence weight is the older, coarser proxy for the same idea, so it
      // still applies to opportunities whose fit reported no standard error —
      // otherwise an estimate would be promoted merely for lacking error bars.
      //
      // Ranked on SIZE, not sign. A profit risk carries the projected profit,
      // which is negative for a loss, and a highest-first sort on the signed
      // figure put every loss below every gain — a store heading for a $2,000
      // loss could never reach the top five beside a $40 reprice.
      // Only a profit risk is ranked on size: for a gain, a negative P25 is
      // a wide interval and must stay at the bottom, not be promoted by abs().
      const raw =
        o.impactP25 != null
          ? o.impactP25 * weekly
          : o.estimatedDollarImpact * weekly * (CONFIDENCE_WEIGHT[o.confidence] ?? 0.5)
      const score = o.opportunityType === "profit_risk" ? Math.abs(raw) : raw
      return { o, score }
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)

  return ranked.map(({ o }) => ({
    id: o.id,
    storeId: o.storeId,
    storeName: storeNames?.get(o.storeId) ?? null,
    category: translateOpportunityType(o.opportunityType),
    type: o.opportunityType,
    title: stripJargon(o.title),
    rawTitle: o.title,
    // Generators emit over different horizons (1 day for reprice, 7 for the
    // risk types, 30 for menu engineering). The card has always said "/wk", so
    // normalise rather than relabel — a 30-day figure shown as weekly is what
    // produced "+$10,839/wk" for a single slow-moving combo.
    impactUsdPerWeek: o.estimatedDollarImpact * weeklyFactor(o.horizonDays),
    impactRangeUsdPerWeek:
      o.impactP10 != null && o.impactP90 != null
        ? {
            low: o.impactP10 * weeklyFactor(o.horizonDays),
            high: o.impactP90 * weeklyFactor(o.horizonDays),
          }
        : null,
    why: stripJargon(o.suggestedAction || ""),
    basis: impactBasis(o),
    deadline: deadlineFor(o.horizonDays, todayKey),
    dots: translateConfidence(o.confidence),
    confidence: o.confidence,
    evidence: o.evidence.map((e) => ({
      kind: e.kind,
      ref: e.ref,
      value: String(e.value),
    })),
  }))
}
