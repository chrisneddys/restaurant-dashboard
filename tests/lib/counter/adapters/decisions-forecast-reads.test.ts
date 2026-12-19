// Decisions' revenue, labor and food-cost forecasts each read the same
// whole-day forecast rows of the same stores for their own windows, and the
// view and the labor forecast each read the week's weather. Asked together in
// one render they share one read; each still gets exactly the rows its own
// read returned.
import { beforeEach, describe, expect, it, vi } from "vitest"

const render = vi.hoisted(() => {
  const stores: Array<Map<string, unknown>> = []
  return { on: false, stores, reset: () => stores.forEach((s) => s.clear()) }
})
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>()
  return {
    ...actual,
    cache: <A extends unknown[], R>(fn: (...a: A) => R) => {
      const memo = new Map<string, unknown>()
      render.stores.push(memo)
      return (...a: A): R => {
        if (!render.on) return fn(...a)
        const key = JSON.stringify(a)
        if (!memo.has(key)) memo.set(key, fn(...a))
        return memo.get(key) as R
      }
    },
  }
})

type W = Record<string, unknown>
const S = ["s1", "s2", "s3"]
const ACCOUNT_OF: Record<string, string> = { s1: "a1", s2: "a1", s3: "a1", x1: "a2" }
const day = (n: number) => new Date(Date.parse("2026-12-10T00:00:00.000Z") + n * 86_400_000)

const revenue = [...S, "x1"].flatMap((storeId, si) =>
  Array.from({ length: 20 }, (_, d) =>
    [0, 1].map((g) => ({
      storeId,
      hourBucket: 0,
      forecastDate: day(d - 2),
      predictedRevenue: 1000 + 10 * si + d + g / 4,
      p10: g === 0 ? null : 900 + d,
      p90: 1100 + d,
      modelVersion: `v${g}`,
      generatedAt: new Date(Date.UTC(2026, 11, 8 + g)),
      forecastSource: si === 2 ? "transfer" : "native",
      reconciledRevenue: d % 3 === 0 ? 1001 + d : null,
      reconciledP10: null,
      reconciledP90: null,
      reconciledAt: d % 3 === 0 ? new Date(Date.UTC(2026, 11, 9)) : null,
      attribution: d % 2 === 0 ? { base: d, groups: [] } : null,
      actualRevenue: d < 2 ? 990 + d : null,
      reconciliationMethod: d % 3 === 0 ? "mintrace" : null,
    })),
  ).flat(),
)
// An hourly row must never reach a whole-day read.
revenue.push({ ...revenue[0]!, hourBucket: 12 })
const weather = [...S, "x1"].flatMap((storeId, si) =>
  Array.from({ length: 20 }, (_, d) =>
    [9, 15].map((hour) => ({
      storeId,
      date: day(d - 2),
      hour,
      temperatureC: 10 + si + d / 2,
      precipitationMm: d % 4 === 0 ? 3 : 0,
      precipitationProbabilityPct: d % 5 === 0 ? 70 : 10,
      apparentTemperatureC: d % 2 ? null : 9 + d,
      windSpeedKph: 5,
      weatherCode: d === 6 ? 95 : 1,
      relativeHumidityPct: 50,
    })),
  ).flat(),
)

const calls: Array<{ model: string; where: W }> = []
const inStores = (want: unknown, id: string) =>
  typeof want === "string" ? want === id : (want as { in: string[] }).in.includes(id)
const inDays = (want: W, d: Date) => {
  const t = d.getTime()
  return (!want.gte || t >= (want.gte as Date).getTime()) && (!want.lte || t <= (want.lte as Date).getTime())
}
const pick = (row: W, select: W) => Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    forecastDailyRevenue: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        calls.push({ model: "ForecastDailyRevenue", where })
        const acct = (where.store as { accountId: string }).accountId
        return revenue
          .filter((r) => inStores(where.storeId, r.storeId) && ACCOUNT_OF[r.storeId] === acct && r.hourBucket === where.hourBucket && inDays(where.forecastDate as W, r.forecastDate))
          .map((r) => pick(r, select))
      }),
    },
    storeWeatherSignal: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        calls.push({ model: "StoreWeatherSignal", where })
        const acct = (where.store as { accountId: string }).accountId
        return weather
          .filter((r) => inStores(where.storeId, r.storeId) && ACCOUNT_OF[r.storeId] === acct && inDays(where.date as W, r.date))
          .map((r) => pick(r, select))
      }),
    },
  },
}))

import { daysFromThrough, daysFromTo, readRevenueForecastDays, readWeatherDays } from "@/lib/counter/adapters/decisions-forecast-reads"

const byKey = <T extends W>(rows: T[]) =>
  [...rows].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))

beforeEach(() => {
  calls.length = 0
  render.reset()
  render.on = false
})

