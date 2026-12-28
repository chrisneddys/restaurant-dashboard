import { clockLabel, dayLabel } from "@/lib/checks/time"
import { businessDay } from "@/lib/counter/business-date"

/**
 * Days and times as words, once: "Mon Dec 7", "Dec 7", "Dec 7 to Dec 13",
 * "9:41 am", "6 pm". A calendar day is a "YYYY-MM-DD" string and an instant is
 * a Date; an instant is always read in the stores' time zone, never the
 * server's or the phone's.
 */

const short = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" })
const at = (day: string) => new Date(`${day}T12:00:00Z`)

/**
 * The calendar day of an instant or a day already. A bill's date comes from the
 * database as midnight UTC exactly: that is a day, not 4 pm the day before.
 */
const dayOf = (d: Date | string): string =>
  typeof d === "string" ? d.slice(0, 10) : d.getTime() % 86_400_000 === 0 ? d.toISOString().slice(0, 10) : businessDay(d)

/** "Dec 7". A string, or a Date at midnight UTC, is a calendar day; any other Date is an instant at the stores. */
export const shortDay = (d: Date | string): string => short.format(at(dayOf(d)))

/** "Mon Dec 7". */
export const weekdayDay = (d: Date | string): string => dayLabel(dayOf(d))

/** "Dec 7 to Dec 13", or "Dec 7" for one day. */
export function dayRange(from: Date | string, to: Date | string): string {
  const [a, b] = [dayOf(from), dayOf(to)]
  return a === b ? shortDay(a) : `${shortDay(a)} to ${shortDay(b)}`
}

/** "9:41 am" at the stores. */
export const clock = clockLabel

/** "6 pm", "noon", "midnight" for an hour of the day, 0 to 23. */
export function hourWord(hour: number): string {
  const h = ((hour % 24) + 24) % 24
  if (h === 0) return "midnight"
  if (h === 12) return "noon"
  return `${h % 12} ${h < 12 ? "am" : "pm"}`
}

/** How often a vendor delivers: "daily", "every 3 days", "every 3.5 days". */
export function cadenceText(days: number | null): string {
  if (days === null) return "one delivery"
  if (days < 1.5) return "daily"
  return `every ${days.toFixed(1).replace(/\.0$/, "")} days`
}
