import { plural } from "@/lib/counter/format"
import { orderHref, pageAtHref, reviewsHref } from "@/lib/counter/links"
import { CANCELED_STATUS } from "@/lib/counter/bought-vs-sold"
import { LOW_STARS, REVIEW_DAYS } from "@/lib/ratings/review-plain"
import { prisma } from "@/lib/prisma"
import { SCHEDULE_MARGIN_DAYS, unscheduledDays } from "@/lib/checks/closed-days"
import { loadNotesToFix } from "@/lib/checks/history-more"
import { shortStoreName } from "@/lib/checks/names"
import { addDays, dayLabel, dayToDb, dbToDay, minutesLabel, todayLA } from "@/lib/checks/time"
import type { OverviewNeed } from "@/lib/counter/overview-plain"

/** How many days ahead Overview asks about a day nobody is scheduled. */
const ASK_DAYS = 3

/** How many days back an order on a closed day is still brought up. */
const CLOSED_BACK_DAYS = 3
/** Orders before 5 AM belong to the night before. */
const DAY_START_HOUR = 5
/** What a store rings up at its own counter. */
const IN_STORE = "css-pos"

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
    prisma.checkClosure.findMany({ where: { store, businessDate: { gte: dayToDb(addDays(today, -CLOSED_BACK_DAYS)) } }, select: { storeId: true, businessDate: true } }),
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

  out.push(...(await closedDayOrders(stores, closures, today)))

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

interface ClosedDay {
  storeId: string
  businessDate: Date
}

/** The business day a store-clock time falls on (`referenceTimeLocal` keeps the wall clock as UTC). */
const businessDayOf = (at: Date) => dbToDay(new Date(at.getTime() - DAY_START_HOUR * 3_600_000))

/**
 * Orders the apps and the website still took on a day the store was marked
 * closed. The dashboard cannot close a store there, so the owner hears about it
 * after: what was canceled, and what was not and may be owed a refund.
 */
async function closedDayOrders(
  stores: ReadonlyArray<{ id: string; name: string }>,
  closures: ReadonlyArray<ClosedDay>,
  today: string,
): Promise<OverviewNeed[]> {
  const past = closures
    .map((c) => ({ storeId: c.storeId, day: dbToDay(c.businessDate) }))
    .filter((c) => c.day < today && stores.some((s) => s.id === c.storeId))
  if (past.length === 0) return []

  const start = (day: string) => new Date(dayToDb(day).getTime() + DAY_START_HOUR * 3_600_000)
  // `stores` was read inside the account, so its ids are the boundary here.
  const orders = await prisma.otterOrder.findMany({
    where: { OR: past.map((c) => ({ storeId: c.storeId, referenceTimeLocal: { gte: start(c.day), lt: start(addDays(c.day, 1)) } })) },
    select: { id: true, storeId: true, platform: true, orderStatus: true, referenceTimeLocal: true },
    orderBy: { referenceTimeLocal: "asc" },
  })

  const out: OverviewNeed[] = []
  for (const day of [...new Set(past.map((c) => c.day))].sort()) {
    const that = orders.filter((o) => businessDayOf(o.referenceTimeLocal) === day)
    // A sale rung up in the store means it was open for part of the day, so its orders are real ones.
    const open = new Set(that.filter((o) => o.platform === IN_STORE && o.orderStatus !== CANCELED_STATUS).map((o) => o.storeId))
    const came = that.filter((o) => o.platform !== IN_STORE && !open.has(o.storeId))
    if (came.length === 0) continue

    const kept = came.filter((o) => o.orderStatus !== CANCELED_STATUS)
    const canceled = came.length - kept.length
    const at = stores.filter((s) => came.some((o) => o.storeId === s.id))
    const keptAt = stores
      .map((s) => ({ s, mine: kept.filter((o) => o.storeId === s.id) }))
      .filter((k) => k.mine.length > 0)
      .map(({ s, mine }) => `${mine.length} at ${shortStoreName(s.name)} (${mine.map((o) => clockOf(o.referenceTimeLocal)).join(", ")})`)
    // The orders list goes by the calendar, so one after midnight is on its next page.
    const look = kept.length > 0 ? kept : came
    const keptStores = [...new Set(look.map((o) => o.storeId))]
    out.push({
      key: `closed-orders-${day}`,
      tone: "warn",
      what: `${plural(came.length, "order")} came in on ${dayLabel(day)}, when ${names(at.map((s) => shortStoreName(s.name)))} ${at.length === 1 ? "was" : "were"} closed`,
      why:
        (canceled > 0 ? `${kept.length === 0 && canceled > 1 ? "All" : canceled} ${canceled === 1 ? "was" : "were"} canceled. ` : "") +
        (kept.length > 0
          ? `${names(keptAt)} ${kept.length === 1 ? "was" : "were"} not canceled: check that nobody is owed a refund.`
          : "Next time, close the day in the delivery apps and Otter too."),
      action: {
        label: kept.length === 1 ? "See the order" : "See the orders",
        href:
          kept.length === 1
            ? orderHref(kept[0].id)
            : pageAtHref("/dashboard/orders", {
                storeId: keptStores.length === 1 ? keptStores[0] : null,
                from: day,
                to: dbToDay(look.at(-1)!.referenceTimeLocal),
              }),
      },
    })
  }
  return out
}

/** "10:56 am", off the store's wall clock. */
const clockOf = (at: Date) => minutesLabel(at.getUTCHours() * 60 + at.getUTCMinutes())
