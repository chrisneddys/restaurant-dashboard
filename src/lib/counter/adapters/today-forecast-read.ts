import { cache } from "react"
import { Prisma } from "@/generated/prisma/client"
import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { businessDay, businessWallClock } from "@/lib/counter/business-date"
import { storeToday, type StoreToday, type TodaySoFar } from "@/lib/counter/today-forecast"

/** The job that writes `OtterHourlySummary`, every two hours while the stores trade. */
const HOURLY_SYNC_JOB = "otter.hourly.sync"

/**
 * Whether a run read this account's orders for today. The same job also
 * records runs that did not: one skipped because another had just finished, a
 * backfill of older days, and an owner's own sync of another account.
 */
function readToday(metadata: unknown, accountId: string, day: string): boolean {
  const m = (metadata ?? {}) as { skipped?: unknown; anchorDate?: unknown; accountId?: unknown }
  return (
    m.skipped === undefined &&
    (m.anchorDate === undefined || m.anchorDate === day) &&
    (m.accountId === undefined || m.accountId === accountId)
  )
}

/**
 * Today's orders so far against the morning forecast, for every store of the
 * account. Null when there is nothing to update by: no sync has run today, or
 * a read failed, and then the morning forecast is shown as it is.
 *
 * Read once per render whatever asks (Week ahead's all-stores view, each
 * store's view and the staffing forecast all do), and its three small reads
 * run together.
 */
export const readTodaySoFar = cache(async (accountId: string): Promise<TodaySoFar | null> => {
  const day = businessDay(new Date())
  try {
    const [runs, sold, morning] = await Promise.all([
      prisma.jobRun.findMany({
        where: { jobName: HOURLY_SYNC_JOB, status: "SUCCESS" },
        orderBy: { startedAt: "desc" },
        select: { startedAt: true, metadata: true },
        take: 20,
      }),
      prisma.otterHourlySummary.findMany({
        where: { store: { accountId }, date: new Date(`${day}T00:00:00.000Z`) },
        select: { storeId: true, hour: true, orderCount: true, netSales: true },
      }),
      prisma.$queryRaw<Array<{ storeId: string; hourBucket: number; predictedOrders: number }>>(Prisma.sql`
        SELECT DISTINCT ON (f."storeId", f."hourBucket")
          f."storeId", f."hourBucket", f."predictedOrders"
        FROM "ForecastHourlyOrders" f
        JOIN "Store" s ON s.id = f."storeId"
        WHERE s."accountId" = ${accountId}
          AND f."forecastDate" = ${day}::date
        ORDER BY f."storeId", f."hourBucket", f."generatedAt" DESC
      `),
    ])
    const at = runs.find((r) => readToday(r.metadata, accountId, day))?.startedAt
    if (!at || businessDay(at) !== day) return null

    const wall = businessWallClock(at)
    const now = wall.getUTCHours() + wall.getUTCMinutes() / 60
    const byStore = new Map<string, StoreToday>()
    for (const storeId of new Set(morning.map((r) => r.storeId))) {
      const store = storeToday({
        morning: new Map(
          morning.filter((r) => r.storeId === storeId).map((r) => [r.hourBucket, r.predictedOrders]),
        ),
        soFar: sold.filter((r) => r.storeId === storeId),
        now,
      })
      if (store) byStore.set(storeId, store)
    }
    return byStore.size > 0 ? { day, at, byStore } : null
  } catch (err) {
    logger.error("[forecast.today] orders so far could not be read", err)
    return null
  }
})
