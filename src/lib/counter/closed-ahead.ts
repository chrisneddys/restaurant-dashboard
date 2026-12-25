import { cache } from "react"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { businessDay } from "@/lib/counter/business-date"

/**
 * Days from today on that a store is marked closed (Store checks > Closed
 * days), and the forecasts with those days taken out.
 *
 * The nightly already writes nothing for a day that was closed when it ran.
 * This covers a day marked after it: every reader of a forecast that looks
 * ahead passes its rows through `withoutClosedDays`, so Week ahead, Labor, To
 * order, the cash forecast and Ask stop expecting that day as soon as it is
 * marked. Past days are left alone: they are settled by what sold.
 */
export type ClosedAhead = ReadonlySet<string>

const keyOf = (storeId: string, date: Date) => `${storeId}|${date.toISOString().slice(0, 10)}`

/** Read once per render. A failed read leaves the forecast as it was. */
export const readClosedAhead = cache(async (accountId: string): Promise<ClosedAhead> => {
  try {
    const rows = await prisma.checkClosure.findMany({
      where: { store: { accountId }, businessDate: { gte: new Date(`${businessDay(new Date())}T00:00:00.000Z`) } },
      select: { storeId: true, businessDate: true },
    })
    return new Set(rows.map((r) => keyOf(r.storeId, r.businessDate)))
  } catch (err) {
    logger.error("[forecast.closed] closed days could not be read", err)
    return new Set()
  }
})

/** What a forecast row says it expects. The rest of a row is left as it is. */
const EXPECTED = [
  "predictedRevenue", "predictedOrders", "predictedQty", "p10", "p90",
  "reconciledRevenue", "reconciledP10", "reconciledP90", "reconciledQty",
] as const

/** The same rows, expecting nothing on a day the store is marked closed. */
export function withoutClosedDays<Row extends { storeId: string; forecastDate: Date }>(rows: Row[], closed: ClosedAhead): Row[] {
  if (closed.size === 0) return rows
  return rows.map((row) => {
    if (!closed.has(keyOf(row.storeId, row.forecastDate))) return row
    const out: Record<string, unknown> = { ...row }
    for (const k of EXPECTED) if (typeof out[k] === "number") out[k] = 0
    // Reasons for a figure that no longer stands.
    if ("attribution" in out) out.attribution = null
    delete out.updated
    return out as Row
  })
}
