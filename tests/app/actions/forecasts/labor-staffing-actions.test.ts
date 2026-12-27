// getLaborStaffingForecast — deterministic projection from forecasted
// daily revenue × historical hour-of-day shape × avg ticket. Verifies the
// math + the auth/scope guards.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {} }))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findUnique: vi.fn(), findMany: vi.fn() },
    forecastHourlyOrders: { findMany: vi.fn() },
    forecastDailyRevenue: { findMany: vi.fn() },
    otterHourlySummary: { findMany: vi.fn() },
    otterDailySummary: { groupBy: vi.fn() },
    harriDailyLabor: { findMany: vi.fn() },
    storeWeatherSignal: { findMany: vi.fn() },
    storeEventSignal: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))

import { getServerSession } from "next-auth"
import { prisma } from "@/lib/prisma"
import { getLaborStaffingForecast } from "@/app/actions/forecasts/labor-staffing-actions"
import {
  COVERS_PER_STAFF_HOUR,
  MIN_STAFF,
} from "@/app/actions/forecasts/labor-staffing-constants"

const sessionWith = (overrides: Record<string, unknown> = {}) => ({
  user: { id: "u1", accountId: "acct-A", ...overrides },
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.forecastHourlyOrders.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.forecastDailyRevenue.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.otterHourlySummary.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.otterDailySummary.groupBy).mockResolvedValue([] as never)
  vi.mocked(prisma.harriDailyLabor.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.storeWeatherSignal.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.storeEventSignal.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.$queryRaw).mockResolvedValue([] as never)
})

