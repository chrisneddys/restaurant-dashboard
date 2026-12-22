import { cache } from "react"
import { getAccountStores } from "@/lib/account-stores"
import { loadCheckGrid, shortName } from "@/lib/checks/data"
import { shortStoreName } from "@/lib/checks/names"
import { addDays, CHECK_KINDS, dayLabel, dayToDb, dbToDay, laInstant, todayLA } from "@/lib/checks/time"
import { loadDayOrders } from "@/lib/counter/adapters/day-orders-read"
import { loadElapsedCompare } from "@/lib/counter/adapters/elapsed-compare"
import { classify, guardSection, type StreamedSections } from "@/lib/counter/adapters/types"
import { parseIsoDay } from "@/lib/counter/date-range"
import { discountsOf, hoursOf, isDiscounted, salesOf, type HourCount } from "@/lib/counter/day-orders"
import { count, money, pct, plural } from "@/lib/counter/format"
import { checkDayHref, invoiceHref, ordersHref } from "@/lib/counter/links"
import { loadAccountCrew } from "@/lib/counter/adapters/person-read"
import { hoursText } from "@/lib/counter/person-plain"
import { fixedNotOnFile, upperBoundCauses } from "@/lib/counter/pnl-plain"
import type { SectionData } from "@/lib/counter/section-data"
import { loadStatement } from "@/lib/counter/statement"
import {
  checkNeeds, checksWords, daySentence, invoiceNeeds, punchNeeds, reviewNeeds, salesChange,
  type DayCheck, type NeedRow,
} from "@/lib/counter/store-day-plain"
import { fullName } from "@/lib/counter/write-ups"
import { prisma } from "@/lib/prisma"
import { LOW_STARS } from "@/lib/ratings/review-plain"
import { loadReviews } from "@/lib/ratings/reviews-load"

/**
 * One store's day: what it took, what still needs someone, its orders by hour
 * and everything else that happened, each line opening its own page.
 *
 * Nothing here is a new figure. Money is the P&L's statement read day by day
 * over eight days (this day and the same weekday before it, one load), orders
 * are the Orders page's, checks are the History grid's.
 */

/** How far back "the last delivery" and "the last count" look before the page says there was none. */
const DELIVERY_DAYS = 7
const COUNT_DAYS = 14

export type StoreDayMoney = {
  sentence: string
  sales: string | null
  vs: { change: string; tone: "up" | "down" | "flat"; against: string } | null
  /** Why there is no comparison, when there is none. */
  open: string | null
  kept: { value: string; sub: string | undefined; atMost: boolean; missing: string | undefined } | null
  labor: { value: string | null; sub: string | undefined; missing: string | undefined }
  pnlHref: string
}
export type StoreDayRow = { key: string; lead: string; title: string; sub: string; end: string | null; bad?: boolean; href: string }
export type StoreDaySections = {
  money: SectionData<StoreDayMoney>
  needs: SectionData<NeedRow[]>
  hours: SectionData<Array<HourCount & { href: string }>>
  rest: SectionData<StoreDayRow[]>
}

/** The day in the address, or yesterday. A day that has not come yet reads as today. */
export function storeDayOf(raw: string | null, now: Date): string {
  const today = todayLA(now)
  if (raw === null || parseIsoDay(raw) === null) return addDays(today, -1)
  return raw > today ? today : raw
}

/** The store, when it is one of this account's open ones. */
export const loadDayStore = cache(async (accountId: string, storeId: string) => {
  const s = (await getAccountStores(accountId)).find((x) => x.id === storeId)
  return s ? { id: s.id, name: shortStoreName(s.name), files: s, target: s.targetLaborPct } : null
})