describe("daysFromTo / daysFromThrough", () => {
  it("are the UTC days a @db.Date filter keeps: the bound's UTC date, whatever its time", () => {
    expect(daysFromTo(new Date("2026-12-11T08:00:00Z"), new Date("2026-12-18T08:00:00Z"))).toEqual({ first: "2026-12-11", last: "2026-12-17" })
    expect(daysFromTo(new Date("2026-12-11T00:00:00Z"), new Date("2026-12-25T00:00:00Z"))).toEqual({ first: "2026-12-11", last: "2026-12-24" })
    expect(daysFromThrough(new Date("2026-12-11T00:00:00Z"), new Date("2026-12-25T00:00:00Z"))).toEqual({ first: "2026-12-11", last: "2026-12-25" })
    // Nothing between: no read at all.
    expect(daysFromTo(new Date("2026-12-11T00:00:00Z"), new Date("2026-12-11T09:00:00Z"))).toEqual({ first: "2026-12-11", last: "2026-12-10" })
  })
})

describe("readRevenueForecastDays", () => {
  // The revenue forecast's fortnight for all stores and for each store, the
  // labor forecast's week (from tomorrow, a UTC server in the LA evening) and
  // the food-cost forecast's week.
  const asks = [
    { accountId: "a1", storeIds: S, range: daysFromTo(day(0), day(14)) },
    ...S.map((s) => ({ accountId: "a1", storeIds: [s], range: daysFromTo(day(0), day(14)) })),
    { accountId: "a1", storeIds: S, range: daysFromTo(day(1), day(8)) },
    { accountId: "a1", storeIds: S, range: daysFromTo(day(0), day(7)) },
  ]

  it("reads once for every window and store set of a render, each getting its own read's rows", async () => {
    const alone = await Promise.all(asks.map((a) => readRevenueForecastDays(a)))
    expect(calls).toHaveLength(asks.length)
    calls.length = 0
    render.on = true
    const together = await Promise.all(asks.map((a) => readRevenueForecastDays(a)))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.where).toMatchObject({ store: { accountId: "a1" }, hourBucket: 0, forecastDate: { gte: day(0), lte: day(13) } })
    together.forEach((rows, i) => expect(byKey(rows)).toEqual(byKey(alone[i]!)))
    // Through JSON as a saved payload would carry them.
    together.forEach((rows, i) => expect(JSON.parse(JSON.stringify(byKey(rows)))).toEqual(JSON.parse(JSON.stringify(byKey(alone[i]!)))))
    expect(alone[4]!.length).toBe(3 * 7 * 2)
  })

  it("the Decisions week strip's closed days and provenance share the fortnight's read", async () => {
    // `readForecastDays` (decisions.ts) asks for this week, Monday to Sunday,
    // and for last week for the plan; the revenue forecast asks for the
    // fortnight from today. Before, the week was its own read of the same rows.
    const week = { accountId: "a1", storeIds: S, range: daysFromTo(day(-2), day(5)) }
    const lastWeek = { accountId: "a1", storeIds: S, range: daysFromTo(day(-2), day(0)) }
    const fortnight = { accountId: "a1", storeIds: S, range: daysFromTo(day(0), day(14)) }
    const asks = [week, lastWeek, fortnight]
    const alone = await Promise.all(asks.map((a) => readRevenueForecastDays(a)))
    expect(calls).toHaveLength(asks.length)
    calls.length = 0
    render.on = true
    const together = await Promise.all(asks.map((a) => readRevenueForecastDays(a)))
    expect(calls).toHaveLength(1)
    expect(calls[0]!.where).toMatchObject({ forecastDate: { gte: day(-2), lte: day(13) } })
    together.forEach((rows, i) => expect(byKey(rows)).toEqual(byKey(alone[i]!)))
    // The columns only the week strip reads come back on every row.
    expect(together[0]!.some((r) => r.actualRevenue === 990)).toBe(true)
    expect(together[0]!.some((r) => r.reconciliationMethod === "mintrace")).toBe(true)
  })

  it("filters by the account: another account's store reads nothing", async () => {
    render.on = true
    const [mine, theirs] = await Promise.all([
      readRevenueForecastDays({ accountId: "a1", storeIds: ["s1"], range: daysFromTo(day(0), day(7)) }),
      readRevenueForecastDays({ accountId: "a1", storeIds: ["x1"], range: daysFromTo(day(0), day(7)) }),
    ])
    expect(mine.length).toBeGreaterThan(0)
    expect(theirs).toEqual([])
    for (const c of calls) expect(c.where.store).toEqual({ accountId: "a1" })
  })
})

describe("readWeatherDays", () => {
  it("the view's fortnight and the labor week share one read, each cut to its own days", async () => {
    const view = { accountId: "a1", storeIds: S, range: daysFromThrough(day(0), day(14)) }
    const perStore = { accountId: "a1", storeIds: ["s2"], range: daysFromThrough(day(0), day(14)) }
    const labor = { accountId: "a1", storeIds: S, range: daysFromTo(day(1), day(8)) }
    const alone = await Promise.all([view, perStore, labor].map((a) => readWeatherDays(a)))
    calls.length = 0
    render.on = true
    const together = await Promise.all([view, perStore, labor].map((a) => readWeatherDays(a)))
    expect(calls).toHaveLength(1)
    together.forEach((rows, i) => expect(byKey(rows)).toEqual(byKey(alone[i]!)))
    expect(alone[2]!.every((r) => r.date >= day(1) && r.date <= day(7))).toBe(true)
    expect(alone[2]!.length).toBe(3 * 7 * 2)
  })
})
