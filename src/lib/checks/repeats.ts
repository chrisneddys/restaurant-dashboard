import { addDays, weekdayOf } from "./time"

/**
 * When a repeating task is on a check's list. A repeating task is a rule, not
 * a row per day: every reader (the crew list, the counts, auto-close) asks
 * `isDue` for its day. No server imports: the owner's pages load this file.
 */

export type RepeatDays = {
  /** 0 = Sunday. Empty for a monthly one. */
  weekdays: number[]
  /** 1 to 31, for a monthly one. In a shorter month it falls on the last day. */
  monthDay: number | null
}

export type RepeatRule = RepeatDays & {
  /** The first check day it can be on. */
  startsOn: string
  /** The first check day it is no longer on, once stopped. */
  endsOn: string | null
}

const lastOfMonth = (day: string) => {
  const [y, m] = day.split("-").map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

export function isDue(r: RepeatRule, day: string): boolean {
  if (day < r.startsOn || (r.endsOn !== null && day >= r.endsOn)) return false
  if (r.monthDay !== null) return Number(day.slice(8)) === Math.min(r.monthDay, lastOfMonth(day))
  return r.weekdays.includes(weekdayOf(day))
}

/** The next check day it is on, from `from` on. Null when it has none. */
export function nextDue(r: RepeatRule, from: string): string | null {
  for (let i = 0, d = from; i < 62; i++, d = addDays(d, 1)) if (isDue(r, d)) return d
  return null
}

/** Monday first, with each day's number (Sunday = 0). */
export const REPEAT_WEEK: ReadonlyArray<readonly [string, number]> = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]]

export function ordinal(n: number): string {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")
  return `${n}${tail}`
}

/** "Every Tue and Fri", "Every day", "Monthly on the 1st". */
export function repeatWords(r: RepeatDays): string {
  if (r.monthDay !== null) return r.monthDay === 31 ? "Monthly on the last day" : `Monthly on the ${ordinal(r.monthDay)}`
  if (r.weekdays.length === 7) return "Every day"
  const names = REPEAT_WEEK.filter(([, d]) => r.weekdays.includes(d)).map(([n]) => n)
  return `Every ${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "")}`
}
