/**
 * Days left, in words and as a share of the bar: To order and the one-item
 * page say it the same way. Its own small module so the one-item page does
 * not carry the whole of `inventory-home.ts` to say it.
 *
 * Client-safe: arithmetic only.
 */

/** "Out now", "3 days left". Empty when the days cannot be read. */
export function daysLeftSay(days: number | null): string {
  if (days === null) return ""
  if (days < 1) return "Out now"
  const n = Math.floor(days)
  return n >= 60 ? "60+ days left" : `${n} ${n === 1 ? "day" : "days"} left`
}

/** The shelf against the forecast: "about 3 days left", "under a day left". `more` when it outlasts the forecast. */
export const coverSay = (days: number, more: boolean): string =>
  days > 0 && days < 1 ? "under a day left" : days <= 0 ? daysLeftSay(days) : `about ${daysLeftSay(days)}${more ? " or more" : ""}`

/** How full the days-left bar is: two weeks or more fills it. */
export const daysLeftShare = (days: number | null) => (days === null ? 0 : Math.max(0, Math.min(1, days / 14)))
