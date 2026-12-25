// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import "server-only"
import { startOfDayLocal as startOfDay } from "@/lib/date-utils"
import { cache } from "react"
import { daysFromTo, readRevenueForecastDays } from "@/lib/counter/adapters/decisions-forecast-reads"
import { prisma } from "@/lib/prisma"
import { getAccountStoreRows } from "@/lib/account-stores"
import {
  defaultForecastPreference,
  forecastRevenueOf,
  type ForecastSourcePreference,
} from "@/lib/forecasts/reconciliation-prefs"
import {
  mergeAttributions,
  parseAttribution,
  type Attribution,
} from "@/lib/dashboard/model-call"
import { getCachedSession, resolveStoreContext } from "./_shared"
import { newestGenerationPerDay } from "@/lib/counter/forecast-generation"
import { withOrdersSoFar, type MorningFigure } from "@/lib/counter/today-forecast"

export interface RevenueForecastDay {
  date: Date
  predictedRevenue: number
  p10: number | null
  p90: number | null
  modelVersion: string
  generatedAt: Date
  /** `transfer` means the row was produced by ml/transfer/hollywood_prior.py
   *  for a warming_up store; `native` means the per-store XGBoost model.
   *  When aggregating across stores, set to `transfer` if any contributing
   *  row was transfer (conservative — surfaces the caption on mixed days). */
  forecastSource: "native" | "transfer"
  /** Operator-grouped TreeSHAP waterfall summing to `predictedRevenue`. Null
   *  on rows written before 2026-08-19, whenever the booster declined, and
   *  whenever the stored payload does not parse. */
  attribution: Attribution | null
  /** Set on today once the orders so far have moved the figure; see `today-forecast.ts`. */
  updated?: MorningFigure
}

export interface RevenueForecastData {
  /** Null when aggregating across all stores in the account. */
  storeId: string | null
  storeName: string
  /** Most recent forecast generation timestamp; null when no forecasts exist. */
  generatedAt: Date | null
  /** MAPE on the last reconciled window — null until the pipeline runs. */
  recentMape: number | null
  days: RevenueForecastDay[]
  /** The stores these days are summed over: a store with no trained model has no row. */
  forecastStoreIds?: string[]
  /** When the store physically opened; null for aggregate views or for stores
   *  that haven't opened yet. Used by the W5 transfer-source caption to
   *  compute "day N of <store>" labelling. */
  openedAt: Date | null
}

type GetRevenueForecastResult =
  | { ok: true; data: RevenueForecastData }
  | { ok: false; error: "store_not_in_account" }

/**
 * Read the latest 14-day daily revenue forecast. When `storeId` is supplied,
 * scopes to that single store; when omitted, sums across every active store
 * in the user's account ("All stores" portfolio view).
 */
