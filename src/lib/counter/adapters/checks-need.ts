import { plural } from "@/lib/counter/format"
import { reviewsHref } from "@/lib/counter/links"
import { LOW_STARS, REVIEW_DAYS } from "@/lib/ratings/review-plain"
import { prisma } from "@/lib/prisma"
import { SCHEDULE_MARGIN_DAYS, unscheduledDays } from "@/lib/checks/closed-days"
import { loadNotesToFix } from "@/lib/checks/history-more"
import { shortStoreName } from "@/lib/checks/names"
import { addDays, dayLabel, dayToDb, dbToDay, todayLA } from "@/lib/checks/time"
import type { OverviewNeed } from "@/lib/counter/overview-plain"

/** How many days ahead Overview asks about a day nobody is scheduled. */
const ASK_DAYS = 3

const names = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`)

/**
 * What Store checks is waiting on the owner for, for Overview's Needs you: a
 * day soon that nobody is scheduled, a store whose checks are paused, and what
 * crew wrote that nobody marked fixed. Missed checks are alerts and come with those.
 */
export async function loadChecksNeeds(input: { accountId: string; storeId: string | null; now: Date }): Promise<OverviewNeed[]> {
  const today = todayLA(input.now)
  const store = { accountId: input.accountId, isActive: true, ...(input.storeId ? { id: input.storeId } : {}) }
  const [stores, closures, shifts, notes, lowReviews] = await Promise.all([

    prisma.store.findMany({
      where: { ...store, lifecycleStage: { not: "pre_open" } },
      select: { id: true, name: true, checkPauses: { where: { resumedAt: null }, select: { pausedAt: true }, take: 1 } },
      orderBy: { name: "asc" },
    }),
    prisma.checkClosure.findMany({ where: { store, businessDate: { gte: dayToDb(today) } }, select: { storeId: true, businessDate: true } }),
    prisma.harriShift.groupBy({
      by: ["storeId", "date"],
      where: { store, date: { gte: dayToDb(addDays(today, -SCHEDULE_MARGIN_DAYS)), lte: dayToDb(addDays(today, ASK_DAYS + SCHEDULE_MARGIN_DAYS)) } },
    }),
    loadNotesToFix({ accountId: input.accountId, now: input.now }),
    // The Reviews page's own window and its own "low", so its list is as long as this count.
    prisma.otterRating.count({
      where: {
        store,
        rating: { lte: LOW_STARS },
        handledAt: null,
        reviewedAt: { gte: new Date(input.now.getTime() - REVIEW_DAYS * 86_400_000), lt: input.now },
      },
    }),
  ])
  const out: OverviewNeed[] = []

  const empty = new Map<string, string[]>()
  for (const s of stores) {
    const closed = new Set(closures.filter((c) => c.storeId === s.id).map((c) => dbToDay(c.businessDate)))
    const on = new Set(shifts.filter((x) => x.storeId === s.id).map((x) => dbToDay(x.date)))
    for (const day of unscheduledDays(on, today, addDays(today, ASK_DAYS))) {
      if (!closed.has(day)) empty.set(day, [...(empty.get(day) ?? []), shortStoreName(s.name)])
    }
  }
  for (const [day, at] of [...empty].sort(([a], [b]) => a.localeCompare(b))) {
    out.push({
      key: `closed-${day}`,
      tone: "warn",
      what: `Is ${names(at)} closed ${dayLabel(day)}?`,
      why: "Nobody is on the schedule. Mark it closed and sales, orders and checks stop expecting that day.",
      action: { label: "Answer", href: "/dashboard/checks" },
    })
  }

  const mine = notes.filter((n) => stores.some((s) => s.id === n.storeId))
  if (mine.length > 0) {
    out.push({
      key: "crew-notes",
      tone: "warn",
      what: `${mine.length} crew ${mine.length === 1 ? "note" : "notes"} to fix`,
      why: `Newest: “${mine[0].note.trim()}”, ${mine[0].by}, ${dayLabel(mine[0].day)}.`,
      action: { label: "See notes", href: "/dashboard/checks/history" },
    })
  }

  if (lowReviews > 0) {
    out.push({
      key: "reviews",
      tone: "warn",
      what: `${plural(lowReviews, "low review")} not handled`,
      why: `One or two stars, in the last ${REVIEW_DAYS} days.`,
      action: { label: "Read them", href: reviewsHref({ storeId: input.storeId }) },
    })
  }

  const paused = stores.filter((s) => s.checkPauses.length > 0)
  for (const s of paused) {
    out.push({
      key: `paused-${s.id}`,
      tone: "warn",
      what: `${shortStoreName(s.name)}’s checks are paused`,
      why: `Since ${dayLabel(todayLA(s.checkPauses[0].pausedAt))}. Crew only practice, and nothing counts as missed.`,
      action: { label: "Open checks", href: "/dashboard/checks" },
    })
  }
  return out
}
