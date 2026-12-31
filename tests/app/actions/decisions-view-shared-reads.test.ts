// Decisions builds the all-stores view and one days-only view per store in
// one render (Week ahead's store cards). The views built together must
// deep-equal the views each built alone, and the per-store reads they all
// repeated (labour hours, the store's food-cost target, the newest hourly
// forecast and the forecast's attribution) are read once.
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
vi.mock("server-only", () => ({}))

const S = ["s1", "s2", "s3"]
const TODAY = "2026-11-18"
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00.000Z`) + n * 86_400_000)
const ymd = (d: Date) => d.toISOString().slice(0, 10)

type W = Record<string, unknown>
const calls: string[] = []
const log = (op: string) => calls.push(op)

// Three generations of the fortnight; the newest does not reach the last day,
// so an older generation is what that day reads.
const gens = [new Date("2026-11-18T06:00:00Z"), new Date("2026-11-17T06:00:00Z"), new Date("2026-11-16T06:00:00Z")]
const hourly = S.flatMap((storeId, si) =>
  gens.flatMap((generatedAt, gi) =>
    Array.from({ length: gi === 0 ? 14 : 15 }, (_, d) =>
      [11, 12, 13, 18, 19].map((hourBucket) => ({
        storeId, forecastDate: day(d), hourBucket, predictedOrders: 3 + si + d / 7 + hourBucket / 10 - gi, generatedAt,
      })),
    ).flat(),
  ),
)
const attributionRows = S.flatMap((storeId, si) =>
  gens.flatMap((generatedAt, gi) =>
    Array.from({ length: 15 }, (_, d) => ({
      storeId, hourBucket: 0, forecastDate: day(d), generatedAt,
      // Every other day of the newest generation has no waterfall.
      attribution: gi === 0 && d % 2 === 1 ? null : { base: 1000 + si, groups: [{ label: "Weather", value: d - gi }, { label: "Weekday", value: 10 * si }] },
    })),
  ),
)
const positions = S.flatMap((storeId, si) =>
  Array.from({ length: 30 }, (_, d) => ({
    storeId, date: day(-1 - d), positionCode: "COOK", positionName: "Cook", payType: "HOURLY", totalLabor: 100, actualSeconds: 3600 * (6 + si + (d % 4)), overtimeAmount: 0,
  })),
)
const shifts = S.flatMap((storeId, si) =>
  Array.from({ length: 20 }, (_, d) => ({
    storeId, date: day(d - 5), minutes: 480 + 30 * si, isVirtual: d % 7 === 3,
    startTime: new Date(day(d - 5).getTime() + 17 * 3_600_000), endTime: new Date(day(d - 5).getTime() + 25 * 3_600_000),
  })),
)
const stores = S.map((id, i) => ({ id, name: `Store ${i + 1}`, accountId: "a1", isActive: true, targetCogsPct: [0.28, null, 0.31][i], openedAt: null }))

const inStores = (want: unknown, id: string) =>
  typeof want === "string" ? want === id : (want as { in: string[] }).in.includes(id)
const inDates = (want: W | undefined, d: Date) => {
  if (!want) return true
  const t = d.getTime()
  return (!want.gte || t >= (want.gte as Date).getTime()) && (!want.lte || t <= (want.lte as Date).getTime()) &&
    (!want.lt || t < (want.lt as Date).getTime()) && (!want.gt || t > (want.gt as Date).getTime())
}
const pick = (row: W, select: W) => Object.fromEntries(Object.keys(select).map((k) => [k, row[k]]))
const newestFirst = <T extends { generatedAt: Date }>(rows: T[]) => [...rows].sort((a, b) => b.generatedAt.getTime() - a.generatedAt.getTime())

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: {
      findMany: vi.fn(async () => (log("Store.findMany"), stores)),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => (log("Store.findUnique"), stores.find((s) => s.id === where.id) ?? null)),
    },
    storeWeatherSignal: { findMany: vi.fn(async () => (log("StoreWeatherSignal.findMany"), [])) },
    storeEventSignal: { findMany: vi.fn(async () => (log("StoreEventSignal.findMany"), [])) },
    harriShift: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => (log("HarriShift.findMany"),
        shifts.filter((r) => inStores(where.storeId, r.storeId) && inDates(where.date as W, r.date)).map((r) => pick(r, select)))),
    },
    otterHourlySummary: { groupBy: vi.fn(async () => (log("OtterHourlySummary.groupBy"), [])) },
    otterDailySummary: { groupBy: vi.fn(async () => (log("OtterDailySummary.groupBy"), [])) },
    decisionLog: { findMany: vi.fn(async () => (log("DecisionLog.findMany"), [])) },
    mlForecastEvaluation: { findMany: vi.fn(async () => (log("MlForecastEvaluation.findMany"), [])) },
    forecastHourlyOrders: {
      findMany: vi.fn(async ({ where, select, take }: { where: W; select: W; take: number }) => (log("ForecastHourlyOrders.findMany"),
        newestFirst(hourly.filter((r) => inStores(where.storeId, r.storeId) && inDates(where.forecastDate as W, r.forecastDate))).slice(0, take).map((r) => pick(r, select)))),
    },
    forecastDailyRevenue: {
      findMany: vi.fn(async ({ where, select, take }: { where: W; select: W; take: number }) => (log("ForecastDailyRevenue.findMany"),
        newestFirst(attributionRows.filter((r) => inStores(where.storeId, r.storeId) && r.attribution !== null && inDates(where.forecastDate as W, r.forecastDate)))
          .slice(0, take).map((r) => pick(r, select)))),
    },
    harriPositionDaily: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => (log("HarriPositionDaily.findMany"),
        positions.filter((r) => inStores(where.storeId, r.storeId) && inDates(where.date as W, r.date)).map((r) => pick(r, select)))),
    },
    // The one-store-per-store windowed reads: each store's newest `take` rows.
    $queryRaw: vi.fn(async (q: { strings: string[]; values: unknown[] }) => {
      const sql = q.strings.join("?")
      log(sql.includes("ForecastHourlyOrders") ? "raw.hourly" : "raw.attribution")
      const take = q.values.at(-1) as number
      const [first, last] = q.values.slice(-3, -1) as string[]
      const ids = q.values.slice(0, -4) as string[]
      expect(q.values.at(-4)).toBe("a1")
      const from = Date.parse(`${first}T00:00:00Z`)
      const to = Date.parse(`${last}T00:00:00Z`)
      const src = sql.includes("ForecastHourlyOrders") ? hourly : attributionRows.filter((r) => r.attribution !== null)
      return ids.flatMap((id) =>
        newestFirst((src as Array<{ storeId: string; forecastDate: Date; generatedAt: Date }>).filter((r) => r.storeId === id && r.forecastDate.getTime() >= from && r.forecastDate.getTime() <= to)).slice(0, take),
      )
    }),
  },
}))
vi.mock("@/lib/auth-scope", () => ({ getSession: async () => ({ user: { id: "u1", accountId: "a1", role: "OWNER" } }) }))
vi.mock("@/app/actions/store/pnl-actions", () => ({
  getNetSalesByPeriod: vi.fn(async ({ startDate, endDate }: { startDate: Date; endDate: Date }) => {
    const periods: Array<{ startDate: Date; endDate: Date }> = []
    for (let t = startDate.getTime(); t <= endDate.getTime(); t += 86_400_000) periods.push({ startDate: new Date(t), endDate: new Date(t) })
    return { periods, combined: [], perStore: S.map((storeId, si) => ({ storeId, net: periods.map((_, i) => 900 + 37.25 * si + (i % 5) * 11.5) })) }
  }),
}))
vi.mock("@/app/actions/forecasts/revenue-forecast-actions", () => ({
  getRevenueForecast: vi.fn(async (input: { storeId?: string }) => {
    const ids = input.storeId ? [input.storeId] : S
    return {
      ok: true,
      data: {
        storeId: input.storeId ?? null, storeName: "x", generatedAt: null, recentMape: null, openedAt: null,
        days: Array.from({ length: 15 }, (_, d) => {
          const v = ids.reduce((s, id) => s + 1000 + 100 * S.indexOf(id) + 13.5 * d, 0)
          return { date: day(d), predictedRevenue: v, p10: v * 0.8, p90: v * 1.2, modelVersion: "m", generatedAt: gens[0], forecastSource: "native", attribution: null }
        }),
      },
    }
  }),
}))
vi.mock("@/app/actions/forecasts/anomaly-actions", () => ({ getOpenAnomalies: vi.fn(async () => null) }))
vi.mock("@/app/actions/forecasts/labor-staffing-actions", () => ({ getLaborStaffingForecast: vi.fn(async () => null) }))
vi.mock("@/app/actions/forecasts/food-cost-forecast-actions", () => ({ getFoodCostForecast: vi.fn(async () => null) }))
vi.mock("@/app/actions/forecasts/cash-position-actions", () => ({ getCashPositionForecast: vi.fn(async () => null) }))
vi.mock("@/app/actions/forecasts/lost-sales-actions", () => ({ getLostSales: vi.fn(async () => null) }))
vi.mock("@/app/actions/forecasts/menu-engineering-actions", () => ({ getMenuEngineering: vi.fn(async () => null) }))
vi.mock("@/app/actions/growth/opportunities-actions", () => ({ getOpportunities: vi.fn(async () => null) }))
vi.mock("@/app/actions/decisions/get-verdict", () => ({ getVerdictLine: vi.fn(async () => ({ line: "v", sources: [], model: null })) }))

import { getDecisionsView } from "@/app/actions/decisions/get-decisions-view"

/** The page's views: the one in view and every store's days-only view. */
const views = (storeId?: string) =>
  Promise.all([
    getDecisionsView({ storeId, asOf: TODAY }),
    ...S.map((id) => getDecisionsView({ storeId: id, lite: true, asOf: TODAY })),
  ])

const ops = () => calls.reduce<Record<string, number>>((n, c) => ((n[c] = (n[c] ?? 0) + 1), n), {})

beforeEach(() => {
  calls.length = 0
  render.reset()
  render.on = false
})

describe("getDecisionsView, every store's view in one render", () => {
  for (const storeId of [undefined, "s2"]) {
    it(`builds the same views as alone, with one read per shared table (${storeId ?? "all stores"})`, async () => {
      const alone = await views(storeId)
      const aloneOps = ops()
      // Every store at once also adds its hours up store by store (#493).
      const reads = storeId ? 4 : 7
      expect(aloneOps["HarriPositionDaily.findMany"]).toBe(reads)
      expect(aloneOps["ForecastHourlyOrders.findMany"]).toBe(reads)

      calls.length = 0
      render.reset()
      render.on = true
      const together = await views(storeId)
      render.on = false

      expect(together).toEqual(alone)
      expect(JSON.stringify(together)).toBe(JSON.stringify(alone))
      // The views have something in them to compare.
      const first = alone[0]!
      if (!first.ok) throw new Error("view failed")
      expect(first.data.ahead.some((d) => d.attribution !== null)).toBe(true)
      expect(first.data.ahead.some((d) => d.hourly.hours.some((h) => h.forecast))).toBe(true)
      expect(first.data.splhSeries.length).toBeGreaterThan(0)

      const n = ops()
      expect(n["HarriPositionDaily.findMany"]).toBe(1)
      // The food-cost target comes from the account's store rows.
      expect(n["Store.findUnique"]).toBeUndefined()
      expect(n["Store.findMany"]).toBe(1)
      // Every one-store view's newest rows in one windowed read; an all-stores
      // view keeps its own read of the union's newest.
      expect(n["raw.hourly"]).toBe(1)
      expect(n["raw.attribution"]).toBe(1)
      expect(n["ForecastHourlyOrders.findMany"] ?? 0).toBe(storeId ? 0 : 1)
      expect(n["ForecastDailyRevenue.findMany"] ?? 0).toBe(storeId ? 0 : 1)
    })
  }

  it("reads one store's view alone with the queries it always made", async () => {
    render.on = true
    const res = await getDecisionsView({ storeId: "s1", lite: true, asOf: TODAY })
    render.on = false
    expect(res.ok).toBe(true)
    expect(ops()["raw.hourly"]).toBeUndefined()
    expect(ops()["ForecastHourlyOrders.findMany"]).toBe(1)
    expect(ops()["ForecastDailyRevenue.findMany"]).toBe(1)
  })
})
