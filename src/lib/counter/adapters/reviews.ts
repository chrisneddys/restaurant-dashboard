import { classify, guardSection, lazy, type StreamedSections } from "@/lib/counter/adapters/types"
import { clockLabel, dayLabel, todayLA } from "@/lib/checks/time"
import { platformLabel } from "@/lib/counter/channels"
import { orderHref, storeDayHref } from "@/lib/counter/links"
import type { SectionData } from "@/lib/counter/section-data"
import { countReasons, isLow, reviewsSentence, type ReasonCount } from "@/lib/ratings/review-plain"
import { loadReviews, matchReviewOrders, type Review } from "@/lib/ratings/reviews-load"

/** Reviews from the last 30 days: the ones to read, all of them, and each store beside the others. */

export const REVIEW_DAYS = 30
/** Rows "Everything" carries. The counts above it are over all of them. */
const LATEST = 60

export type ReviewCard = {
  id: string
  rating: number
  text: string | null
  /** "Hollywood, Uber Eats, Sun, Dec 20 at 6:05 pm" */
  meta: string
  items: string[]
  handled: string | null
  order: { number: string; href: string } | null
  dayHref: string
}
export type ReviewLine = { id: string; rating: number; text: string | null; meta: string }
export type StoreReviews = { storeId: string; store: string; count: number; average: string; low: number; waiting: number }

export type ReviewsData = {
  sentence: string
  count: number
  average: string | null
  low: number
  waiting: ReviewCard[]
  handled: ReviewCard[]
  reasons: ReasonCount[]
  /** Low reviews with no words, which no reason can be read from. */
  silent: number
  latest: ReviewLine[]
  stores: StoreReviews[]
}
export type ReviewsSections = { reviews: SectionData<ReviewsData> }

const mean = (rs: readonly Review[]) => (rs.length === 0 ? null : (rs.reduce((t, r) => t + r.rating, 0) / rs.length).toFixed(1))
const metaOf = (r: Review) => `${r.store}, ${platformLabel(r.platform)}, ${dayLabel(todayLA(r.at))} at ${clockLabel(r.at)}`

export function getReviewsSectionPromises(input: { accountId: string; storeId: string | null; review: string | null; now: Date }): StreamedSections<ReviewsSections> {
  return {
    reviews: lazy(() =>
      guardSection(
        classify(async (): Promise<ReviewsData> => {
          const from = new Date(input.now.getTime() - REVIEW_DAYS * 86_400_000)
          const read = await loadReviews({
            accountId: input.accountId,
            storeId: input.storeId,
            from,
            to: input.now,
            also: input.review,
          })
          // A link can ask for one older than the page looks back. It gets its card, and stays out of every count.
          const all = read.filter((r) => r.at >= from)
          const low = all.filter(isLow)
          const cards = read.filter(isLow)
          const orders = await matchReviewOrders(cards)
          const card = (r: Review): ReviewCard => {
            const o = orders.get(r.id)
            return {
              id: r.id,
              rating: r.rating,
              text: r.text,
              meta: metaOf(r),
              items: r.items,
              handled: r.handledAt ? `Handled ${dayLabel(todayLA(r.handledAt))}${r.handledBy ? ` by ${r.handledBy}` : ""}` : null,
              order: o ? { number: `#${o.number.toUpperCase()}`, href: orderHref(o.id) } : null,
              // The day they ordered when it is known, or the day they wrote.
              dayHref: storeDayHref(r.storeId, o ? o.at.toISOString().slice(0, 10) : todayLA(r.at)),
            }
          }
          // The one a link asked for first, then newest.
          const first = <T extends { id: string }>(xs: T[]) => [...xs.filter((x) => x.id === input.review), ...xs.filter((x) => x.id !== input.review)]
          const withWords = low.filter((r) => r.text !== null)
          const reasons = countReasons(withWords.map((r) => r.text))
          const waiting = cards.filter((r) => r.handledAt === null)
          const byStore = new Map<string, Review[]>()
          for (const r of all) byStore.set(r.storeId, [...(byStore.get(r.storeId) ?? []), r])
          return {
            sentence: reviewsSentence({ all: all.length, low: low.length, withWords: withWords.length, top: reasons[0] ?? null, days: REVIEW_DAYS }),
            count: all.length,
            average: mean(all),
            low: low.length,
            waiting: first(waiting.map(card)),
            handled: first(cards.filter((r) => r.handledAt !== null).map(card)),
            reasons,
            silent: low.length - withWords.length,
            latest: all.slice(0, LATEST).map((r) => ({ id: r.id, rating: r.rating, text: r.text, meta: metaOf(r) })),
            stores: [...byStore]
              .map(([storeId, rs]) => {
                const bad = rs.filter(isLow)
                return {
                  storeId,
                  store: rs[0].store,
                  count: rs.length,
                  average: mean(rs) ?? "",
                  low: bad.length,
                  waiting: bad.filter((r) => r.handledAt === null).length,
                }
              })
              .sort((a, b) => Number(a.average) - Number(b.average)),
          }
        }, { retryAction: "reviews" }),
        "reviews",
      ),
    ),
  }
}
