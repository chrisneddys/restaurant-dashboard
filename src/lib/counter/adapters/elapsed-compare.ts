import { cache } from "react"
import { getAccountStoreRows } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"
import { businessWallClock } from "@/lib/counter/business-date"
import { isoDay, toQueryBounds, type ComparisonId, type DateRange } from "@/lib/counter/date-range"
import {
  buildElapsedCompare,
  currentElapsedWindow,
  elapsedWithoutReads,
  lastDayState,
  mayBeIncomplete,
  priorElapsedWindow,
  type ElapsedCompare,
  type HourlyRow,
  type LaClock,
} from "@/lib/counter/elapsed-compare"

/** The sync that writes the daily figures the full-day comparison reads (the same job the sync chip watches). */
const SYNC_JOB = "otter.metrics.sync"

const dayKey = (d: Date) => d.toISOString().slice(0, 10)

/**
 * The reads behind `elapsed-compare.ts`: the latest successful Otter sync for
 * the stores in scope, the newest hourly row, and the hourly rows of the
 * current range and its prior window.
 *
 * Returns null when the last day is complete, which means: compare in full,
 * exactly as before. Every read is bounded by `accountId` — hourly rows
 * through `store: { accountId }`, sync runs through the run's own store
 * (a run with no store is the platform's own and counts for everyone, as in
 * `shell-status.ts`).
 *
 * ## One round, not three
 *
 * This used to wait for the store list, then read the sync run and the newest
 * hourly row, then read the hourly rows: three round trips one after another,
 * the last ~260 ms of the Overview. None of the later reads needs an earlier
 * one's answer to be WRITTEN:
 *
 * - The store filter is the relation (`store: { accountId }`, and the store
 *   asked for), which names the same rows `storeId IN (<the account's
 *   stores>)` did. The store list is still read, beside them, for the one
 *   thing only it says: an account (or a store) with no stores answers null.
 * - When the range ends today the state is "today" whatever the sync says
 *   (`lastDayState` returns before it looks at a signal), so the sync run is
 *   not read at all and the hourly rows, whose window depends only on the
 *   range and the clock, are read in the same round.
 * - Only a range ending on a recent PAST day still reads the rows after the
 *   state, since a complete day reads none.
 */
export async function loadElapsedCompare(input: {
  range: DateRange
  storeId: string | null
  accountId: string
  now: Date
}): Promise<ElapsedCompare | null> {
  const { range, storeId, accountId, now } = input
  if (!mayBeIncomplete(range, now)) return null

  // Read-free: a range ending today is "today" whatever the signals say.
  const endsToday = lastDayState({ range, now, lastSyncAt: null, newestHourly: null }) === "today"

  const storeScope = storeId ? { accountId, id: storeId } : { accountId }
  const hourlyScope = { store: { accountId }, ...(storeId ? { storeId } : {}) }

  const cur = toQueryBounds(currentElapsedWindow(range, now))
  const priorWindow = priorElapsedWindow(range, now)
  const prior = priorWindow ? toQueryBounds(priorWindow) : null
  const readRows = (): Promise<HourlyRow[]> =>
    prisma.otterHourlySummary
      .findMany({
        where: {
          ...hourlyScope,
          OR: [
            { date: { gte: cur.startDate, lte: cur.endDate } },
            ...(prior ? [{ date: { gte: prior.startDate, lte: prior.endDate } }] : []),
          ],
        },
        select: { storeId: true, date: true, hour: true, netSales: true },
      })
      .then((rows) => rows.map((r) => ({ storeId: r.storeId, day: dayKey(r.date), hour: r.hour, netSales: r.netSales })))

  const [stores, run, newest, early] = await Promise.all([
    // The request's one store read (`@/lib/account-stores`), narrowed to one store.
    getAccountStoreRows(accountId),
    endsToday
      ? Promise.resolve(null)
      : prisma.jobRun.findFirst({
          where: {
            jobName: SYNC_JOB,
            status: "SUCCESS",
            OR: [{ storeId: null }, { store: storeScope }],
          },
          orderBy: { startedAt: "desc" },
          select: { startedAt: true },
        }),
    prisma.otterHourlySummary.findFirst({
      where: hourlyScope,
      orderBy: [{ date: "desc" }, { hour: "desc" }],
      select: { date: true, hour: true },
    }),
    endsToday ? readRows() : Promise.resolve(null),
  ])
  if (!stores.some((s) => !storeId || s.id === storeId)) return null
  const newestHourly: LaClock | null = newest ? { day: dayKey(newest.date), hour: newest.hour } : null

  const state = lastDayState({ range, now, lastSyncAt: run?.startedAt ?? null, newestHourly })
  if (state === "complete") return null

  return buildElapsedCompare({
    range,
    state,
    now,
    rows: early ?? (await readRows()),
    newestHourly,
  })
}

