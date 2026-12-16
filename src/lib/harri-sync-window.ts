/**
 * Where the scheduled Harri labor sync starts, per store (auto-found #353).
 *
 * The sync normally re-pulls the trailing few days (punch edits land late).
 * After an outage longer than that window — the Dec 7–11 expired-login gap —
 * the first green run only re-pulled the last 3 days, and the days before
 * them were never filled. So: when a store's newest stored labor day is older
 * than the normal window, start from the day after it instead, so any outage
 * heals on the next green run. Capped at `maxDays` (inclusive of `endDate`)
 * so one long-dead store can't turn every run into a months-long pull.
 *
 * All dates are @db.Date encodings (UTC midnight of the business day).
 */
export function harriSyncStart(opts: {
  defaultStart: Date
  endDate: Date
  newestStored: Date | null
  maxDays?: number
}): Date {
  const { defaultStart, endDate, newestStored, maxDays = 14 } = opts
  if (!newestStored) return defaultStart
  const dayAfter = new Date(newestStored)
  dayAfter.setUTCDate(dayAfter.getUTCDate() + 1)
  if (dayAfter >= defaultStart) return defaultStart
  const floor = new Date(endDate)
  floor.setUTCDate(floor.getUTCDate() - (maxDays - 1))
  return dayAfter < floor ? floor : dayAfter
}
