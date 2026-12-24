import { describe, expect, it } from "vitest"
import { byDay, unscheduledDays } from "@/lib/checks/closed-days"

describe("unscheduledDays", () => {
  const days = (...d: number[]) => new Set(d.map((n) => `2026-12-${n}`))

  it("offers Christmas when the days around it are staffed", () => {
    expect(unscheduledDays(days(22, 23, 24, 26, 27), "2026-12-24", "2026-12-31")).toEqual(["2026-12-25"])
  })
  it("offers both days of a two-day close", () => {
    expect(unscheduledDays(days(23, 24, 27, 28), "2026-12-24", "2026-12-28")).toEqual(["2026-12-25", "2026-12-26"])
  })
  it("says nothing about a week that is not posted yet, or a store with no schedule", () => {
    expect(unscheduledDays(days(24, 25, 26, 27), "2026-12-24", "2026-12-31")).toEqual([])
    expect(unscheduledDays(new Set(), "2026-12-24", "2026-12-31")).toEqual([])
  })
})

it("byDay puts every store under its day, in date order", () => {
  expect(byDay([
    { day: "2027-01-01", id: "a", name: "A" },
    { day: "2026-12-25", id: "a", name: "A" },
    { day: "2026-12-25", id: "b", name: "B" },
  ])).toEqual([
    { day: "2026-12-25", stores: [{ id: "a", name: "A" }, { id: "b", name: "B" }] },
    { day: "2027-01-01", stores: [{ id: "a", name: "A" }] },
  ])
})
