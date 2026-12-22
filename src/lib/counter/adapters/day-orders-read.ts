import { cache } from "react"
import { getAccountStores } from "@/lib/account-stores"
import type { DayOrder } from "@/lib/counter/day-orders"
import { prisma } from "@/lib/prisma"

/**
 * One day's orders at one store, or at every open store: the read the store's
 * day page and the narrowed Orders page slice. A few hundred light rows (the
 * busiest store-day on file held 356), found by the (store, time) index.
 *
 * The day and the "not cancelled" rule are the ones the Orders page counts by
 * (`getOrdersList`), so its count and these agree. A store that is not on the
 * account, or is switched off, holds nothing.
 */
export const loadDayOrders = cache(
  async (accountId: string, storeId: string | null, day: string, withItems: boolean): Promise<DayOrder[]> => {
    const stores = (await getAccountStores(accountId)).filter((s) => storeId === null || s.id === storeId)
    if (stores.length === 0) return []
    const rows = await prisma.otterOrder.findMany({
      where: {
        storeId: { in: stores.map((s) => s.id) },
        referenceTimeLocal: { gte: new Date(`${day}T00:00:00.000Z`), lte: new Date(`${day}T23:59:59.000Z`) },
        OR: [{ orderStatus: null }, { orderStatus: { not: "OFO_STATUS_CANCELED" } }],
      },
      select: {
        id: true, externalDisplayId: true, otterOrderId: true, storeId: true, platform: true,
        referenceTimeLocal: true, subtotal: true, discount: true, commission: true,
        ...(withItems ? { items: { select: { name: true, quantity: true } } } : {}),
      },
      orderBy: { referenceTimeLocal: "asc" },
    })
    return rows.map((r) => ({
      id: r.id,
      number: r.externalDisplayId ?? r.otterOrderId,
      storeId: r.storeId,
      platform: r.platform,
      at: r.referenceTimeLocal,
      subtotal: r.subtotal,
      discount: r.discount,
      commission: r.commission,
      items: "items" in r ? (r.items as Array<{ name: string; quantity: number }>) : [],
    }))
  },
)
