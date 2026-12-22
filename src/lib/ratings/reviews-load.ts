import "server-only"
import { getAccountStores } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"
import { parseOrderItems } from "@/lib/ratings/order-items"
import { matchOrder, MATCH_DAYS, orderNumbersFor, type OrderCandidate } from "@/lib/ratings/review-plain"
import { shortStoreName } from "@/lib/checks/names"

/** Reviews, and the orders they are about. Bounded by the account's open stores and by the window. */

export type Review = {
  id: string
  storeId: string
  store: string
  platform: string
  rating: number
  text: string | null
  at: Date
  externalOrderId: string | null
  items: string[]
  handledAt: Date | null
  handledBy: string | null
}

export async function loadReviews(input: {
  accountId: string
  storeId: string | null
  from: Date
  to: Date
  /** This one too, however old it is. */
  also?: string | null
  /** At most this many stars. */
  atMost?: number
}): Promise<Review[]> {
  const stores = (await getAccountStores(input.accountId)).filter((s) => input.storeId === null || s.id === input.storeId)
  if (stores.length === 0) return []
  const names = new Map(stores.map((s) => [s.id, shortStoreName(s.name)]))
  const rows = await prisma.otterRating.findMany({
    where: {
      storeId: { in: [...names.keys()] },
      ...(input.also ? { OR: [{ reviewedAt: { gte: input.from, lt: input.to } }, { id: input.also }] } : { reviewedAt: { gte: input.from, lt: input.to } }),
      ...(input.atMost === undefined ? {} : { rating: { lte: input.atMost } }),
    },
    select: {
      id: true, storeId: true, platform: true, rating: true, reviewText: true, reviewedAt: true,
      externalOrderId: true, orderItemNames: true, handledAt: true, handledBy: true,
    },
    orderBy: { reviewedAt: "desc" },
  })
  return rows.map((r) => ({
    id: r.id,
    storeId: r.storeId,
    store: names.get(r.storeId) ?? "",
    platform: r.platform,
    rating: r.rating,
    text: r.reviewText?.trim() || null,
    at: r.reviewedAt,
    externalOrderId: r.externalOrderId,
    items: parseOrderItems(r.orderItemNames),
    handledAt: r.handledAt,
    handledBy: r.handledBy,
  }))
}

/** Review id to its order, in one read for all of them. A review whose order is not on file is left out. */
export async function matchReviewOrders(reviews: readonly Review[]): Promise<Map<string, OrderCandidate>> {
  const out = new Map<string, OrderCandidate>()
  const numbers = [...new Set(reviews.flatMap(orderNumbersFor))]
  if (numbers.length === 0) return out
  const times = reviews.map((r) => r.at.getTime())
  const rows = await prisma.otterOrder.findMany({
    where: {
      // The stores come off reviews already bounded by the account.
      storeId: { in: [...new Set(reviews.map((r) => r.storeId))] },
      externalDisplayId: { in: numbers },
      referenceTimeLocal: { gte: new Date(Math.min(...times) - MATCH_DAYS * 86_400_000), lte: new Date(Math.max(...times)) },
    },
    select: { id: true, storeId: true, platform: true, externalDisplayId: true, referenceTimeLocal: true },
  })
  const orders = rows.map((o) => ({ id: o.id, storeId: o.storeId, platform: o.platform, number: o.externalDisplayId ?? "", at: o.referenceTimeLocal }))
  for (const r of reviews) {
    const o = matchOrder(r, orders)
    if (o) out.set(r.id, o)
  }
  return out
}
