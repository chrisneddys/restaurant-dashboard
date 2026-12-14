import { addDays, laInstant, weekdayOf } from "@/lib/checks/time"
import { businessDay } from "@/lib/counter/business-date"

/**
 * One inventory count per store per week. That is the owner's rule
 * (2026-12-06), strict on purpose: once a store's count for the week is
 * finished, nobody, owner or crew, can start another for that store until the
 * next week opens. More count days can be added later by changing this file.
 *
 * The week runs Monday to Sunday in the restaurant's time. It turns over at
 * 4:00 am Monday, not midnight: the stores close at 2:00 am, so a count
 * finished after Sunday's close still belongs to the week it counted.
 */
const TURNOVER_MIN = 4 * 60

export { WEEK_DONE } from "@/lib/inventory/count-week-text"

/** The day it still "is" at the store ("YYYY-MM-DD"): before 4 am counts as the day before. */
export function countDay(at: Date): string {
  return businessDay(new Date(at.getTime() - TURNOVER_MIN * 60_000))
}

/** The instant this count week began. */
export function countWeekStart(now: Date): Date {
  const day = countDay(now)
  const sinceMonday = (weekdayOf(day) + 6) % 7
  return laInstant(addDays(day, -sinceMonday), TURNOVER_MIN)
}

/** The instant the count week holding `at` ends, which is when the next one begins. */
export function countWeekEnd(at: Date): Date {
  const day = countDay(at)
  const sinceMonday = (weekdayOf(day) + 6) % 7
  return laInstant(addDays(day, 7 - sinceMonday), TURNOVER_MIN)
}
