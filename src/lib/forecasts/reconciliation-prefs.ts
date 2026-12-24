/**
 * Single source of truth for the `ML_USE_RECONCILED` env flag (W6-8).
 *
 * Default: `true` from W8 onward. Flip to `false` (env-only) for instant
 * rollback to unreconciled reads. Reconciliation continues to write columns;
 * only the read path is affected.
 *
 * Falls back to raw values when `reconciledAt` is null or older than the
 * stale threshold (48h) regardless of the flag.
 */
const STALE_RECONCILED_HOURS = 48

export type ForecastSourcePreference = "reconciled" | "raw"

export function defaultForecastPreference(): ForecastSourcePreference {
  // process.env reads in Next.js server actions are evaluated at request time,
  // so flipping the env in Vercel is effective on the next invocation - no
  // redeploy needed.
  const flag = process.env.ML_USE_RECONCILED?.toLowerCase()
  if (flag === "false" || flag === "0") return "raw"
  return "reconciled"
}

export function isReconciledStale(reconciledAt: Date | null): boolean {
  if (!reconciledAt) return true
  const ageMs = Date.now() - reconciledAt.getTime()
  return ageMs > STALE_RECONCILED_HOURS * 60 * 60 * 1000
}

/** The columns a reader must select to know which forecast a day carries. */
export interface ForecastRevenueColumns {
  predictedRevenue: number
  p10: number | null
  p90: number | null
  reconciledRevenue: number | null
  reconciledP10: number | null
  reconciledP90: number | null
  reconciledAt: Date | null
}

/**
 * The one answer to "what does the forecast say this day sells".
 *
 * A row carries two: the model's own figure, and the same figure adjusted so
 * the stores and items add up. Week ahead read the adjusted one while Ask, the
 * cash forecast and the staffing forecast read the other, so on 2026-12-24 the
 * same Van Nuys Friday was $3,756 on one screen and $4,014 on another. Every
 * reader goes through here now; none reads `predictedRevenue` on its own.
 */
export function forecastRevenueOf(
  row: ForecastRevenueColumns,
  prefer: ForecastSourcePreference = defaultForecastPreference(),
): { revenue: number; p10: number | null; p90: number | null; adjusted: boolean } {
  if (prefer === "reconciled" && row.reconciledRevenue != null && !isReconciledStale(row.reconciledAt)) {
    return { revenue: row.reconciledRevenue, p10: row.reconciledP10, p90: row.reconciledP90, adjusted: true }
  }
  return { revenue: row.predictedRevenue, p10: row.p10, p90: row.p90, adjusted: false }
}