export async function getRevenueForecast(input: {
  storeId?: string
  horizonDays?: number
  asOf?: Date
  /** W6-8: 'reconciled' returns reconciledRevenue/p10/p90 when present and
   *  fresh (<48h); falls back to raw values otherwise. 'raw' bypasses
   *  reconciled values entirely. Defaults to the ML_USE_RECONCILED env. */
  prefer?: ForecastSourcePreference
}): Promise<GetRevenueForecastResult | null> {
  const session = await getCachedSession()
  const user = session?.user ?? null
  if (!user) return null

  const resolved = await resolveStoreContext(input.storeId, user.accountId)
  if (!resolved.ok) return resolved
  const { storeIds, storeName, storeIdOut } = resolved.ctx

  const prefer = input.prefer ?? defaultForecastPreference()
  const horizonDays = input.horizonDays ?? 14
  const asOf = input.asOf ?? new Date()
  const horizonEnd = new Date(asOf)
  horizonEnd.setDate(horizonEnd.getDate() + horizonDays)

  // openedAt lookup only meaningful for a single scoped store; for aggregate
  // views the caption never renders so the value stays null. Read from the
  // account's whole store rows, which `resolveStoreContext` just loaded for
  // this request (one shared query, inactive stores included, as the
  // by-id lookup was): Decisions asks for a forecast per store, and each
  // asked the database again for this one column.
  const storeOpenedAtPromise = storeIdOut
    ? getAccountStoreRows(user.accountId).then(
        (rows) => rows.find((s) => s.id === storeIdOut) ?? null,
      )
    : Promise.resolve(null)

  // Forecast rows and the latest training run are independent — fetch in parallel.
  const fromDay = startOfDay(asOf)
  const toDay = startOfDay(horizonEnd)
  const [rows, missByStore, storeRow] = await Promise.all([
    // Shared with every other store set and window asked for in this render
    // (Week ahead reads all stores and then each store; Decisions' labor and
    // food-cost forecasts read the same rows for their own weeks): one read,
    // cut back to these stores and these days. See
    // @/lib/counter/adapters/decisions-forecast-reads.
    readRevenueForecastDays({
      accountId: user.accountId,
      storeIds,
      range: daysFromTo(fromDay, toDay),
    }),
    recentMissByStore(user.accountId),
    storeOpenedAtPromise,
  ])

  // Latest generation per (storeId, date), then sum across stores per date.
  //
  // The dedupe itself is `newestGenerationPerDay`, and it is a shared function
  // rather than the loop that used to sit here because THIS is the query it
  // was measured on: over `hourBucket: 0` for the next fourteen days on
  // 2026-08-26 the table held 121 rows across 14 dates and 16 generations, and
  // summing them without this step gives $646,442 where the week is $50,754.
  // Every reader of `ForecastDailyRevenue` needs the same step, and a second
  // copy of it is a second place for it to be forgotten.
  const latestPerStoreDate = newestGenerationPerDay(rows)

  const aggByDate = new Map<
    string,
    {
      date: Date
      predictedRevenue: number
      p10: number
      p90: number
      modelVersion: string
      generatedAt: Date
      forecastSource: "native" | "transfer"
      attributions: Attribution[]
      /** The day as the nightly had it, all stores. */
      morning: number
      shut: number
      updatedAt: string | null
    }
  >()
  for (const r of latestPerStoreDate) {
    const key = r.forecastDate.toISOString().slice(0, 10)
    const cur = aggByDate.get(key)
    // W6-8: branch per-row to reconciled values when the flag opts in AND the
    // row has a fresh reconciledRevenue. Otherwise, raw values stand.
    const figure = forecastRevenueOf(r, prefer)
    const pr = figure.revenue
    const p10 = figure.p10 ?? pr
    const p90 = figure.p90 ?? pr
    // Reconciliation rewrites the point forecast but not the SHAP payload, so
    // a merged attribution no longer sums to `predictedRevenue` on reconciled
    // days. The band renders the mismatch honestly rather than hiding it; see
    // buildWaterfall, which reports its own total.
    const attribution = parseAttribution(r.attribution)
    if (!cur) {
      aggByDate.set(key, {
        date: r.forecastDate,
        predictedRevenue: pr,
        p10,
        p90,
        modelVersion: r.modelVersion,
        generatedAt: r.generatedAt,
        forecastSource: r.forecastSource,
        attributions: attribution ? [attribution] : [],
        morning: r.updated?.morning ?? pr,
        shut: r.updated?.shut ?? 0,
        updatedAt: r.updated?.at ?? null,
      })
    } else {
      cur.predictedRevenue += pr
      cur.p10 += p10
      cur.p90 += p90
      cur.morning += r.updated?.morning ?? pr
      cur.shut += r.updated?.shut ?? 0
      cur.updatedAt ??= r.updated?.at ?? null
      if (r.generatedAt > cur.generatedAt) {
        cur.generatedAt = r.generatedAt
        cur.modelVersion = r.modelVersion
      }
      if (r.forecastSource === "transfer") {
        cur.forecastSource = "transfer"
      }
      if (attribution) cur.attributions.push(attribution)
    }
  }

  const days: RevenueForecastDay[] = Array.from(aggByDate.values())
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((r) => ({ r, updated: r.updatedAt === null ? undefined : { at: r.updatedAt, morning: r.morning, shut: r.shut } }))
    .map(({ r, updated }) => ({
      date: r.date,
      predictedRevenue: r.predictedRevenue,
      p10: r.p10,
      p90: r.p90,
      modelVersion: r.modelVersion,
      generatedAt: r.generatedAt,
      forecastSource: r.forecastSource,
      attribution: withOrdersSoFar(mergeAttributions(r.attributions), r.predictedRevenue, updated),
      ...(updated ? { updated } : {}),
    }))

  const generatedAt =
    days.length > 0
      ? days.reduce(
          (max, d) => (d.generatedAt > max ? d.generatedAt : max),
          days[0].generatedAt,
        )
      : null

  // Each store's forecast has its own track record; a view of several stores
  // shows their average.
  const misses = storeIds.flatMap((id) => missByStore.get(id) ?? [])
  return {
    ok: true,
    data: {
      storeId: storeIdOut,
      storeName,
      generatedAt,
      recentMape: misses.length ? misses.reduce((a, b) => a + b, 0) / misses.length : null,
      days,
      forecastStoreIds: [...new Set(latestPerStoreDate.map((r) => r.storeId))],
      openedAt: storeRow?.openedAt ?? null,
    },
  }
}

/** A store whose last good run is older than this has no recent track record. */
const RECENT_RUN_DAYS = 14

/**
 * How far off each of the account's stores ran lately, from its newest
 * successful revenue run. Read once per render: Week ahead asks for a forecast
 * per store and each needs one of these.
 */
const recentMissByStore = cache(async (accountId: string) => {
  const stores = await getAccountStoreRows(accountId)
  const since = new Date()
  since.setDate(since.getDate() - RECENT_RUN_DAYS)
  const runs = await prisma.mlTrainingRun.findMany({
    where: {
      target: "REVENUE",
      status: "SUCCEEDED",
      mape: { not: null },
      scope: { in: stores.map((s) => s.id) },
      startedAt: { gte: since },
    },
    orderBy: { startedAt: "desc" },
    select: { scope: true, mape: true },
  })
  const newest = new Map<string, number>()
  for (const run of runs) {
    if (run.scope && run.mape != null && !newest.has(run.scope)) newest.set(run.scope, run.mape)
  }
  return newest
})
