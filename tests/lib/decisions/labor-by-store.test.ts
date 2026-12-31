import { describe, expect, it } from "vitest"
import { combineLanes, computeLaborLane } from "@/lib/decisions/labor-lane"
import { buildHourlyCoverage, combineHourlyCoverage, OPERATING_HOURS } from "@/lib/decisions/hourly-coverage"
import { computeVitals, type VitalsDay } from "@/lib/decisions/vitals"
import { answeredBy } from "@/lib/decisions/decided"

const store = (name: string, revenue: number, scheduledHours: number, targetSplh: number | null = 100) => ({
  name, revenue, lane: computeLaborLane({ forecastRevenue: revenue, scheduledHours, targetSplh, unfilledSlots: 0 }),
})
const dayOf = (stores: ReturnType<typeof store>[]): VitalsDay => ({
  predictedRevenue: stores.reduce((t, s) => t + s.revenue, 0), p10: null, p90: null, pctVsTrailing: null, labor: combineLanes(stores),
})

describe("hours added up store by store (#493)", () => {
  it("leaves a store with no schedule out of both sides, and names it", () => {
    const lane = combineLanes([store("Hollywood", 5000, 50), store("Glendale", 3000, 0)])
    expect(lane).toMatchObject({ scheduledHours: 50, neededHours: 50, gapHours: 0, status: "level", unposted: ["Glendale"] })
    expect(lane.counted).toEqual({ hoursRevenue: 5000, neededRevenue: 5000 })
  })

  it("adds the stores up when every one has posted", () => {
    expect(combineLanes([store("A", 5000, 40), store("B", 3000, 30)])).toMatchObject({ scheduledHours: 70, neededHours: 80, gapHours: -10, status: "short", unposted: [] })
  })

  it("says no schedule when no store has one, and nothing about a closed store", () => {
    expect(combineLanes([store("A", 5000, 0), store("B", 3000, 0)])).toMatchObject({ status: "unscheduled", gapHours: null })
    expect(combineLanes([store("A", 5000, 50), store("B", 0, 0)]).unposted).toEqual([])
    expect(combineLanes([store("A", 5000, 50), store("New", 0, 40)])).toMatchObject({ scheduledHours: 50, unposted: [], unforecast: ["New"] })
    expect(combineLanes([])).toMatchObject({ status: "unknown", scheduledHours: 0 })
  })

  it("keeps a store too new to judge out of the gap but in the hours", () => {
    const lane = combineLanes([store("A", 5000, 50), store("New", 2000, 40, null)])
    expect(lane).toMatchObject({ scheduledHours: 90, neededHours: 50, gapHours: 0, status: "level" })
    expect(lane.counted).toEqual({ hoursRevenue: 7000, neededRevenue: 5000 })
  })

  it("reads the week's rate over the sales its hours are for", () => {
    const v = computeVitals({ days: Array.from({ length: 7 }, () => dayOf([store("Hollywood", 5000, 50), store("Glendale", 3000, 0)])), scorecard: null })
    expect(v.laborGap).toMatchObject({ hours: 0, status: "level", shortDays: 0, unscheduledDays: 0 })
    expect(v.splh).toEqual({ actual: 100, target: 100, status: "level" })
    expect(v.weekForecast.total).toBe(56000)
  })

  it("leaves one store's days with no schedule out of its rate too", () => {
    const day = (h: number): VitalsDay => ({ predictedRevenue: 5000, p10: null, p90: null, pctVsTrailing: null, labor: store("A", 5000, h).lane })
    expect(computeVitals({ days: [day(50), day(50), day(0)], scorecard: null }).splh).toEqual({ actual: 100, target: 100, status: "level" })
    expect(computeVitals({ days: [day(0)], scorecard: null }).splh).toEqual({ actual: null, target: null, status: "unknown" })
  })

  it("adds hourly cover up over the stores given, and finds the short stretch again", () => {
    const cover = (orders: number, staffed: number) => buildHourlyCoverage(OPERATING_HOURS.map((hour) => ({ hour, predictedOrders: hour === 18 || hour === 19 ? orders : 0, forecast: true, staffedHours: staffed })), 10)
    const both = combineHourlyCoverage([cover(40, 2), cover(20, 3)])
    expect(both.hours.find((h) => h.hour === 18)).toMatchObject({ predictedOrders: 60, staffedHours: 5, neededHours: 6, gapHours: -1, isShort: true })
    expect(both.worstStretch).toEqual({ startHour: 18, endHour: 20, shortHours: 2 })
    expect(combineHourlyCoverage([]).worstStretch).toBeNull()
  })
})

describe("answeredBy", () => {
  const now = new Date("2026-12-31T15:00:00Z")
  const said = (opportunityType: string, opportunityTitle: string, daysAgo: number) => ({ storeId: "s1", opportunityType, opportunityTitle, decidedAt: new Date(now.getTime() - daysAgo * 86_400_000) })
  const risk = (storeId: string, title: string, opportunityType: "food_cost_risk" | "reprice" = "food_cost_risk") => ({ storeId, opportunityType, title })

  it("keeps an answered risk away for a week though its percentage moves", () => {
    const done = answeredBy([said("food_cost_risk", "7-day food cost trending 33.2%", 1)], now)
    expect(done(risk("s1", "7-day food cost trending 33.1%"))).toBe(true)
    expect(done(risk("s2", "7-day food cost trending 33.1%"))).toBe(false)
    expect(answeredBy([said("food_cost_risk", "7-day food cost trending 33.2%", 8)], now)(risk("s1", "7-day food cost trending 33.1%"))).toBe(false)
  })
  it("matches everything else on its exact title", () => {
    const done = answeredBy([said("reprice", "Raise price on Fries by $0.25", 1)], now)
    expect(done(risk("s1", "Raise price on Fries by $0.25", "reprice"))).toBe(true)
    expect(done(risk("s1", "Raise price on Coke by $0.25", "reprice"))).toBe(false)
  })
})
