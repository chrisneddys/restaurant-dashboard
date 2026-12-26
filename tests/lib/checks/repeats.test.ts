import { describe, expect, it } from "vitest"
import { isDue, nextDue, repeatWords, type RepeatRule } from "@/lib/checks/repeats"

const rule = (over: Partial<RepeatRule>): RepeatRule => ({ weekdays: [], monthDay: null, startsOn: "2026-12-26", endsOn: null, ...over })

describe("the days a repeating task is on the list", () => {
  it("is on its weekdays only, from its first day until it is stopped", () => {
    const r = rule({ weekdays: [2, 5], endsOn: "2027-01-05" })
    const days = ["2026-12-25", "2026-12-26", "2026-12-29", "2026-12-30", "2027-01-01", "2027-01-05", "2027-01-08"]
    // 12/25 is a Friday before it starts; 1/5 is a Tuesday on the day it stops.
    expect(days.filter((d) => isDue(r, d))).toEqual(["2026-12-29", "2027-01-01"])
  })
  it("falls on the last day of a month too short for its date", () => {
    const r = rule({ monthDay: 31 })
    expect(["2026-12-30", "2026-12-31", "2027-02-27", "2027-02-28", "2028-02-28", "2028-02-29", "2027-04-30"].filter((d) => isDue(r, d))).toEqual([
      "2026-12-31", "2027-02-28", "2028-02-29", "2027-04-30",
    ])
  })
  it("says the next day it is on", () => {
    expect(nextDue(rule({ weekdays: [6] }), "2026-12-26")).toBe("2026-12-26")
    expect(nextDue(rule({ monthDay: 25 }), "2026-12-26")).toBe("2027-01-25")
    expect(nextDue(rule({}), "2026-12-26")).toBeNull()
  })
  it("says how often in words", () => {
    expect(repeatWords({ weekdays: [5, 2, 0], monthDay: null })).toBe("Every Tue, Fri and Sun")
    expect(repeatWords({ weekdays: [0, 1, 2, 3, 4, 5, 6], monthDay: null })).toBe("Every day")
    expect(repeatWords({ weekdays: [], monthDay: 22 })).toBe("Monthly on the 22nd")
    expect(repeatWords({ weekdays: [], monthDay: 12 })).toBe("Monthly on the 12th")
    expect(repeatWords({ weekdays: [], monthDay: 31 })).toBe("Monthly on the last day")
  })
})
