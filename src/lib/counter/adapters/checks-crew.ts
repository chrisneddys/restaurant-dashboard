import { getAccountStores } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"
import { checkLink } from "@/lib/checks/crew"
import { emailConfigured } from "@/lib/checks/email"
import { shortStoreName } from "@/lib/checks/names"
import { addDays, dayToDb, dbToDay, todayLA } from "@/lib/checks/time"
import { lastCheckWords, type CrewPerson, type CrewSpot, type HarriState } from "@/lib/checks/crew-people"
import { classify, guardSection, type StreamedSections } from "./types"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * Store checks, Crew & PINs: everyone at every store, read once. The store
 * tabs, the search and the picked person are all worked out in the browser
 * from this one answer. Every read is filtered by `accountId`.
 */

export type CrewPageData = {
  stores: Array<{ id: string; name: string }>
  people: CrewPerson[]
  harri: HarriState[]
  emailReady: boolean
  /** The last 14 business days, oldest first, today last. */
  days: string[]
}
export type CrewPageSections = { crew: SectionData<CrewPageData> }

const DAYS = 14
/** How far back "last check" looks, so the read stays bounded. */
const LOOK_BACK_DAYS = 365
/** Someone Harri sent this recently, with no check yet, is marked as new. */
const NEW_FOR_MS = 7 * 86_400_000

type WorkRow = { id: string; kind: string; last: Date; days: Date[] | null }
type HarriRow = { id: string; linked: boolean; roster: Date | null; run: Date | null }

export function getChecksCrewPageSectionPromises(opts: { accountId: string; now: Date }): StreamedSections<CrewPageSections> {
  return {
    crew: guardSection(
      classify(() => loadCrew(opts.accountId, opts.now), {
        retryAction: "checks.crew",
        isEmpty: (d) => d.stores.length === 0,
        emptyReason: "no_stores",
      }),
      "checks.crew",
    ),
  }
}

async function loadCrew(accountId: string, now: Date): Promise<CrewPageData> {
  const today = todayLA(now)
  const from = addDays(today, 1 - DAYS)
  const [stores, crew, work, harri] = await Promise.all([
    // The request's one store read, usually already made by the page frame.
    getAccountStores(accountId),
    prisma.crewMember.findMany({
      where: { store: { accountId, isActive: true } },
      orderBy: [{ firstName: "asc" }, { lastName: "asc" }, { id: "asc" }],
      select: {
        id: true, storeId: true, source: true, harriUserId: true, firstName: true, lastName: true, email: true, phone: true,
        pin: true, active: true, canCount: true, inactiveReason: true, pinEmailedAt: true, createdAt: true,
      },
    }),
    loadWork(accountId, dayToDb(from), dayToDb(addDays(today, -LOOK_BACK_DAYS))),
    loadHarri(accountId),
  ])

  const workOf = new Map<string, WorkRow[]>()
  for (const w of work) workOf.set(w.id, [...(workOf.get(w.id) ?? []), w])
  const storeOf = new Map(stores.map((s) => [s.id, s]))

  // One person at two stores is two rows with the same Harri id: show them once.
  const groups = new Map<string, typeof crew>()
  for (const c of crew) {
    if (!storeOf.has(c.storeId)) continue
    const key = c.harriUserId === null ? c.id : `harri-${c.harriUserId}`
    groups.set(key, [...(groups.get(key) ?? []), c])
  }

  const people = [...groups.values()].map((rows): CrewPerson => {
    const mine = rows.flatMap((r) => workOf.get(r.id) ?? [])
    const last = mine
      .map((w) => ({ day: dbToDay(w.last), kind: w.kind }))
      .sort((a, b) => b.day.localeCompare(a.day) || (a.kind === "EVENING" ? -1 : 1))[0]
    const worked = (kind: string) => [...new Set(mine.filter((w) => w.kind === kind).flatMap((w) => (w.days ?? []).map(dbToDay)))].sort()
    const oldest = Math.min(...rows.map((r) => r.createdAt.getTime()))
    const spots = rows
      .map((r): CrewSpot => {
        const store = storeOf.get(r.storeId)!
        return {
          crewId: r.id,
          storeId: r.storeId,
          store: shortStoreName(store.name),
          pin: r.pin,
          active: r.active,
          canCount: r.canCount,
          offReason: r.inactiveReason,
          emailedAt: r.pinEmailedAt ? r.pinEmailedAt.toISOString() : null,
          phone: r.phone ?? "",
          email: r.email ?? "",
          link: store.checkCode ? checkLink(store.checkCode) : "",
        }
      })
      .sort((a, b) => a.store.localeCompare(b.store))
    const has = (pick: (r: (typeof rows)[number]) => string | null) => rows.map(pick).find(Boolean) ?? ""
    return {
      id: spots[0].crewId,
      firstName: rows[0].firstName,
      lastName: rows[0].lastName ?? "",
      email: has((r) => r.email),
      phone: has((r) => r.phone),
      fromHarri: rows[0].source === "HARRI",
      isNew: rows[0].source === "HARRI" && !last && now.getTime() - oldest < NEW_FOR_MS,
      spots,
      last: last ? lastCheckWords(last.day, last.kind, today) : null,
      // Someone added over a year ago may have checks older than we look.
      longAgo: !last && now.getTime() - oldest > LOOK_BACK_DAYS * 86_400_000,
      mornings: worked("MORNING"),
      nights: worked("EVENING"),
    }
  })

  return {
    stores: stores.map((s) => ({ id: s.id, name: shortStoreName(s.name) })),
    people,
    harri: harri.map((h) => {
      const at = Math.max(h.roster?.getTime() ?? 0, h.run?.getTime() ?? 0)
      return { storeId: h.id, linked: h.linked, checkedMinAgo: at > 0 ? Math.max(1, Math.round((now.getTime() - at) / 60_000)) : null }
    }),
    emailReady: emailConfigured(),
    days: Array.from({ length: DAYS }, (_, i) => addDays(from, i)),
  }
}

