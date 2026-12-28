import { describe, expect, it } from "vitest"
import { cadenceText, shortDay, weekdayDay } from "@/lib/counter/when"

describe("days as words", () => {
  it("keeps a bill's date, which the database hands over as midnight UTC, on its own day", () => {
    expect(shortDay(new Date("2026-12-21T00:00:00.000Z"))).toBe("Dec 21")
    expect(weekdayDay(new Date("2026-12-21T00:00:00.000Z"))).toBe("Mon Dec 21")
  })
  it("reads an instant in the stores' time, not UTC", () => {
    expect(shortDay(new Date("2026-12-22T02:30:00.000Z"))).toBe("Dec 21")
  })
})

describe("cadenceText", () => {
  it.each([[null, "one delivery"], [1, "daily"], [3, "every 3 days"], [2.96, "every 3 days"], [3.5, "every 3.5 days"]])("%s", (days, words) => {
    expect(cadenceText(days)).toBe(words)
  })
})
