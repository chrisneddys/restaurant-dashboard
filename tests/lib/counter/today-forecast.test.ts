import { describe, expect, it } from "vitest"
import {
  storeToday,
  updateHourRows,
  updateRevenueRow,
  withOrdersSoFar,
  type TodaySoFar,
} from "@/lib/counter/today-forecast"

// Ten orders an hour from 11 am to 9 pm: 100 on the day.
const MORNING = new Map(Array.from({ length: 10 }, (_, i) => [i + 11, 10]))
const came = (perHour: number, from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => ({ hour: from + i, orderCount: perHour, netSales: perHour * 20 }))

const day = new Date("2026-12-10T00:00:00.000Z")
const row = {
  storeId: "s1",
  forecastDate: day,
  predictedRevenue: 2000,
  p10: 1600,
  p90: 2400,
  reconciledRevenue: null,
  reconciledP10: null,
  reconciledP90: null,
  reconciledAt: null,
}
const soFar = (store: ReturnType<typeof storeToday>): TodaySoFar => ({
  day: "2026-12-10",
  at: new Date("2026-12-11T00:00:00.000Z"),
  byStore: new Map(store ? [["s1", store]] : []),
})

describe("storeToday", () => {
  it("leaves the morning figure alone on a day that is going as expected", () => {
    const s = storeToday({ morning: MORNING, soFar: came(10, 11, 16), now: 16 })!
    expect(s.left).toBeCloseTo(0.5)
    expect(s.factor).toBeCloseTo(1)
    expect(updateRevenueRow(row, soFar(s)).predictedRevenue).toBeCloseTo(2000)
    expect(s.orders.reduce((a, b) => a + b, 0)).toBeCloseTo(100)
  })

  it("keeps what is sold and moves the rest part of the way", () => {
    // Twice the orders by 4 pm: the hours left rise by (150 + 100) / (150 + 50).
    const s = storeToday({ morning: MORNING, soFar: came(20, 11, 16), now: 16 })!
    expect(s.factor).toBeCloseTo(1.25)
    expect(s.sold).toBe(2000)
    expect(updateRevenueRow(row, soFar(s)).predictedRevenue).toBeCloseTo(2000 + 1000 * 1.25)
    expect(s.orders[12]).toBe(20)
    expect(s.orders[18]).toBeCloseTo(12.5)
  })

  it("judges the pace from 5 am, not by last night's trade", () => {
    // The store was closed the night before, so the 20 orders forecast before 2 am never came.
    const morning = new Map([...MORNING, [0, 10], [1, 10]])
    const s = storeToday({ morning, soFar: came(10, 11, 16), now: 16 })!
    expect(s.factor).toBeCloseTo(1)
    expect(s.left).toBeCloseTo(50 / 120)
  })

  it("counts the hour the sync fell in by the part that has passed", () => {
    const s = storeToday({ morning: MORNING, soFar: [...came(10, 11, 15), { hour: 15, orderCount: 5, netSales: 100 }], now: 15.5 })!
    expect(s.factor).toBeCloseTo(1)
    expect(s.orders[15]).toBeCloseTo(10)
  })

  it("stands on the morning figure when there is nothing to go by", () => {
    expect(storeToday({ morning: MORNING, soFar: [], now: 16 })).toBeNull()
    expect(storeToday({ morning: MORNING, soFar: came(3, 0, 1), now: 11.2 })).toBeNull()
    expect(storeToday({ morning: new Map(), soFar: came(10, 11, 16), now: 16 })).toBeNull()
    expect(storeToday({ morning: new Map([[12, 0]]), soFar: came(10, 11, 16), now: 16 })).toBeNull()
  })

  it("takes a store that stopped selling as shut for the day", () => {
    const early = storeToday({ morning: MORNING, soFar: came(10, 11, 18), now: 19.1 })!
    expect(early.shut).toBe(true)
    const r = updateRevenueRow(row, soFar(early))
    expect([r.predictedRevenue, r.p10, r.p90]).toEqual([1400, 1400, 1400])
    expect(early.orders[20]).toBe(0)
    // Last night's late orders are not today's: a slow start is not a closed store.
    expect(storeToday({ morning: MORNING, soFar: came(6, 0, 2), now: 12.1 })).toBeNull()
    // Half an hour of quiet is not that.
    expect(storeToday({ morning: MORNING, soFar: came(10, 11, 18), now: 18.5 })!.shut).toBe(false)
  })
})

describe("the rows", () => {
  const s = storeToday({ morning: MORNING, soFar: came(10, 11, 16), now: 16 })

  it("narrows the range as the day goes, never below what is sold", () => {
    const r = updateRevenueRow(row, soFar(s))
    expect(r.p10).toBeCloseTo(2000 - 400 * Math.SQRT1_2)
    expect(r.p90).toBeCloseTo(2000 + 400 * Math.SQRT1_2)
    expect(updateRevenueRow({ ...row, p10: 0 }, soFar(s)).p10).toBe(1000)
    expect(r.updated).toEqual({ at: "2026-12-11T00:00:00.000Z", morning: 2000, shut: 0 })
  })

  it("moves today only, that store only, and never a day marked closed", () => {
    const tomorrow = { ...row, forecastDate: new Date("2026-12-11T00:00:00.000Z") }
    expect(updateRevenueRow(tomorrow, soFar(s))).toBe(tomorrow)
    expect(updateRevenueRow({ ...row, storeId: "s2" }, soFar(s)).updated).toBeUndefined()
    expect(updateRevenueRow({ ...row, predictedRevenue: 0 }, soFar(s)).predictedRevenue).toBe(0)
    expect(updateRevenueRow(row, null)).toBe(row)
  })

  it("starts from the figure every page shows, not the model's raw one", () => {
    const adjusted = { ...row, reconciledRevenue: 1000, reconciledP10: 800, reconciledP90: 1200, reconciledAt: new Date() }
    const r = updateRevenueRow(adjusted, soFar(s))
    expect(r.updated?.morning).toBe(1000)
    expect(r.predictedRevenue).toBeCloseTo(1000 + 500)
    expect(r.reconciledRevenue).toBeNull()
  })

  it("moves the hours the same way", () => {
    const hot = storeToday({ morning: MORNING, soFar: came(20, 11, 16), now: 16 })
    const hour = (hourBucket: number) => ({ storeId: "s1", forecastDate: day, hourBucket, predictedOrders: 10, p10: 6, p90: 14 })
    const [past, next] = updateHourRows([hour(12), hour(18)], soFar(hot))
    expect(past).toMatchObject({ predictedOrders: 20, p10: 20, p90: 20 })
    expect(next!.predictedOrders).toBeCloseTo(12.5)
    expect(next!.p90).toBeCloseTo(12.5 + 4 * Math.sqrt(1.25))
  })

  it("keeps the reasons adding up to the figure", () => {
    const why = { base: 1800, groups: [{ label: "Day of week", value: 200 }] }
    const moved = withOrdersSoFar(why, 2250, { at: "", morning: 2000, shut: 0 })!
    expect(moved.base + moved.groups.reduce((a, g) => a + g.value, 0)).toBe(2250)
    expect(withOrdersSoFar(why, 2000, undefined)).toBe(why)
  })
})
