import { getAccountStores } from "@/lib/account-stores"
import { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { shortStoreName } from "@/lib/checks/names"
import { storeAccent } from "@/lib/counter/inventory-plain"
import { buildPeople, type BoardPerson, type CrewSource } from "@/lib/counter/leaders"
import type { SectionData } from "@/lib/counter/section-data"
import { classify, guardSection, type StreamedSections } from "./types"

/**
 * Stores › Leaders: every store's seats, who sits in them, and everyone who
 * could. One load for all stores, scoped by `accountId` (the tenancy
 * boundary): crew through `store: { accountId }`, saved people by their own
 * `accountId`, seats through their store, and the Harri job names through a
 * join to "Store".
 */

export type LeaderStore = { id: string; name: string; color: string }
export type LeaderSeatRow = { storeId: string; role: string; slot: number; personKey: string | null; note: string }
export type LeadersData = { stores: LeaderStore[]; people: BoardPerson[]; seats: LeaderSeatRow[] }
export type LeadersSections = { board: SectionData<LeadersData> }

/** How far back a Harri shift or punch still says what someone's job is. */
const JOB_DAYS = 120

export async function loadLeaders(accountId: string): Promise<LeadersData | null> {
  const stores = await getAccountStores(accountId)
  if (stores.length === 0) return null
  const ids = stores.map((s) => s.id)
  const since = new Date(Date.now() - JOB_DAYS * 86_400_000)
  const [crew, jobs, saved, seats] = await Promise.all([
    prisma.crewMember.findMany({
      where: { active: true, storeId: { in: ids }, store: { accountId } },
      select: { storeId: true, firstName: true, lastName: true, harriUserId: true },
    }),
    prisma.$queryRaw<{ storeId: string; userId: number; positionName: string }[]>(Prisma.sql`
      SELECT DISTINCT x."storeId", x."userId", x."positionName"
      FROM (
        SELECT "storeId", "userId", "positionName" FROM "HarriShift" WHERE "userId" IS NOT NULL AND "date" >= ${since}
        UNION
        SELECT "storeId", "userId", "positionName" FROM "HarriTimekeepingAlert" WHERE "date" >= ${since}
      ) x
      JOIN "Store" s ON s."id" = x."storeId"
      WHERE s."accountId" = ${accountId} AND x."positionName" IS NOT NULL`),
    prisma.leaderPerson.findMany({
      where: { accountId },
      select: { nameKey: true, name: true, addedByHand: true, isOwner: true, storeIds: true, job: true, scores: true, note: true },
    }),
    prisma.leaderSeat.findMany({
      where: { store: { accountId } },
      select: { storeId: true, role: true, slot: true, personKey: true, note: true },
    }),
  ])
  const jobsOf = new Map<string, string[]>()
  for (const j of jobs) {
    const k = `${j.storeId}:${j.userId}`
    jobsOf.set(k, [...(jobsOf.get(k) ?? []), j.positionName])
  }
  const sources: CrewSource[] = crew.map((c) => ({
    storeId: c.storeId,
    firstName: c.firstName,
    lastName: c.lastName,
    jobs: c.harriUserId == null ? [] : (jobsOf.get(`${c.storeId}:${c.harriUserId}`) ?? []),
  }))
  const people = buildPeople(sources, saved, ids)
  // Someone who left the crew list and was never scored has no face any
  // more: their seat shows (and counts) as open.
  const known = new Set(people.map((p) => p.key))
  return {
    stores: stores.map((s, i) => ({ id: s.id, name: shortStoreName(s.name), color: storeAccent(i) })),
    people,
    seats: seats.map((s) => ({ ...s, personKey: s.personKey && known.has(s.personKey) ? s.personKey : null, note: s.note ?? "" })),
  }
}

export function getLeadersSectionPromises(opts: { accountId: string }): StreamedSections<LeadersSections> {
  return {
    board: guardSection(
      classify(() => loadLeaders(opts.accountId), {
        retryAction: "leaders.board",
        isEmpty: (d) => d === null,
        emptyReason: "no_stores",
      }) as Promise<SectionData<LeadersData>>,
      "leaders.board",
    ),
  }
}
