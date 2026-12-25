import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { withoutClosedDays } from "@/lib/counter/adapters/closed-ahead"
import { onShiftFor } from "@/lib/checks/on-shift"

const d = (day: string) => new Date(`${day}T00:00:00.000Z`)

describe("withoutClosedDays", () => {
  const row = { storeId: "a", forecastDate: d("2026-12-31"), predictedRevenue: 5000, p10: 4000, p90: 6000, reconciledRevenue: null, attribution: { base: 1 }, updated: { morning: 1 }, hourBucket: 12 }

  it("expects nothing on a closed day and keeps the rest of the row", () => {
    const [out] = withoutClosedDays([row], new Set(["a|2026-12-31"]))
    expect(out).toEqual({ storeId: "a", forecastDate: d("2026-12-31"), predictedRevenue: 0, p10: 0, p90: 0, reconciledRevenue: null, attribution: null, hourBucket: 12 })
  })

  it("leaves other stores and other days alone", () => {
    const rows = [row]
    expect(withoutClosedDays(rows, new Set(["b|2026-12-31", "a|2027-01-01"]))[0]).toBe(row)
    expect(withoutClosedDays(rows, new Set())).toBe(rows)
  })
})

describe("onShiftFor", () => {
  const night = { opensAtMin: 22 * 60, dueAtMin: 26 * 60, graceMin: 60, submitFromMin: null, dueByWeekday: [], thanksgivingOff: false, christmasOff: false } as unknown as Parameters<typeof onShiftFor>[3]
  const shift = (name: string, day: string, start: string, end: string, storeId = "a") => ({ storeId, day, name, start: new Date(`${start}:00.000Z`), end: new Date(`${end}:00.000Z`) })

  it("names whoever was scheduled while the check was open, once", () => {
    const shifts = [
      shift("Day", "2026-12-10", "2026-12-10T10:00", "2026-12-10T18:00"),
      shift("Closer", "2026-12-10", "2026-12-10T18:00", "2026-12-11T02:00"),
      shift("Closer", "2026-12-10", "2026-12-10T23:00", "2026-12-11T02:00"),
      shift("Other store", "2026-12-10", "2026-12-10T18:00", "2026-12-11T02:00", "b"),
      shift("Next day", "2026-12-11", "2026-12-11T10:00", "2026-12-11T18:00"),
    ]
    expect(onShiftFor(shifts, "a", "2026-12-10", night)).toEqual(["Closer"])
  })
})