/**
 * Who worked on which checks: anyone who ticked a task, or pressed Submit.
 * One grouped read for the whole account, a row per person and check kind.
 */
function loadWork(accountId: string, from: Date, since: Date): Promise<WorkRow[]> {
  return prisma.$queryRaw<WorkRow[]>`
    SELECT w.id, w.kind, max(w.day) AS last,
           array_agg(DISTINCT w.day) FILTER (WHERE w.day >= ${from}::date) AS days
      FROM (
        SELECT DISTINCT m."crewMemberId" AS id, m.kind::text AS kind, m."businessDate" AS day
          FROM "CheckMark" m JOIN "Store" s ON s.id = m."storeId"
         WHERE s."accountId" = ${accountId} AND m."crewMemberId" IS NOT NULL AND m.done AND m."businessDate" >= ${since}::date
        UNION
        SELECT b."crewMemberId", b.kind::text, b."businessDate"
          FROM "CheckSubmission" b JOIN "Store" s ON s.id = b."storeId"
         WHERE s."accountId" = ${accountId} AND b."crewMemberId" IS NOT NULL AND b."businessDate" >= ${since}::date
      ) w
     GROUP BY w.id, w.kind`
}

/**
 * Whether each store is linked to Harri, and when its crew list was last
 * looked at. The sync writes only people who changed, so a person's own
 * `syncedAt` says when the list last changed; the job log says when it was
 * last checked, and only a run that read people counts.
 */
function loadHarri(accountId: string): Promise<HarriRow[]> {
  return prisma.$queryRaw<HarriRow[]>`
    SELECT s.id,
           EXISTS (SELECT 1 FROM "HarriBrand" b WHERE b."storeId" = s.id AND b.active) AS linked,
           (SELECT max(e."syncedAt") FROM "HarriEmployee" e WHERE e."storeId" = s.id) AS roster,
           (SELECT coalesce(j."completedAt", j."startedAt") FROM "JobRun" j
             WHERE j."jobName" = 'harri-employee-sync' AND j."storeId" = s.id AND j.status IN ('SUCCESS', 'PARTIAL') AND j."rowsWritten" > 0
             ORDER BY j."startedAt" DESC LIMIT 1) AS run
      FROM "Store" s
     WHERE s."accountId" = ${accountId} AND s."isActive"
     ORDER BY s.name`
}
