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

/** The instant this count week began. */
export function countWeekStart(now: Date): Date {
  // The day it still "is" at the store: before 4 am counts as the day before.
  const day = businessDay(new Date(now.getTime() - TURNOVER_MIN * 60_000))
  const sinceMonday = (weekdayOf(day) + 6) % 7
  return laInstant(addDays(day, -sinceMonday), TURNOVER_MIN)
}