export function getStoreDaySectionPromises(input: { accountId: string; storeId: string; day: string; now: Date }): StreamedSections<StoreDaySections> {
  const { accountId, storeId, day, now } = input
  const before = addDays(day, -7)
  const range = { start: parseIsoDay(day)!, end: parseIsoDay(day)! }

  const store = loadDayStore(accountId, storeId)
  const orders = loadDayOrders(accountId, storeId, day, false)
  const elapsed = loadElapsedCompare({ range, storeId, accountId, now })
  const statement = loadStatement({ range: { start: parseIsoDay(before)!, end: range.end }, storeId, granularity: "daily" })
  const days = statement.then((s) => ({ now: s.periodLines?.at(-1) ?? null, before: s.periodLines?.[0] ?? null }))
  const grid = loadCheckGrid({ accountId, storeIds: [storeId], fromDay: day, toDay: day, now })
  const checks = grid.then(([g]): DayCheck[] =>
    CHECK_KINDS.flatMap((kind) => {
      const c = g?.cells.find((x) => x.kind === kind)
      if (!c) return []
      return [{
        storeId, kind, day, status: c.status, done: c.done, total: c.total, sent: c.submission !== null,
        missed: (c.submission?.tasks ?? []).filter((t) => !t.done).map((t) => ({ item: t.item, itemId: t.itemId ?? null })),
      }]
    }),
  )
  const invoices = prisma.invoice
    .findMany({
      where: { accountId, storeId, isReturn: false, invoiceDate: { gte: dayToDb(addDays(day, -(DELIVERY_DAYS - 1))), lte: dayToDb(day) }, status: { not: "REJECTED" } },
      select: { id: true, vendorName: true, invoiceNumber: true, totalAmount: true, invoiceDate: true, status: true, reviewReasons: true },
      orderBy: [{ invoiceDate: "desc" }, { createdAt: "desc" }],
      take: 25,
    })
    .then((rows) =>
      rows.map((r) => ({
        id: r.id,
        vendor: r.vendorName,
        number: r.invoiceNumber,
        total: r.totalAmount,
        day: r.invoiceDate ? dbToDay(r.invoiceDate) : day,
        review: r.status === "REVIEW",
        reasons: Array.isArray(r.reviewReasons) ? r.reviewReasons.flatMap((x) => (x && typeof x === "object" && "kind" in x ? [String(x.kind)] : [])) : [],
      })),
    )
  // One of these failing is that section's failure, said there. Left bare, a
  // rejection nobody has awaited yet would take the whole request down.
  for (const p of [store, orders, elapsed, statement, days, grid, checks, invoices]) void p.catch(() => {})

  return {
    money: guardSection(
      classify(async (): Promise<StoreDayMoney> => {
        const [s, lines, part] = await Promise.all([store, days, elapsed])
        const name = s?.name ?? "This store"
        const today = day === todayLA(now)
        // Yesterday's last sales can still be on their way in, and that day is no more finished than today is.
        const open = today || part !== null
        const sold = lines.now !== null && lines.now.grossSales > 0 ? lines.now : null
        const causes = sold && s ? upperBoundCauses(sold, { fixedNotOnFile: fixedNotOnFile([s.files]).length }) : []
        // An open day's costs are whole and its sales are not, so what is "kept" so far would only mislead.
        const kept = sold && !open ? sold.bottomLine : null
        const change = sold && part === null && lines.before ? salesChange(sold.grossSales, lines.before.grossSales) : null
        const elapsedChange = part?.current != null && part.prior != null ? salesChange(part.current, part.prior) : null
        const noLabor = sold !== null && sold.laborMissingDays > 0
        return {
          sentence: daySentence({
            store: name,
            sales: sold ? money(sold.grossSales) : null,
            kept: kept === null ? null : money(Math.abs(kept)),
            lost: kept !== null && kept < 0,
            atMost: causes.length > 0,
            open: today ? "today" : open ? "syncing" : null,
          }),
          sales: sold ? money(sold.grossSales) : null,
          vs: change ? { ...change, against: `vs ${dayLabel(before)}` } : elapsedChange ? { ...elapsedChange, against: `vs ${part!.label}` } : null,
          open: part?.state === "syncing" ? "The last sales of the day are still coming in" : null,
          kept:
            kept === null || sold === null
              ? null
              : {
                  value: money(kept),
                  sub: sold.marginPct === null ? undefined : `${pct(sold.marginPct)} of sales`,
                  atMost: causes.length > 0,
                  missing: causes.length > 0 ? causes.join(", ") : undefined,
                },
          labor: open
            ? { value: null, sub: undefined, missing: today ? "Once the day is over" : "Once the last sales are in" }
            : {
                value: sold && !noLabor ? pct(sold.laborPct) : null,
                sub: s?.target != null && sold && !noLabor ? `target ${pct(s.target, { scaled: true })}` : undefined,
                missing: noLabor ? "No labor from Harri" : sold?.laborEstimatedDays ? "Estimated from the labor budget" : sold ? undefined : "No sales to compare with",
              },
          pnlHref: `/dashboard/pnl?${new URLSearchParams({ range: "custom", from: day, to: day, store: storeId })}`,
        }
      }, { retryAction: "storeDay.money" }),
      "storeDay.money",
    ),

    needs: guardSection(
      classify(async () => {
        const [reviews, alerts, crew, dayChecks, bills] = await Promise.all([
          loadReviews({ accountId, storeId, from: laInstant(day, 0), to: laInstant(addDays(day, 1), 0), atMost: LOW_STARS }),
          prisma.harriTimekeepingAlert.findMany({
            where: { storeId, date: dayToDb(day), store: { accountId } },
            select: { id: true, userId: true, alertCode: true, timeDiffSec: true },
            orderBy: { alertTime: "asc" },
          }),
          loadAccountCrew(accountId),
          checks,
          invoices,
        ])
        const names = new Map<number, string>()
        for (const c of crew) if (c.harriUserId !== null) names.set(c.harriUserId, c.name)
        const strangers = [...new Set(alerts.map((a) => a.userId))].filter((id) => !names.has(id))
        if (strangers.length > 0) {
          const known = await prisma.harriEmployee.findMany({
            where: { userId: { in: strangers }, store: { accountId } },
            select: { userId: true, firstName: true, lastName: true },
          })
          for (const k of known) names.set(k.userId, fullName(k.firstName, k.lastName))
        }
        return [
          ...reviewNeeds(reviews.filter((r) => r.handledAt === null)),
          ...punchNeeds(alerts.map((a) => ({ id: a.id, userId: a.userId, storeId, store: "", day, code: a.alertCode, lateMin: a.timeDiffSec === null ? null : Math.round(Math.abs(a.timeDiffSec) / 60) })), names),
          ...checkNeeds(dayChecks),
          ...invoiceNeeds(bills),
        ]
      }, { retryAction: "storeDay.needs" }),
      "storeDay.needs",
    ),

    hours: guardSection(
      classify(async () => hoursOf(await orders).map((h) => ({ ...h, href: ordersHref({ storeId, day, hour: h.hour }) })), { retryAction: "storeDay.hours" }),
      "storeDay.hours",
    ),

    rest: guardSection(
      classify(async (): Promise<StoreDayRow[]> => {
        const [rows, lines, shifts, dayChecks, bills, counted] = await Promise.all([
          orders,
          days,
          prisma.harriShift.findMany({ where: { storeId, date: dayToDb(day), isVirtual: false, store: { accountId } }, select: { userId: true, minutes: true } }),
          checks,
          invoices,
          prisma.stockCount.findFirst({
            where: { storeId, store: { accountId }, status: "COMPLETED", countedAt: { gte: laInstant(addDays(day, -COUNT_DAYS), 0), lt: laInstant(addDays(day, 1), 0) } },
            orderBy: { countedAt: "desc" },
            select: { id: true, countedAt: true, countedByUser: { select: { name: true } }, countedByCrewMember: { select: { firstName: true, lastName: true } }, _count: { select: { lines: true } } },
          }),
        ])
        const cut = rows.filter(isDiscounted)
        const people = new Set(shifts.flatMap((s) => (s.userId === null ? [] : [s.userId]))).size
        const minutes = shifts.reduce((t, s) => t + s.minutes, 0)
        const labor = lines.now && lines.now.laborMissingDays === 0 && lines.now.laborValue > 0 ? money(lines.now.laborValue) : null
        const check = checksWords(dayChecks)
        const last = bills[0]
        const one: StoreDayRow[] = [
          {
            key: "orders",
            lead: count(rows.length),
            title: "Orders",
            sub: rows.length === 0 ? "None that day" : `${money(salesOf(rows) / rows.length, { cents: true })} each on average`,
            end: null,
            href: `/dashboard/orders?${new URLSearchParams({ range: "custom", from: day, to: day, store: storeId })}`,
          },
        ]
        if (cut.length > 0) {
          one.push({ key: "discounts", lead: count(cut.length), title: "Orders with a discount", sub: `${money(discountsOf(cut), { cents: true })} taken off`, end: null, href: ordersHref({ storeId, day, discounted: true }) })
        }
        one.push({
          key: "labor",
          lead: shifts.length > 0 ? hoursText(minutes) : "—",
          title: "Scheduled",
          sub: shifts.length > 0 ? `${plural(people, "person", "people")} on the schedule` : "No schedule in Harri for this day",
          end: labor ? `${labor} of labor` : null,
          href: `/dashboard/labor/${encodeURIComponent(storeId)}?${new URLSearchParams({ range: "custom", from: day, to: day })}`,
        })
        if (check) {
          const worst = dayChecks.find((c) => c.missed.length > 0 || c.status === "missed") ?? dayChecks[0]
          one.push({ key: "checks", lead: `${check.done} of ${check.of}`, title: "Store checks finished clean", sub: check.words, end: null, href: checkDayHref({ storeId, day, kind: worst.kind }) })
        }
        if (last) {
          one.push({ key: "delivery", lead: money(last.total), title: `${last.vendor}, ${dayLabel(last.day)}`, sub: last.review ? "Last delivery. This invoice needs checking" : "Last delivery", end: `#${last.number}`, href: invoiceHref(last.id) })
        }
        if (counted) {
          const who = counted.countedByCrewMember ? shortName(counted.countedByCrewMember.firstName, counted.countedByCrewMember.lastName) : counted.countedByUser?.name
          one.push({ key: "count", lead: count(counted._count.lines), title: "Items in the last inventory", sub: `Counted ${dayLabel(todayLA(counted.countedAt))}${who ? ` by ${who}` : ""}`, end: null, href: `/dashboard/operations/inventory/counts/${counted.id}` })
        }
        return one
      }, { retryAction: "storeDay.rest" }),
      "storeDay.rest",
    ),
  }
}
