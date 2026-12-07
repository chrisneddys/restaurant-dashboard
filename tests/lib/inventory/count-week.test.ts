import { describe, expect, it } from "vitest"
import { countWeekStart } from "@/lib/inventory/count-week"

/**
 * The count week: Monday to Sunday at the restaurant (Los Angeles), turning
 * over at 4:00 am Monday so a count finished after Sunday's 2:00 am close
 * still belongs to the week it counted.
 */
describe("countWeekStart", () => {
  // December 2026: Monday the 7th. Los Angeles is UTC-8.
  const monday4am = new Date("2026-12-07T12:00:00Z")

  it("is 4:00 am on the Monday of the week", () => {
    expect(countWeekStart(new Date("2026-12-09T20:00:00Z"))).toEqual(monday4am) // Wed noon
    expect(countWeekStart(new Date("2026-12-07T12:00:00Z"))).toEqual(monday4am) // Mon 4:00 am exactly
    expect(countWeekStart(new Date("2026-12-14T03:00:00Z"))).toEqual(monday4am) // Sun 7 pm
  })

  it("keeps the small hours of Monday in the week before", () => {
    // Mon 14 Dec, 1:30 am: Sunday night's count, still last week.
    expect(countWeekStart(new Date("2026-12-14T09:30:00Z"))).toEqual(monday4am)
    // Mon 14 Dec, 4:00 am: the new week.
    expect(countWeekStart(new Date("2026-12-14T12:00:00Z"))).toEqual(new Date("2026-12-14T12:00:00Z"))
  })

  it("follows daylight saving", () => {
    // July: Los Angeles is UTC-7. Monday 6 July 2026, 4:00 am is 11:00 UTC.
    expect(countWeekStart(new Date("2026-07-08T18:00:00Z"))).toEqual(new Date("2026-07-06T11:00:00Z"))
  })
})