describe("getLaborStaffingForecast", () => {
  it("returns null without a session", async () => {
    vi.mocked(getServerSession).mockResolvedValue(null)
    expect(await getLaborStaffingForecast({ storeId: "s1" })).toBeNull()
  })

  it("rejects a cross-account store", async () => {
    vi.mocked(getServerSession).mockResolvedValue(sessionWith() as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([] as never)
    expect(await getLaborStaffingForecast({ storeId: "s1" })).toEqual({
      ok: false,
      error: "store_not_in_account",
    })
  })

  it("returns insufficient_history when there's no hourly data", async () => {
    vi.mocked(getServerSession).mockResolvedValue(sessionWith() as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([
      { id: "s1", name: "S1", accountId: "acct-A", isActive: true },
    ] as never)
    vi.mocked(prisma.forecastDailyRevenue.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.otterHourlySummary.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.otterDailySummary.groupBy).mockResolvedValue([] as never)
    expect(await getLaborStaffingForecast({ storeId: "s1" })).toEqual({
      ok: false,
      error: "insufficient_history",
    })
  })

  it("converts predicted revenue → orders → hourly share → staff with the floor honored", async () => {
    vi.mocked(getServerSession).mockResolvedValue(sessionWith() as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([
      { id: "s1", name: "S1", accountId: "acct-A", isActive: true },
    ] as never)

    // asOf is a Friday in UTC: 2026-05-08 is a Friday → weekday=5
    const asOf = new Date("2026-05-08T12:00:00Z")
    const day0 = new Date("2026-05-08T00:00:00Z")

    // 28-day rolling history: avgTicket = totalRevenue/totalOrders =
    //   (28000 + 0) / 1000 = 28
    vi.mocked(prisma.otterDailySummary.groupBy).mockResolvedValue([
      {
        date: new Date("2026-05-01"),
        _sum: { fpNetSales: 28000, tpNetSales: 0, fpOrderCount: 1000, tpOrderCount: 0 },
      },
    ] as never)

    // Hourly: only hour 12 had any orders historically — share = 1.0
    // 4 weeks of identical Fridays at 50 orders / hour 12.
    const fridayHourlyRows = Array.from({ length: 4 }, (_, i) => ({
      date: new Date(`2026-04-0${3 + i * 7}T00:00:00Z`),
      hour: 12,
      orderCount: 50,
    }))
    vi.mocked(prisma.otterHourlySummary.findMany).mockResolvedValue(fridayHourlyRows as never)

    // Forecasted revenue for day0 = $5,600 → predictedOrders = 5600/28 = 200
    vi.mocked(prisma.forecastDailyRevenue.findMany).mockResolvedValue([
      {
        storeId: "s1",
        forecastDate: day0,
        predictedRevenue: 5600,
        generatedAt: new Date("2026-05-08T01:00:00Z"),
      },
    ] as never)

    const result = await getLaborStaffingForecast({
      storeId: "s1",
      horizonDays: 1,
      asOf,
    })
    if (!result || !result.ok) throw new Error("expected ok")
    expect(result.data.meanAvgTicket).toBeCloseTo(28, 5)
    expect(result.data.days).toHaveLength(1)
    const day = result.data.days[0]
    expect(day.predictedOrders).toBeCloseTo(200, 5)

    // Hour 12 carries 100% of the orders → 200 orders → ceil(200/12) = 17,
    // bounded below by MIN_STAFF (which is well below 17 anyway).
    const hour12 = day.hours.find((h) => h.hour === 12)!
    expect(hour12.recommendedStaff).toBe(Math.ceil(200 / COVERS_PER_STAFF_HOUR))

    // Hours with no historical orders → recommendedStaff = 0 (closed)
    const hour3 = day.hours.find((h) => h.hour === 3)!
    expect(hour3.recommendedStaff).toBe(0)

    expect(MIN_STAFF).toBeGreaterThanOrEqual(2)
  })

  it("respects the MIN_STAFF floor on light hours that historically had a few orders", async () => {
    vi.mocked(getServerSession).mockResolvedValue(sessionWith() as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([
      { id: "s1", name: "S1", accountId: "acct-A", isActive: true },
    ] as never)
    const asOf = new Date("2026-05-08T12:00:00Z")
    const day0 = new Date("2026-05-08T00:00:00Z")

    vi.mocked(prisma.otterDailySummary.groupBy).mockResolvedValue([
      {
        date: new Date("2026-05-01"),
        _sum: { fpNetSales: 2800, tpNetSales: 0, fpOrderCount: 100, tpOrderCount: 0 },
      },
    ] as never)
    // Two hours: 11 with 80 orders, 12 with 5 orders — share for 12 is small
    vi.mocked(prisma.otterHourlySummary.findMany).mockResolvedValue([
      { date: new Date("2026-04-03T00:00:00Z"), hour: 11, orderCount: 80 },
      { date: new Date("2026-04-03T00:00:00Z"), hour: 12, orderCount: 5 },
    ] as never)
    vi.mocked(prisma.forecastDailyRevenue.findMany).mockResolvedValue([
      {
        storeId: "s1",
        forecastDate: day0,
        predictedRevenue: 280,
        generatedAt: new Date("2026-05-08T01:00:00Z"),
      },
    ] as never)
    // predictedOrders = 280/28 = 10. Hour-12 share = 5/85 ≈ 0.059 → ~0.59
    // orders → ceil(0.59/12) = 1, then floor MIN_STAFF kicks in.
    const result = await getLaborStaffingForecast({
      storeId: "s1",
      horizonDays: 1,
      asOf,
    })
    if (!result || !result.ok) throw new Error("expected ok")
    const hour12 = result.data.days[0].hours.find((h) => h.hour === 12)!
    expect(hour12.recommendedStaff).toBe(MIN_STAFF)
  })

  it("uses latest hourly ML rows when present", async () => {
    vi.mocked(getServerSession).mockResolvedValue(sessionWith() as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([
      { id: "s1", name: "S1", accountId: "acct-A", isActive: true },
    ] as never)
    const asOf = new Date("2026-05-08T12:00:00Z")
    const day0 = new Date("2026-05-08T00:00:00Z")

    vi.mocked(prisma.forecastHourlyOrders.findMany).mockResolvedValue([
      {
        storeId: "s1",
        forecastDate: day0,
        hourBucket: 12,
        predictedOrders: 20,
        p10: 15,
        p90: 25,
        generatedAt: new Date("2026-05-08T01:00:00Z"),
      },
      {
        storeId: "s1",
        forecastDate: day0,
        hourBucket: 12,
        predictedOrders: 30,
        p10: 20,
        p90: 40,
        generatedAt: new Date("2026-05-08T02:00:00Z"),
      },
      {
        storeId: "s1",
        forecastDate: day0,
        hourBucket: 13,
        predictedOrders: 12,
        p10: 8,
        p90: 16,
        generatedAt: new Date("2026-05-08T02:00:00Z"),
      },
    ] as never)
    vi.mocked(prisma.harriDailyLabor.findMany).mockResolvedValue([
      { date: day0, actualCost: null, forecastCost: 210 },
    ] as never)

    const result = await getLaborStaffingForecast({ storeId: "s1", horizonDays: 1, asOf })
    if (!result || !result.ok) throw new Error("expected ok")
    expect(result.data.forecastSource).toBe("ml")
    expect(result.data.generatedAt).toEqual(new Date("2026-05-08T02:00:00Z"))
    expect(result.data.days[0].predictedOrders).toBe(42)
    expect(result.data.days[0].scheduledLaborCost).toBe(210)
    expect(result.data.days[0].expectedLaborCostPerOrder).toBe(5)
    const hour12 = result.data.days[0].hours[12]
    expect(hour12.predictedOrders).toBe(30)
    expect(hour12.p10).toBe(20)
    expect(hour12.p90).toBe(40)
    expect(hour12.source).toBe("ml")
    expect(hour12.recommendedStaff).toBe(Math.ceil(30 / COVERS_PER_STAFF_HOUR))
  })

  it("staffs nobody in an hour the nightly says has no orders, whatever that weekday usually does", async () => {
    vi.mocked(getServerSession).mockResolvedValue(sessionWith() as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([
      { id: "s1", name: "S1", accountId: "acct-A", isActive: true },
    ] as never)
    const asOf = new Date("2026-12-31T12:00:00Z")
    const day0 = new Date("2026-12-31T00:00:00Z")
    vi.mocked(prisma.otterHourlySummary.findMany).mockResolvedValue(
      [12, 20].map((hour) => ({ storeId: "s1", date: new Date("2026-12-24T00:00:00Z"), hour, orderCount: 20, netSales: 200 })) as never,
    )
    vi.mocked(prisma.forecastHourlyOrders.findMany).mockResolvedValue(
      [[12, 20], [20, 0]].map(([hourBucket, predictedOrders]) => ({
        storeId: "s1", forecastDate: day0, hourBucket, predictedOrders, p10: null, p90: null, generatedAt: day0,
      })) as never,
    )
    const result = await getLaborStaffingForecast({ storeId: "s1", horizonDays: 1, asOf })
    if (!result || !result.ok) throw new Error("expected ok")
    expect(result.data.days[0].hours[12].recommendedStaff).toBeGreaterThan(0)
    expect(result.data.days[0].hours[20].recommendedStaff).toBe(0)
  })

  it("surfaces weather and event demand drivers from stored signals", async () => {
    vi.mocked(getServerSession).mockResolvedValue(sessionWith() as never)
    vi.mocked(prisma.store.findMany).mockResolvedValue([
      { id: "s1", name: "S1", accountId: "acct-A", isActive: true },
    ] as never)
    const asOf = new Date("2026-05-08T12:00:00Z")
    const day0 = new Date("2026-05-08T00:00:00Z")

    vi.mocked(prisma.forecastHourlyOrders.findMany).mockResolvedValue([
      {
        storeId: "s1",
        forecastDate: day0,
        hourBucket: 12,
        predictedOrders: 24,
        p10: 20,
        p90: 30,
        generatedAt: new Date("2026-05-08T02:00:00Z"),
      },
    ] as never)
    vi.mocked(prisma.storeWeatherSignal.findMany).mockResolvedValue([
      {
        date: day0,
        hour: 12,
        precipitationMm: 7,
        precipitationProbabilityPct: 90,
        temperatureC: 18,
        apparentTemperatureC: 18,
        windSpeedKph: 8,
        weatherCode: 61,
      },
    ] as never)
    vi.mocked(prisma.$queryRaw).mockResolvedValue([
      {
        date: day0,
        hospitalityImpact: 3.5,
        hospitalitySpend: 6000,
        attendance: 7000,
        eventCount: 2,
        sportsCount: 1,
        concertsCount: 0,
        festivalsCount: 0,
        performingArtsCount: 0,
        communityCount: 0,
        conferencesCount: 0,
        exposCount: 0,
        topEventTitle: "Dodgers Game",
        topEventCategory: "sports",
        topEventRank: 72,
        topEventLocalRank: 88,
        topEventAttendance: 52000,
        topEventDistanceMiles: 4.2,
        majorEventCount: 1,
        highLocalRankEventCount: 1,
      },
    ] as never)

    const result = await getLaborStaffingForecast({ storeId: "s1", horizonDays: 1, asOf })
    if (!result || !result.ok) throw new Error("expected ok")
    expect(result.data.days[0].drivers.map((d) => d.label)).toContain("heavy rain")
    expect(result.data.days[0].drivers.map((d) => d.label)).toContain("Dodgers Game nearby")
    expect(result.data.days[0].hours[12].drivers[0].label).toBe("heavy rain")
  })
})
