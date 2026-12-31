/**
 * "This store has stopped selling it": an item whose orders went from every
 * day to almost none and stayed there. Read by the missing-bill reminder: no
 * bill for something the store paused is not a bill to chase (#582).
 *
 * Judged on the item's own days, never on a calendar: the days a store sold
 * normally are the only ones looked at, so a closed day or a night whose
 * orders never came in cannot look like a pause.
 */

/** Days of orders it takes: the longest a missing bill is asked for, a normal fortnight before it, and one over. */
export const STOPPED_LOOKBACK_DAYS = 45
/** Quiet days in a row before it counts as stopped. */
const QUIET_DAYS = 3
/** Of a normal day's use: at or under this is a stray order or two. */
const ALMOST_NONE = 0.15
/** The days before the quiet ones that have to show it was sold most days. */
const BEFORE_DAYS = 14
const SOLD_BEFORE = 10
/** Of a normal day at the store: under this, the day's orders are not all there. */
const FULL_DAY = 0.5

const typical = (days: readonly number[], at: number) => {
  const sold = days.filter((v) => v > 0).sort((a, b) => a - b)
  return sold.length === 0 ? 0 : sold[Math.min(sold.length - 1, Math.floor(sold.length * at))]
}

/**
 * `item` is what each finished day's orders used, `store` what the store sold
 * in all that day. Both oldest first and the same length.
 */
export function hasStoppedSelling(item: readonly number[], store: readonly number[]): boolean {
  const usualStore = typical(store, 0.5)
  const days = item.filter((_, i) => (store[i] ?? 0) >= usualStore * FULL_DAY && (store[i] ?? 0) > 0)
  const line = typical(days, 0.75) * ALMOST_NONE
  if (line === 0) return false
  let quiet = 0
  while (quiet < days.length && days[days.length - 1 - quiet] <= line) quiet++
  if (quiet < QUIET_DAYS) return false
  const before = days.slice(0, days.length - quiet).slice(-BEFORE_DAYS)
  return before.length === BEFORE_DAYS && before.filter((v) => v > line).length >= SOLD_BEFORE
}
