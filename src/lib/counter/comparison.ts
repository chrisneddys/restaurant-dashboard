import type { ElapsedCompare } from "@/lib/counter/elapsed-compare"
import { COMPARISONS, type ComparisonId } from "@/lib/counter/date-range"
import { delta, deltaSign } from "@/lib/counter/format"
import type { Statement } from "@/lib/counter/statement"
import type { DeltaTone } from "@/components/counter"

/**
 * "Against what", once — for every Counter page that prints a change.
 *
 * Extracted from `adapters/overview.ts`, unchanged, at the point the P&L
 * became the second page to print "▲ 4.1% vs the prior period". Two pages
 * comparing the same range to the same window and writing the difference two
 * ways is note 60 in the comparison column: not a formula difference in any
 * one figure, but the same arithmetic given two different denominators, two
 * flat thresholds, or two tones.
 *
 * Three decisions live here and nowhere else:
 *
 * - **The divisor.** `comparisonWindows(r, "weekday")` returns FOUR windows,
 *   each the same length as `r`, and `loadComparisonStatement` sums them. That
 *   sum is four occurrences of MONEY and has to be divided by four before it
 *   can be read against one period; its PERCENTAGES do not, because they are
 *   recomputed from the summed dollars and a ratio of four periods' totals is
 *   already a ratio. Getting that backwards prints a quarter of a percentage.
 *
 *   The divisor is only ever correct because of what it now divides. Callers
 *   used to load `comparisonRange(r, "weekday")` — the contiguous HULL of the
 *   four, `span + 21` days wide — and divide THAT by four, which is right at
 *   span 7 and nowhere else: a single day was read against 22/4 = 5.5 days of
 *   trade. So this number and that loader are one decision in two files; do
 *   not change either alone.
 * - **The absence of a comparison is a reading too.** "no comparison set" is
 *   `is-flat`, never unclassed — `.headline .d` and `.mhead .d` paint
 *   `var(--good)` by default, so an unclassed absence is good news about
 *   nothing.
 * - **The tone is a judgement about the FIGURE, not a reading of the arrow.**
 *   Net sales down is bad; marketplace fees down is a win. A component that
 *   inferred tone from the ▼ could not express the second, so the caller that
 *   knows what the figure means picks it. `comparisonPhrase` is written for
 *   the figures whose direction and sentiment agree, which is what both pages'
 *   head figures are.
 */

export interface ComparisonContext {
  /** The comparison's own rollup, when one was asked for and it loaded. */
  scope: Statement | null
  /** "the prior period" — reads inside a sentence. */
  label: string
  /** "vs prior" — reads inside a chart tooltip. */
  short: string
  /** How many equivalent periods the comparison window holds. See the module note. */
  divisor: number
  on: boolean
  /**
   * Set while the range's last day is still trading or syncing: the full
   * comparison window is no fair base for a part day, so sales are read hour
   * for hour instead, or not at all. See `elapsed-compare.ts`.
   */
  partDay?: PartDay | null
}

export interface PartDay {
  /** Printed where a percentage would be, when there is no fair one. */
  waits: string
  /** The hour-for-hour reading. Null when hourly sales are missing, or for a comparison other than "prev". */
  pair: { label: string; current: number; prior: number; perStore: ElapsedCompare["perStore"] } | null
}

/** The part-day rule for one comparison. Hourly sales are read for the prior period only. */
export function partDayOf(elapsed: ElapsedCompare | null, mode: ComparisonId): PartDay | null {
  if (elapsed === null) return null
  return {
    waits: elapsed.state === "today" ? TODAY_WAITS : "the last day is still loading, so no comparison yet",
    pair:
      mode === "prev" && elapsed.current !== null && elapsed.prior !== null
        ? { label: elapsed.label, current: elapsed.current, prior: elapsed.prior, perStore: elapsed.perStore }
        : null,
  }
}

export const TODAY_WAITS = "today is not over, so no comparison yet"

/**
 * A SALES figure's change: `comparisonPhrase` on a finished range, the
 * hour-for-hour pair while the last day is unfinished. `storeId` reads one
 * store's own pair.
 */
export function salesPhrase(
  now: number,
  cmp: ComparisonContext,
  base: number | null,
  storeId?: string,
): ComparisonReading {
  const part = cmp.partDay
  if (!part || !cmp.on || base === null) return comparisonPhrase(now, cmp, base)
  const pair = storeId === undefined ? part.pair : (part.pair?.perStore[storeId] ?? null)
  if (part.pair === null || pair === null) return { text: part.waits, tone: "is-flat" }
  return comparisonPhrase(pair.current, { ...cmp, label: part.pair.label, divisor: 1 }, pair.prior)
}

export function comparisonContext(
  mode: ComparisonId,
  scope: Statement | null,
  elapsed: ElapsedCompare | null = null,
): ComparisonContext {
  const c = COMPARISONS.find((x) => x.id === mode) ?? COMPARISONS[COMPARISONS.length - 1]
  return {
    scope,
    label: c.label.replace(/^vs /, ""),
    short: c.short.replace(/^vs /, ""),
    divisor: mode === "weekday" ? 4 : 1,
    on: mode !== "none" && scope !== null,
    partDay: partDayOf(elapsed, mode),
  }
}

/** A head figure's change, and how it should read. */
interface ComparisonReading {
  text: string
  /** The `.d` class. Undefined reads as a rise. */
  tone?: DeltaTone
}

/**
 * "▲ 4.1% vs the prior period", or the honest absence of one.
 *
 * `base` is the comparison window's figure BEFORE the divisor — this applies
 * it, so no caller can forget to.
 */
export function comparisonPhrase(
  now: number,
  cmp: ComparisonContext,
  base: number | null,
): ComparisonReading {
  if (!cmp.on || base === null) return { text: "no comparison set", tone: "is-flat" }
  const previous = base / cmp.divisor
  /*
   * "NOTHING IN the prior period", not "no the prior period".
   *
   * `cmp.label` is written to follow the word "vs" and carries its own
   * article for that job — "the prior period", "the same 4 weekdays", "the
   * same days last year". Slotting it after "no" produced "no the prior
   * period to compare" on every one of the three, which is what a brand-new
   * account sees under its first Net sales figure. "nothing in" takes the
   * article the label already has.
   *
   * It is also the accurate reading: `previous === 0` means the comparison
   * window HAD a figure and it was zero, not that the window is missing —
   * that case is the `cmp.on` branch above.
   */
  if (previous === 0) return { text: `nothing in ${cmp.label} to compare`, tone: "is-flat" }
  /*
   * A negative prior period has no percentage to be a percentage OF.
   *
   * `previous` is net sales, and a window of heavy refunds can land below
   * zero. Dividing by a negative denominator inverts the sign, so sales up on
   * a refund week printed a fall — the one direction a reader acts on. The
   * arithmetic is fine; the statement "up 40% on a window that took in less
   * than nothing" is not one. `prime-cost.ts` and `statement.ts` both guard
   * their own denominators with `<= 0` for this reason, and this one was the
   * survivor on `=== 0`.
   */
  if (previous < 0) return { text: `${cmp.label} was negative`, tone: "is-flat" }
  const change = (now - previous) / previous
  const sign = deltaSign(change)
  return {
    text: `${delta(change)} vs ${cmp.label}`,
    // Up is the default and needs no class — see `DeltaTone`.
    tone: sign === 1 ? undefined : sign === -1 ? "is-down" : "is-flat",
  }
}
