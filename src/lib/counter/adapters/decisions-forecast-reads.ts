import { readClosedAhead, withoutClosedDays } from "@/lib/counter/adapters/closed-ahead"
import type { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { batchedStoreRows } from "@/lib/counter/store-batch"
import { businessDay } from "@/lib/counter/business-date"
import { updateRevenueRow, type MorningFigure } from "@/lib/counter/today-forecast"
import { readTodaySoFar } from "@/lib/counter/adapters/today-forecast-read"
import { batchedDayRows, dayStart, utcDay, type DayRange } from "@/lib/counter/day-batch"

/**
 * Forecast-week reads that several loaders of one Decisions render make of the
 * same table, for the same stores, over overlapping days.
 *
 * `getDecisionsView` asks for the revenue forecast (14 days), the labor
 * forecast (7 days) and the food-cost forecast (7 days), and each read the
 * whole-day `ForecastDailyRevenue` rows of the same stores for its own window
 * and its own columns; the view and the labor forecast each read the week's
 * `StoreWeatherSignal` rows the same way. Each read here is one superset
 * `select` over the union of the stores asked for (`batchedStoreRows`) and the
 * merged span of the days asked for (`batchedDayRows`), cut back to each
 * caller's own stores and days: every caller gets exactly the rows its own
 * query returned, with a few more columns. Outside a render both batchers read
 * at once, so a lone call is one query, as before.
 *
 * Every read filters by the account (`store: { accountId }`) as well as by the
 * stores, which the callers have already resolved from the account.
 */

const DAY_MS = 86_400_000

/**
 * The UTC days a `gte: from, lt: to` filter keeps on a `@db.Date` column.
 * Postgres compares such a column against the bound's UTC DATE, not its
 * instant (measured 2026-12-11: `>= 2026-12-11T06:00Z` and `>= 2026-12-11T00:00Z`
 * keep the same rows, as do `< 2026-12-11T06:00Z` and `< 2026-12-11T00:00Z`),
 * so `[utcDay(from), utcDay(to) - 1 day]` is the filter, exactly.
 */
export function daysFromTo(from: Date, to: Date): DayRange {
  return { first: utcDay(from), last: utcDay(new Date(dayStart(utcDay(to)).getTime() - DAY_MS)) }
}

/** The UTC days a `gte: from, lte: through` filter keeps on a `@db.Date` column. See `daysFromTo`. */
export function daysFromThrough(from: Date, through: Date): DayRange {
  return { first: utcDay(from), last: utcDay(through) }
}

/** Rows of `storeIds` on the days of `range`, read with every other such ask of `name` in this render. */
function storesAndDays<Row extends { storeId: string }>(opts: {
  name: string
  accountId: string
  storeIds: string[]
  range: DayRange
  dayOf: (row: Row) => string
  load: (storeIds: string[], range: DayRange) => Promise<Row[]>
}): Promise<Row[]> {
  const { name, accountId, storeIds, range, dayOf, load } = opts
  // No day in the window: the query matched nothing.
  if (range.first > range.last) return Promise.resolve([])
  return batchedStoreRows({
    group: `${name}|${accountId}|${range.first}|${range.last}`,
    storeIds,
    storeOf: (r) => r.storeId,
    load: (ids: string[]) =>
      batchedDayRows({
        group: `${name}|${accountId}|${[...ids].sort().join(",")}`,
        range,
        dayOf,
        load: (r) => load(ids, r),
      }),
  })
}

const REVENUE_DAY_SELECT = {
  storeId: true,
  forecastDate: true,
  predictedRevenue: true,
  actualRevenue: true,
  p10: true,
  p90: true,
  modelVersion: true,
  generatedAt: true,
  forecastSource: true,
  reconciledRevenue: true,
  reconciledP10: true,
  reconciledP90: true,
  reconciledAt: true,
  attribution: true,
  reconciliationMethod: true,
} satisfies Prisma.ForecastDailyRevenueSelect

type StoredRevenueDay = Prisma.ForecastDailyRevenueGetPayload<{ select: typeof REVENUE_DAY_SELECT }>

/** A stored row. `updated` is there on today's once the orders so far have moved it. */
export type RevenueDayRow = StoredRevenueDay & { updated?: MorningFigure }

/**
 * The stores' whole-day revenue forecast rows (`hourBucket` 0) on `range`,
 * every generation: the union of the columns the revenue, labor and food-cost
 * forecasts each selected, and the Decisions week strip's closed days and
 * provenance (`actualRevenue`, `reconciliationMethod`; `readForecastDays` in
 * `decisions.ts`). That strip's span (this week, or last week for the plan)
 * overlaps the fortnight ahead the revenue forecast reads, so the two are one
 * read of the joined span instead of one each.
 *
 * As the nightly wrote them, less any day marked closed since. Only a figure set against another of the
 * nightly's own (food cost against the items forecast) wants these; anything
 * that shows today's sales wants `readRevenueForecastDays`.
 */
export async function readNightlyRevenueForecastDays(input: {
  accountId: string
  storeIds: string[]
  range: DayRange
}): Promise<StoredRevenueDay[]> {
  const rows = storesAndDays({
    name: "forecast-revenue-days",
    ...input,
    dayOf: (r: StoredRevenueDay) => utcDay(r.forecastDate),
    load: (ids, r) =>
      prisma.forecastDailyRevenue.findMany({
        where: {
          storeId: { in: ids },
          store: { accountId: input.accountId },
          hourBucket: 0,
          forecastDate: { gte: dayStart(r.first), lte: dayStart(r.last) },
        },
        select: REVENUE_DAY_SELECT,
      }),
  })
  if (input.range.last < businessDay(new Date())) return rows
  return withoutClosedDays(await rows, await readClosedAhead(input.accountId))
}

/**
 * `readNightlyRevenueForecastDays` with today's rows moved by the orders so
 * far (`today-forecast.ts`), so every caller shows the same figure for today.
 */
export async function readRevenueForecastDays(input: {
  accountId: string
  storeIds: string[]
  range: DayRange
}): Promise<RevenueDayRow[]> {
  const today = businessDay(new Date())
  const stored = readNightlyRevenueForecastDays(input)
  if (today < input.range.first || today > input.range.last) return stored
  const [rows, soFar] = await Promise.all([stored, readTodaySoFar(input.accountId)])
  return rows.map((r) => updateRevenueRow(r, soFar))
}

const WEATHER_HOUR_SELECT = {
  storeId: true,
  date: true,
  hour: true,
  temperatureC: true,
  precipitationMm: true,
  precipitationProbabilityPct: true,
  apparentTemperatureC: true,
  windSpeedKph: true,
  weatherCode: true,
} satisfies Prisma.StoreWeatherSignalSelect

export type WeatherHourRow = Prisma.StoreWeatherSignalGetPayload<{ select: typeof WEATHER_HOUR_SELECT }>

/**
 * The stores' hourly weather rows on `range`: the union of the columns the
 * Decisions view (the day's tone) and the labor forecast (its drivers) read.
 */
export function readWeatherDays(input: {
  accountId: string
  storeIds: string[]
  range: DayRange
}): Promise<WeatherHourRow[]> {
  return storesAndDays({
    name: "forecast-weather-days",
    ...input,
    dayOf: (r: WeatherHourRow) => utcDay(r.date),
    load: (ids, r) =>
      prisma.storeWeatherSignal.findMany({
        where: {
          storeId: { in: ids },
          store: { accountId: input.accountId },
          date: { gte: dayStart(r.first), lte: dayStart(r.last) },
        },
        select: WEATHER_HOUR_SELECT,
      }),
  })
}
