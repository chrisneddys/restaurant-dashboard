import { describe, expect, it } from "vitest"
import { lastSevenSold, pctVsLastWeek } from "@/lib/decisions/bucket-volume"

const dayKeys = ["2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-22"]
const week = (storeId: string, net: number) => dayKeys.map((date) => ({ storeId, date, net }))

describe("lastSevenSold", () => {
  it("adds up only the stores the forecast covers", () => {
    const rows = [...week("hollywood", 100), ...week("glendale", 900)]
    expect(lastSevenSold({ rows, forecastStoreIds: ["hollywood"], dayKeys })).toEqual(Array(7).fill(100))
  })

  it("is null when a day is missing, rather than a short week", () => {
    expect(lastSevenSold({ rows: week("hollywood", 100).slice(1), forecastStoreIds: ["hollywood"], dayKeys })).toBeNull()
    expect(lastSevenSold({ rows: [], forecastStoreIds: [], dayKeys })).toBeNull()
  })
})

describe("pctVsLastWeek", () => {
  it("compares with the same weekday, and has no answer without one", () => {
    expect(pctVsLastWeek(110, 100)).toBeCloseTo(0.1)
    expect(pctVsLastWeek(110, 0)).toBeNull()
    expect(pctVsLastWeek(110, null)).toBeNull()
  })
})