/** One read per request however many sections of a page ask (Overview asks twice). */
const loadOnce = cache((start: number, end: number, storeId: string | null, accountId: string, nowMs: number) => {
  const range = { start: new Date(start), end: new Date(end) }
  const now = new Date(nowMs)
  return loadElapsedCompare({ range, storeId, accountId, now }).catch(() => elapsedWithoutReads(range, now))
})

/**
 * What a page's comparison needs to know about an unfinished last day. Never
 * rejects, and reads nothing with no comparison set or on an older range.
 */
export async function loadPartDay(input: {
  range: DateRange
  storeId: string | null
  accountId: string
  now: Date
  comparisonId: ComparisonId
}): Promise<ElapsedCompare | null> {
  const { range, storeId, accountId, now, comparisonId } = input
  if (comparisonId === "none" || !mayBeIncomplete(range, now)) return null
  return loadOnce(range.start.getTime(), range.end.getTime(), storeId, accountId, now.getTime())
}

/** Runs looked through for one that was not a backfill. */
const RECENT_RUNS = 20

/** How far the stored ORDERS reach into the range's last day. */
export type OrdersCut =
  /** The last day is whole: compare in full. */
  | { kind: "whole" }
  /** Orders are in up to `time` (`HH:MM:SS`, store clock) on the last day. */
  | { kind: "until"; window: DateRange; time: string }
  /** Nothing says how far they reach, so nothing fair can be compared. */
  | { kind: "unknown"; today: boolean }

/**
 * The same rule for the Orders page, which counts orders rather than hourly
 * sales: the comparison windows are cut at the time of the last good order
 * sync, so an unfinished day meets the same part of the day before it.
 */
export async function loadOrdersCut(input: {
  range: DateRange
  storeId: string | null
  accountId: string
  now: Date
}): Promise<OrdersCut> {
  const { range, storeId, accountId, now } = input
  if (!mayBeIncomplete(range, now)) return { kind: "whole" }
  const window = currentElapsedWindow(range, now)
  const last = isoDay(window.end)
  const today = last === isoDay(currentElapsedWindow({ start: now, end: now }, now).end)
  const run = await prisma.jobRun
    .findMany({
      where: {
        jobName: "otter.orders.sync",
        status: "SUCCESS",
        OR: [{ storeId: null }, { store: storeId ? { accountId, id: storeId } : { accountId } }],
      },
      orderBy: { startedAt: "desc" },
      take: RECENT_RUNS,
      select: { startedAt: true, metadata: true },
    })
    // A backfill of older days runs under the same name and says nothing about today.
    .then((runs) => runs.find((r) => (r.metadata as { backfill?: unknown } | null)?.backfill !== true) ?? null)
    .catch(() => null)
  // With no run on file a past day is taken as whole, as before; today never is.
  if (!run) return today ? { kind: "unknown", today } : { kind: "whole" }
  // `referenceTimeLocal` holds the store's clock, so the cut is read off it too.
  const [day, clock] = businessWallClock(run.startedAt).toISOString().split("T")
  if (day > last) return { kind: "whole" }
  if (day < last) return { kind: "unknown", today }
  return { kind: "until", window, time: clock.slice(0, 8) }
}
