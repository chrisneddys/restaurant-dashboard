import { describe, expect, it } from "vitest"
import { shortDay, weekdayDay } from "@/lib/counter/when"

describe("days as words", () => {
  it("keeps a bill's date, which the database hands over as midnight UTC, on its own day", () => {
    expect(shortDay(new Date("2026-12-21T00:00:00.000Z"))).toBe("Dec 21")
    expect(weekdayDay(new Date("2026-12-21T00:00:00.000Z"))).toBe("Mon Dec 21")
  })
  it("reads an instant in the stores' time, not UTC", () => {
    expect(shortDay(new Date("2026-12-22T02:30:00.000Z"))).toBe("Dec 21")
  })
})
