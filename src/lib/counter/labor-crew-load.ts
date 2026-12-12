import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { cached, stableKey } from "@/lib/cache/cached"
import { otterRangeTags, rangeTtl } from "@/lib/cache/range"
import { toQueryBounds, type DateRange } from "@/lib/counter/date-range"
import { shortStoreName } from "@/lib/checks/names"
import type { CrewNameRow, LaborCrew } from "@/lib/counter/labor-crew"

/**
 * The range's timekeeping alerts, ONE read per request for both readers on
 * the Labor page: this module's Time clock rows and the leak ledger
 * (`labor-leaks.ts`). Same rows for both (same stores, same range, same
 * `where`); the select is the union of their columns, and each maps the rows
 * down to its own shape, so neither's output or saved copy changes.
 *
 * Keyed on primitives because React `cache()` compares arguments by identity:
 * `storeIds` is the SORTED id list joined with ",", the bounds are ISO
 * strings. Outside a render (tests, scripts) it is a plain call.
 *
 * Lives here rather than in `labor-leaks.ts` because three test files mock
 * that module wholesale; a new export there would be missing from their mocks.
 */
export const readHarriAlertRows = cache(
  (storeIds: string, from: string, to: string) =>
    prisma.harriTimekeepingAlert.findMany({
      where: { storeId: { in: storeIds.split(",") }, date: { gte: new Date(from), lte: new Date(to) } },
      select: { storeId: true, userId: true, alertCode: true, timeDiffSec: true },
    }),
)

/**
 * The rows behind the Labor page's People and Time clock tabs: the published
 * shifts, the timekeeping alerts and the crew names for a range.
 *
 * Stores are resolved through `accountId` first (the tenancy boundary), as
 * `loadLeakLedger` does: `storeId: null` means every store on this account,
 * and a store that is not on the account resolves to no rows. Names are read
 * for the people in those rows only, and for those stores only. The week
 * totals read every store on the SAME account, never another's.
 *
 * `weekStart` is a DATE column, read back as UTC midnight, so its day is taken
 * from the ISO string and not from local getters.
 *
 * Two round trips, not three: the week totals need the shifts' weeks and
 * people, and the names need the shifts' and alerts' people, but neither needs
 * the other, so they run together. The week totals cannot start with the
 * shifts: `weekStart` is the week Harri PUBLISHED a shift under (see
 * `harri-schedule-sync.ts`, which moves a shift Harri refiles), not a function
 * of its date, so the set cannot be derived from the range. Reading the whole
 * employee directory up front instead was rejected too: it is never pruned.
 *
 * Shifts, week totals and alerts are saved in Redis like `loadLaborWeek`
 * (every column is a string, a number or null; `weekStart` is already a
 * string). The key carries the account, the page's stores AND the account's
 * stores (the week totals read the latter), and the range. Everything saved is
 * written by the Harri cron, which busts `harri` for an open range and bumps
 * the ISO weeks it wrote for a closed one.
 *
 * Crew names are deliberately NOT saved: they are people's names, and they
 * stay in Postgres rather than being copied into Redis. They are read on every
 * call for the people in the (saved or fresh) shifts and alerts. On a miss the
 * names read is started inside the loader, beside the week totals, so a miss
 * is still two round trips; on a hit it is the only query. Store names are not
 * saved either: they come from the store list on every call.
 */
