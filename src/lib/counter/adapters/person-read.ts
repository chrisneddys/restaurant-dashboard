import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { getAccountStores } from "@/lib/account-stores"
import { recordCounts } from "@/lib/checks/data"
import { isStepMark } from "@/lib/checks/help"
import { shortStoreName } from "@/lib/checks/names"
import { dayToDb, dbToDay } from "@/lib/checks/time"
import type { CheckKindName } from "@/lib/checks/time"
import { fullName, personKeysOf } from "@/lib/counter/write-ups"
import type { PersonCheck, PersonPunch, PersonShift } from "@/lib/counter/person-plain"

/**
 * Who a person is, and what the app holds about them over a span of days: the
 * published schedule, the punches Harri flagged, the checks they worked on.
 * Read by the person page, the write-up form's "What the app already knows"
 * and the action that saves an attachment, so the three name the same shift
 * the same way.
 *
 * Every read is bounded by `accountId` through the store.
 */

type AccountCrew = {
  id: string
  storeId: string
  store: string
  harriUserId: number | null
  name: string
  first: string
  active: boolean
  hasPin: boolean
}

/** Every crew row on the account, once per request. A few dozen rows. PINs never leave this function. */
export const loadAccountCrew = cache(async (accountId: string): Promise<AccountCrew[]> => {
  const rows = await prisma.crewMember.findMany({
    where: { store: { accountId } },
    select: {
      id: true, storeId: true, harriUserId: true, firstName: true, lastName: true, active: true, pin: true,
      store: { select: { name: true } },
    },
    orderBy: [{ active: "desc" }, { firstName: "asc" }, { lastName: "asc" }],
  })
  return rows.map((r) => ({
    id: r.id,
    storeId: r.storeId,
    store: shortStoreName(r.store.name),
    harriUserId: r.harriUserId,
    name: fullName(r.firstName, r.lastName),
    first: r.firstName.trim(),
    active: r.active,
    hasPin: r.pin !== null,
  }))
})

export type Person = {
  /** The id their page is at. */
  id: string
  name: string
  first: string
  harriUserId: number | null
  /** Their crew row at each store. Empty for someone only Harri knows. */
  crew: AccountCrew[]
}

const HARRI_ID = /^harri-(\d{1,9})$/

/** The person behind a page id: a crew row's id, or `harri-<userId>`. Null when the account has no such person. */
export async function resolvePerson(accountId: string, id: string): Promise<Person | null> {
  const all = await loadAccountCrew(accountId)
  const harri = HARRI_ID.exec(id)
  const userId = harri ? Number(harri[1]) : null
  const row = userId !== null ? all.find((c) => c.harriUserId === userId) : all.find((c) => c.id === id)
  if (row) {
    const keys = personKeysOf(all.map((c) => ({ harriUserId: c.harriUserId, personName: c.name, crewMemberId: c.id })))
    const key = keys[all.indexOf(row)]
    const crew = all.filter((_, i) => keys[i] === key)
    // The row they were opened by first: a write-up started here is about that store.
    crew.sort((a, b) => Number(b === row) - Number(a === row))
    return { id: row.id, name: row.name, first: row.first, harriUserId: crew.find((c) => c.harriUserId !== null)?.harriUserId ?? null, crew }
  }
  if (userId === null) return null
  // Scheduled in Harri but not on a crew list: the roster still has the name.
  const known = await prisma.harriEmployee.findFirst({
    where: { userId, store: { accountId } },
    select: { firstName: true, lastName: true },
  })
  if (!known) return null
  const name = fullName(known.firstName, known.lastName)
  return { id, name, first: known.firstName?.trim() || name, harriUserId: userId, crew: [] }
}

export type PersonActivity = { shifts: PersonShift[]; punches: PersonPunch[]; checks: PersonCheck[] }

