import { countDayStamp, doneAtOf, isFiledStamp } from "./count-week"
import { MS_PER_DAY } from "./usage-math"

/** An ingredient's last finished count. */
export interface LastCount {
  qtyInRecipeUnit: number
  countedAt: Date
  /** When it was really done (`doneAtOf`); left out where nobody read it. */
  doneAt?: Date
}

/**
 * The instant an ingredient's stretch starts at: its last count's `countedAt`,
 * or, for one filed to a week it was not done in, when it was really done.
 * The same cut as `flowMarks`.
 */
export function countMark(c: LastCount): Date {
  return c.doneAt && isFiledStamp(c.countedAt) && c.doneAt > c.countedAt ? c.doneAt : c.countedAt
}

/**
 * DAYS, NOT INSTANTS. Bills and daily sales carry a day and no time, stored
 * as midnight UTC, which is late afternoon of the day BEFORE at the
 * restaurant. Compared with the instant of a count finished on Sunday
 * evening, Monday's rows looked older than the count and a whole day of sales
 * and deliveries was never taken in. So a count is turned into its day
 * (`countDayStamp`, 4 am turnover) and rows dated after that day are the
 * ones after it; a reading as of an instant takes rows up to that day. The
 * count's own day belongs to the stretch before it, as in `item-flow.ts`.
 */
export const rowsAfter = (c: LastCount | undefined): Date => (c ? countDayStamp(countMark(c)) : new Date(0))

/**
 * No later than `countDayStamp(countedAt)`, in arithmetic the sales read can
 * repeat in SQL: the 4 am turnover is 11 or 12 hours after midnight UTC.
 */
export function salesFloorOf(countedAt: Date): Date {
  const at = new Date(countedAt.getTime() - MS_PER_DAY / 2)
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()))
}

/** Each ingredient's last count, from count lines newest first: the first line per ingredient. */
export function lastCounts(
  lines: ReadonlyArray<{
    stockCountId?: string
    canonicalIngredientId: string
    qtyInRecipeUnit: number
    updatedAt?: Date
    stockCount: { countedAt: Date; completedAt?: Date | null }
  }>,
): Map<string, LastCount> {
  const lastLine = new Map<string | undefined, Date>()
  for (const l of lines) {
    const seen = lastLine.get(l.stockCountId)
    if (l.updatedAt && (!seen || l.updatedAt > seen)) lastLine.set(l.stockCountId, l.updatedAt)
  }
  const out = new Map<string, LastCount>()
  for (const l of lines) {
    if (!l.canonicalIngredientId || out.has(l.canonicalIngredientId)) continue
    const { countedAt, completedAt = null } = l.stockCount
    out.set(l.canonicalIngredientId, {
      qtyInRecipeUnit: l.qtyInRecipeUnit,
      countedAt,
      doneAt: doneAtOf({ countedAt, completedAt, lastLineAt: lastLine.get(l.stockCountId) ?? null }),
    })
  }
  return out
}