export async function loadLaborCrew(input: {
  range: DateRange
  storeId: string | null
  accountId: string
}): Promise<LaborCrew> {
  const { range, storeId, accountId } = input
  const [stores, accountStores] = await Promise.all([
    getScopedStores(accountId, storeId ?? null),
    // The whole weeks the range touches, at EVERY store on the account, for the
    // past-40 check: a range that cuts a week, or a page on one store of two,
    // must not hide a long week. Still bounded by the account's own stores.
    getScopedStores(accountId, null),
  ])
  if (stores.length === 0) return { stores: [], shifts: [], weeks: [], alerts: [], names: [] }
  const storeIds = stores.map((s) => s.id)
  const accountStoreIds = accountStores.map((s) => s.id)
  const { startDate, endDate } = toQueryBounds(range)
  const ids = [...storeIds].sort()
  const all = [...accountStoreIds].sort()

  // Set only when THIS call ran the loader (a miss): the names read it started
  // beside the week totals. On a hit, or when another caller in the request ran
  // the loader, names are read below from the rows that came back.
  let namesOnMiss: Promise<CrewNameRow[]> | undefined
  // `laborcrew2`: `laborcrew1` saved names; that shape must never be read.
  const rows = await cached(
    `counter:laborcrew2:${stableKey({ a: accountId, ids, all, from: startDate, to: endDate })}`,
    rangeTtl(endDate),
    ["harri", ...otterRangeTags(startDate, endDate)],
    () =>
      readCrewRows({ storeIds, ids, accountStoreIds, startDate, endDate }, (p) => {
        namesOnMiss = p
      }),
  )
  const names = await (namesOnMiss ?? readNames(storeIds, crewUserIds(rows.shifts, rows.alerts)))

  return { stores: stores.map((s) => ({ id: s.id, name: shortStoreName(s.name) })), ...rows, names }
}

/** Everyone in the shifts and alerts, in first-seen order. */
function crewUserIds(shifts: Array<{ userId: number | null }>, alerts: Array<{ userId: number }>): number[] {
  return [...new Set([...shifts.map((s) => s.userId), ...alerts.map((a) => a.userId)])].filter(
    (id): id is number => id !== null,
  )
}

/** Crew names for those people at the page's stores. Never saved in Redis. */
async function readNames(storeIds: string[], userIds: number[]): Promise<CrewNameRow[]> {
  if (userIds.length === 0) return []
  return prisma.harriEmployee.findMany({
    where: { storeId: { in: storeIds }, userId: { in: userIds } },
    select: { userId: true, firstName: true, lastName: true },
  })
}

async function readCrewRows(input: {
  storeIds: string[]
  ids: string[]
  accountStoreIds: string[]
  startDate: Date
  endDate: Date
}, startNames: (p: Promise<CrewNameRow[]>) => void): Promise<Omit<LaborCrew, "stores" | "names">> {
  const { storeIds, ids, accountStoreIds, startDate, endDate } = input

  const [shifts, alertRows] = await Promise.all([
    // isVirtual: false, as `loadLaborWeek` reads it: an unfilled slot is nobody's hours.
    prisma.harriShift.findMany({
      where: { storeId: { in: storeIds }, date: { gte: startDate, lte: endDate }, isVirtual: false, userId: { not: null } },
      select: { storeId: true, userId: true, minutes: true, weekStart: true },
    }),
    readHarriAlertRows(ids.join(","), startDate.toISOString(), endDate.toISOString()),
  ])
  const alerts = alertRows.map((a) => ({ storeId: a.storeId, userId: a.userId, alertCode: a.alertCode }))

  const weekStarts = [...new Set(shifts.map((s) => s.weekStart.getTime()))].map((t) => new Date(t))
  const people = [...new Set(shifts.map((s) => s.userId))].filter((id): id is number => id !== null)
  // Started now so it runs beside the week totals; awaited by the caller,
  // outside the cache. The no-op catch only stops an unhandled rejection if the
  // week totals throw first; the caller's await still sees any error.
  const names = readNames(storeIds, crewUserIds(shifts, alerts))
  names.catch(() => {})
  startNames(names)

  const weekRows =
    weekStarts.length === 0
      ? []
      : await prisma.harriShift.groupBy({
          by: ["userId", "weekStart"],
          where: {
            storeId: { in: accountStoreIds },
            weekStart: { in: weekStarts },
            userId: { in: people },
            isVirtual: false,
          },
          _sum: { minutes: true },
        })

  return {
    shifts: shifts.map((s) => ({ storeId: s.storeId, userId: s.userId, minutes: s.minutes, weekStart: s.weekStart.toISOString().slice(0, 10) })),
    weeks: weekRows.flatMap((w) =>
      w.userId === null
        ? []
        : [{ userId: w.userId, weekStart: w.weekStart.toISOString().slice(0, 10), minutes: w._sum.minutes ?? 0 }],
    ),
    alerts,
  }
}
