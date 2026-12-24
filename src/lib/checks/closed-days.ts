import { addDays } from "./time"

/** How many days either side of a gap may be searched for a scheduled one. */
const NEAR_DAYS = 3

/**
 * The days in `fromDay`..`toDay` a store looks shut: nobody is on the posted
 * schedule, while people are both before and after it, close by.
 *
 * Both sides are needed. A day with nobody after it is usually a week that has
 * not been posted yet, not a day off. It is only ever a question for the
 * owner: a gap in the schedule never closes a store by itself (#517).
 */
export function unscheduledDays(scheduled: ReadonlySet<string>, fromDay: string, toDay: string): string[] {
  const near = (day: string, step: 1 | -1) => {
    for (let i = 1; i <= NEAR_DAYS; i++) if (scheduled.has(addDays(day, i * step))) return true
    return false
  }
  const out: string[] = []
  for (let d = fromDay; d <= toDay; d = addDays(d, 1)) {
    if (!scheduled.has(d) && near(d, -1) && near(d, 1)) out.push(d)
  }
  return out
}

/** How far around a range the schedule has to be read for `unscheduledDays`. */
export const SCHEDULE_MARGIN_DAYS = NEAR_DAYS

export type DayStores = { day: string; stores: Array<{ id: string; name: string }> }

/** One row per day, in date order, with every store it holds for. */
export function byDay(rows: Array<{ day: string; id: string; name: string }>): DayStores[] {
  const out = new Map<string, DayStores>()
  for (const r of rows) {
    const cur = out.get(r.day) ?? { day: r.day, stores: [] }
    cur.stores.push({ id: r.id, name: r.name })
    out.set(r.day, cur)
  }
  return [...out.values()].sort((a, b) => (a.day < b.day ? -1 : 1))
}