/** Everything over `fromDay`..`toDay`, in one round of parallel reads. */
export async function loadPersonActivity(opts: {
  accountId: string
  person: Pick<Person, "harriUserId" | "crew">
  fromDay: string
  toDay: string
}): Promise<PersonActivity> {
  const { accountId, person } = opts
  const range = { gte: dayToDb(opts.fromDay), lte: dayToDb(opts.toDay) }
  const crewIds = person.crew.map((c) => c.id)
  const crewStores = [...new Set(person.crew.map((c) => c.storeId))]
  const userId = person.harriUserId

  const [stores, shifts, alerts, marks, submissions, closures] = await Promise.all([
    getAccountStores(accountId),
    userId === null
      ? []
      : prisma.harriShift.findMany({
          where: { userId, isVirtual: false, date: range, store: { accountId } },
          select: { id: true, storeId: true, date: true, startTime: true, endTime: true, minutes: true },
          orderBy: { startTime: "desc" },
        }),
    userId === null
      ? []
      : prisma.harriTimekeepingAlert.findMany({
          where: { userId, date: range, store: { accountId } },
          select: { id: true, storeId: true, date: true, alertCode: true, timeDiffSec: true },
          orderBy: { alertTime: "desc" },
        }),
    crewIds.length === 0
      ? []
      : prisma.checkMark.findMany({
          where: { storeId: { in: crewStores }, businessDate: range, crewMemberId: { in: crewIds }, store: { accountId } },
          select: { storeId: true, kind: true, businessDate: true, itemId: true, done: true, note: true },
          orderBy: { at: "asc" },
        }),
    crewIds.length === 0
      ? []
      : prisma.checkSubmission.findMany({
          where: { storeId: { in: crewStores }, businessDate: range, store: { accountId } },
          select: { storeId: true, kind: true, businessDate: true, content: true },
        }),
    crewIds.length === 0
      ? []
      : prisma.checkClosure.findMany({
          where: { storeId: { in: crewStores }, businessDate: range, store: { accountId } },
          select: { storeId: true, businessDate: true },
        }),
  ])

  const nameOf = new Map(stores.map((s) => [s.id, shortStoreName(s.name)]))
  const checks = new Map<string, PersonCheck & { items: Map<string, { done: boolean; note: boolean }> }>()
  for (const m of marks) {
    if (isStepMark(m.itemId)) continue
    const day = dbToDay(m.businessDate)
    const key = `${m.storeId}:${m.kind}:${day}`
    const c =
      checks.get(key) ??
      { storeId: m.storeId, store: nameOf.get(m.storeId) ?? "", kind: m.kind as CheckKindName, day, done: 0, notes: 0, missed: [], items: new Map() }
    c.items.set(m.itemId, { done: m.done, note: Boolean(m.note) })
    checks.set(key, c)
  }
  // Nothing was owed on a day marked closed, so nothing was missed.
  const closed = new Set(closures.map((c) => `${c.storeId}:${dbToDay(c.businessDate)}`))
  for (const s of submissions) {
    if (closed.has(`${s.storeId}:${dbToDay(s.businessDate)}`)) continue
    const c = checks.get(`${s.storeId}:${s.kind}:${dbToDay(s.businessDate)}`)
    if (c) c.missed = recordCounts(s.content).missed.map((t) => t.item)
  }

  return {
    shifts: shifts.map((s) => ({
      id: s.id,
      storeId: s.storeId,
      store: nameOf.get(s.storeId) ?? "",
      day: dbToDay(s.date),
      start: s.startTime.toISOString(),
      end: s.endTime.toISOString(),
      minutes: s.minutes,
    })),
    punches: alerts.map((a) => ({
      id: a.id,
      storeId: a.storeId,
      store: nameOf.get(a.storeId) ?? "",
      day: dbToDay(a.date),
      code: a.alertCode,
      lateMin: a.timeDiffSec === null ? null : Math.round(Math.abs(a.timeDiffSec) / 60),
    })),
    checks: [...checks.values()]
      .map(({ items, ...c }) => {
        const all = [...items.values()]
        return { ...c, done: all.filter((i) => i.done).length, notes: all.filter((i) => i.note).length }
      })
      .sort((a, b) => b.day.localeCompare(a.day) || a.kind.localeCompare(b.kind)),
  }
}
