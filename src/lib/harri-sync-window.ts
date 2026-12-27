/**
 * How far back the scheduled labor sync looks when nothing is behind (#448).
 *
 * Someone fixes a missed clock-out days after the shift. The hours by position
 * are pulled for whole weeks and picked the fix up, but the day's cost only
 * for the last 3 days, so labor cost stayed too low next to the right hours.
 * So the days start on the Monday of the week the 3 days touch, and on
 * `wholeLastWeek` runs on the Monday before it.
 */
export function harriEditStart(defaultStart: Date, wholeLastWeek: boolean): Date {
  const start = new Date(defaultStart)
  const sinceMonday = (start.getUTCDay() + 6) % 7
  start.setUTCDate(start.getUTCDate() - sinceMonday - (wholeLastWeek ? 7 : 0))
  return start
}

/** The hour of the day in LA, 0 to 23. */
export function laHour(at: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" }).format(at))
}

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
