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
 *
 * A WEEK STAYS OPEN UNTIL SOMEONE COUNTS IT (owner, 2026-12-17). The week's
 * count is often done late, on Monday or Tuesday morning (Hollywood, Mon
 * 2026-12-14 10:13 am). Filed by the clock it landed in the new week, left the
 * old one empty and locked the store out of the new one. So a count started
 * between the turnover (Mon 4:00 am) and Wed 4:00 am, at a store with no
 * finished count in the week just ended, is for that week by default; the
 * counter sees which week before the first item and can say "No, this is for
 * this week". From Wednesday 4:00 am on a count is always the current week's.
 * `countTargetWeek` is the one place that decides.
 *
 * A count filed to the week before is stored, with no column of its own, as
 * `countedAt` one minute before that week ended (`FILED_BEFORE_END_MS`), from
 * the moment it opens to after it is finished; `completedAt` keeps the real
 * finish, so "counted late" is `completedAt` after the end of its week. Every
 * figure that slices by `countedAt` then takes a late count as the shelf at
 * the end of its week. The quantities are not adjusted for what was sold or
 * delivered between the turnover and the real count.
 */
const TURNOVER_MIN = 4 * 60
const MIN_MS = 60_000

/** Monday and Tuesday (to Wed 4:00 am): when the week just ended may still be counted. */
const LATE_DAYS = 2

/** A count filed to a week it was not counted in has `countedAt` this long before that week's end. */
export const FILED_BEFORE_END_MS = MIN_MS

export { WEEK_DONE } from "@/lib/inventory/count-week-text"

/** The day it still "is" at the store ("YYYY-MM-DD"): before 4 am counts as the day before. */
export function countDay(at: Date): string {
  return businessDay(new Date(at.getTime() - TURNOVER_MIN * MIN_MS))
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

/** One count week: its Monday ("YYYY-MM-DD"), the Sunday it ends on, and its two instants. */
export type CountWeek = { startDay: string; endDay: string; start: Date; end: Date }

/** The count week that began on `startDay`, a Monday ("YYYY-MM-DD"). */
export function countWeekFrom(startDay: string): CountWeek {
  return {
    startDay,
    endDay: addDays(startDay, 6),
    start: laInstant(startDay, TURNOVER_MIN),
    end: laInstant(addDays(startDay, 7), TURNOVER_MIN),
  }
}

/** The count week holding `at`. */
export function countWeekOf(at: Date): CountWeek {
  const day = countDay(at)
  return countWeekFrom(addDays(day, -((weekdayOf(day) + 6) % 7)))
}

/** Whether `startDay` names a Monday, the only day a count week begins. */
export function isWeekStartDay(startDay: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(startDay) && addDays(startDay, 0) === startDay && weekdayOf(startDay) === 1
}

/** The `countedAt` that files a count to `week` when it was not counted in it: one minute before the week ends. */
export function filedStamp(week: Pick<CountWeek, "end">): Date {
  return new Date(week.end.getTime() - FILED_BEFORE_END_MS)
}

/** Whether `countedAt` is a filing stamp (`filedStamp`) rather than the time of counting. */
export function isFiledStamp(countedAt: Date): boolean {
  return countedAt.getTime() === countWeekEnd(countedAt).getTime() - FILED_BEFORE_END_MS
}

/** Which week a count is for, relative to now. */
export type CountWeekPick = "previous" | "current"

export type CountTarget = CountWeek & {
  week: CountWeekPick
  /** Filed to the week just ended, which was never counted. */
  late: boolean
  /** The `countedAt` to stamp now: the filing stamp for the week before, now for this week. */
  countedAt: Date
  /** The week it would be with no choice made. */
  byDefault: CountWeekPick
  /** Whether the counter may pick the other week. */
  canChoose: boolean
}

/** Mon 4:00 am to Wed 4:00 am: the week just ended may still be counted. */
export function inLateWindow(now: Date): boolean {
  return (weekdayOf(countDay(now)) + 6) % 7 < LATE_DAYS
}

/**
 * THE RULE: which week a count started at `now` is for. Pure.
 *
 * - From Mon 4:00 am to Wed 4:00 am, with no finished count in the week just
 *   ended, the count is for that week by default (`late`), stamped one minute
 *   before it ended.
 * - `choice` picks the other week, but only while there is a choice: inside
 *   that window, the week just ended uncounted, and this week not counted
 *   either (a count already in this week leaves the old week as the only one
 *   open). Otherwise it is ignored.
 * - Any other time the count is this week's, and `countedAt` is now (the
 *   finish then stamps the time of the last item saved).
 */
export function countTargetWeek(
  now: Date,
  o: { previousWeekHasFinishedCount: boolean; currentWeekHasFinishedCount?: boolean; choice?: CountWeekPick | null },
): CountTarget {
  const current = countWeekOf(now)
  const prevOpen = inLateWindow(now) && !o.previousWeekHasFinishedCount
  const byDefault: CountWeekPick = prevOpen ? "previous" : "current"
  const canChoose = prevOpen && !o.currentWeekHasFinishedCount
  const week: CountWeekPick = canChoose && o.choice ? o.choice : byDefault
  if (week === "current") return { ...current, week, late: false, countedAt: now, byDefault, canChoose }
  const previous = countWeekFrom(addDays(current.startDay, -7))
  return { ...previous, week, late: true, countedAt: filedStamp(previous), byDefault, canChoose }
}

/**
 * Which week an open count is filed to, from its `countedAt`: the week before
 * when it carries that week's filing stamp, else this week.
 */
export function filedWeekOf(countedAt: Date, now: Date): CountWeekPick {
  return isFiledStamp(countedAt) && countedAt < countWeekStart(now) ? "previous" : "current"
}

/** What the count screens say about the week, before the first item. Pure, sent to the browser. */
export type CountWeekView = {
  /** The Sunday the count's week ends ("YYYY-MM-DD"). */
  endDay: string
  /** Filed to the week just ended, which was never counted. */
  late: boolean
  /** The week the counter can switch this count to, or null when there is no choice. */
  switchTo: { week: CountWeekPick; endDay: string } | null
}

export function countWeekView(target: CountTarget): CountWeekView {
  const other: CountWeekPick = target.week === "previous" ? "current" : "previous"
  return {
    endDay: target.endDay,
    late: target.late,
    switchTo: target.canChoose ? { week: other, endDay: addDays(target.endDay, other === "previous" ? -7 : 7) } : null,
  }
}

/**
 * Where a finished count goes when an owner moves it to `week`: its real
 * finish when that falls in the week, else one minute before the week ends.
 */
export function movedCountedAt(week: Pick<CountWeek, "start" | "end">, completedAt: Date | null): Date {
  if (completedAt && completedAt >= week.start && completedAt < week.end) return completedAt
  return filedStamp(week)
}

/**
 * The weeks a finished count can be moved to: this week and the three before
 * it, newest first, leaving out any week that already has a finished count
 * (its own week among them). `taken` are the `countedAt` of the store's
 * finished counts.
 */
export function moveCandidates(now: Date, taken: ReadonlyArray<Date>, n = 4): CountWeek[] {
  const current = countWeekOf(now)
  const weeks = Array.from({ length: n }, (_, i) => countWeekFrom(addDays(current.startDay, -7 * i)))
  return weeks.filter((w) => !taken.some((at) => at >= w.start && at < w.end))
}
