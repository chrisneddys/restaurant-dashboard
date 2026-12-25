import { Prisma } from "@/generated/prisma/client"
import { CANCELED_STATUS } from "@/lib/counter/bought-vs-sold"
import { savedRangeRead } from "@/lib/counter/adapters/saved-range-read"
import type { HourDay, PriceDay, RegisterFacts } from "@/lib/counter/screen-watch"
import { prisma } from "@/lib/prisma"

/** What `screen-watch.ts` judges the menu boards by: register prices, and the hours each store sells in. */

const DAY_MS = 86_400_000
const REGISTER = "css-pos"
/** How far back prices are read, however old the picture. */
const LOOK_BACK_DAYS = 200
/** Days read before an upload, for an item that did not sell right after it. */
const BEFORE_UPLOAD_DAYS = 14
/** The days a store's usual hours are read from. */
const HOURS_DAYS = 14

const ymd = (d: Date) => d.toISOString().slice(0, 10)

/**
 * Register prices since the oldest picture, and the hours each store sold in
 * (the hourly summary: it syncs every two hours, the orders four times a day).
 * `localNow` is the stores' wall clock written as UTC, the way
 * `OtterOrder.referenceTimeLocal` is stored.
 */
export async function loadRegisterFacts(input: {
  accountId: string
  storeIds: string[]
  /** When the oldest picture on a TV went up, on the stores' wall clock; null with no picture up. */
  oldestUpload: Date | null
  localNow: Date
}): Promise<RegisterFacts> {
  const { accountId, storeIds, oldestUpload, localNow } = input
  if (storeIds.length === 0) return { prices: [], pricesFrom: null, hours: [] }
  const today = new Date(`${ymd(localNow)}T00:00:00Z`)
  const floor = today.getTime() - LOOK_BACK_DAYS * DAY_MS
  const from = oldestUpload
    ? new Date(Math.max(floor, Date.parse(`${ymd(oldestUpload)}T00:00:00Z`) - BEFORE_UPLOAD_DAYS * DAY_MS))
    : null
  const hoursFrom = new Date(today.getTime() - HOURS_DAYS * DAY_MS)
  const ids = [...storeIds].sort()

  return savedRangeRead(
    "screens:v1:register",
    { account: accountId, stores: ids.join(","), prices: from ? ymd(from) : "none" },
    { from: from && from < hoursFrom ? from : hoursFrom, to: today },
    async () => {
      const [prices, hours] = await Promise.all([
        from
          ? prisma.$queryRaw<PriceDay[]>`
              SELECT o."storeId" AS "storeId", TRIM(i.name) AS name, ROUND(i.price::numeric, 2)::float8 AS price,
                     to_char(o."referenceTimeLocal", 'YYYY-MM-DD') AS day, COUNT(*)::int AS n
              FROM "OtterOrder" o
              JOIN "Store" s ON s.id = o."storeId" AND s."accountId" = ${accountId}
              JOIN "OtterOrderItem" i ON i."orderId" = o.id AND i.price > 0
              WHERE o."storeId" IN (${Prisma.join(ids)})
                AND o.platform = ${REGISTER}
                AND o."referenceTimeLocal" >= ${from}
                AND o."orderStatus" IS DISTINCT FROM ${CANCELED_STATUS}
              GROUP BY 1, 2, 3, 4`
          : Promise.resolve([]),
        prisma.otterHourlySummary.findMany({
          where: { storeId: { in: ids }, store: { accountId }, date: { gte: hoursFrom }, orderCount: { gt: 0 } },
          select: { storeId: true, date: true, hour: true },
        }),
      ])
      return {
        prices,
        pricesFrom: from ? ymd(from) : null,
        hours: hours.map((h): HourDay => ({ storeId: h.storeId, day: ymd(h.date), hour: h.hour })),
      }
    },
  )
}
