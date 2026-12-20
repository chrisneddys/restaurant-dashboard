import "server-only"
import { accountId, pool } from "@/lib/db"
import { buildPeople, type BoardPerson, type CrewSource, type PersonRow } from "@/lib/leaders"

export type LeaderStore = { id: string; name: string; color: string }
export type LeaderSeatRow = { storeId: string; role: string; slot: number; personKey: string | null; note: string }
export type LeadersData = { stores: LeaderStore[]; people: BoardPerson[]; seats: LeaderSeatRow[] }

/** How far back a Harri shift or punch still says what someone's job is. */
const JOB_DAYS = 120

export function shortStoreName(name: string): string {
  return name.replace(/^chris\s*n\s*edd(y|ie)'?s\s*[-–·:]\s*/i, "").trim() || name
}

/**
 * Everything the board shows, for the one account this app serves: its active
 * stores, everyone who could sit in a seat, and the seats. Every query filters
 * by that account (store-owned rows through a join on "Store").
 */
export async function loadLeaders(): Promise<LeadersData> {
  const acc = accountId()
  const stores = (
    await pool.query<{ id: string; name: string }>(`SELECT "id","name" FROM "Store" WHERE "accountId" = $1 AND "isActive" ORDER BY "name" ASC`, [acc])
  ).rows
  if (stores.length === 0) return { stores: [], people: [], seats: [] }
  const ids = stores.map((s) => s.id)
  const since = new Date(Date.now() - JOB_DAYS * 86_400_000)
  const [crew, jobs, saved, seats] = await Promise.all([
    pool.query<{ storeId: string; firstName: string; lastName: string | null; harriUserId: number | null }>(
      `SELECT c."storeId", c."firstName", c."lastName", c."harriUserId"
       FROM "CrewMember" c JOIN "Store" s ON s."id" = c."storeId"
       WHERE c."active" AND s."accountId" = $1 AND c."storeId" = ANY($2)`,
      [acc, ids],
    ),
    pool.query<{ storeId: string; userId: number; positionName: string }>(
      `SELECT DISTINCT x."storeId", x."userId", x."positionName"
       FROM (
         SELECT "storeId", "userId", "positionName" FROM "HarriShift" WHERE "userId" IS NOT NULL AND "date" >= $2
         UNION
         SELECT "storeId", "userId", "positionName" FROM "HarriTimekeepingAlert" WHERE "date" >= $2
       ) x
       JOIN "Store" s ON s."id" = x."storeId"
       WHERE s."accountId" = $1 AND x."positionName" IS NOT NULL`,
      [acc, since],
    ),
    pool.query<PersonRow>(
      `SELECT "nameKey","name","addedByHand","isOwner",COALESCE("storeIds", ARRAY[]::text[]) AS "storeIds","job","scores","note" FROM "LeaderPerson" WHERE "accountId" = $1`,
      [acc],
    ),
    pool.query<{ storeId: string; role: string; slot: number; personKey: string | null; note: string | null }>(
      `SELECT l."storeId", l."role", l."slot", l."personKey", l."note"
       FROM "LeaderSeat" l JOIN "Store" s ON s."id" = l."storeId" WHERE s."accountId" = $1`,
      [acc],
    ),
  ])
  const jobsOf = new Map<string, string[]>()
  for (const j of jobs.rows) {
    const k = `${j.storeId}:${j.userId}`
    jobsOf.set(k, [...(jobsOf.get(k) ?? []), j.positionName])
  }
  const sources: CrewSource[] = crew.rows.map((c) => ({
    storeId: c.storeId,
    firstName: c.firstName,
    lastName: c.lastName,
    jobs: c.harriUserId == null ? [] : (jobsOf.get(`${c.storeId}:${c.harriUserId}`) ?? []),
  }))
  const people = buildPeople(sources, saved.rows, ids)
  // Someone who left the crew list and was never scored has no face any
  // more: their seat shows (and counts) as open.
  const known = new Set(people.map((p) => p.key))
  return {
    stores: stores.map((s, i) => ({ id: s.id, name: shortStoreName(s.name), color: `var(--ct-store-${(i % 3) + 1})` })),
    people,
    seats: seats.rows.map((s) => ({ ...s, personKey: s.personKey && known.has(s.personKey) ? s.personKey : null, note: s.note ?? "" })),
  }
}
