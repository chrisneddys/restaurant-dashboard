/**
 * Harri team-directory refresh.
 *
 * Resolves Harri user_ids to first/last names so the labor dashboard can
 * render "Vardan A." instead of "user #1135033". Designed for a monthly
 * cron — names change rarely and the bulk-users endpoint is the only path
 * that sends a Harri API call from this codebase outside the labor sync.
 *
 * The labor sync (src/lib/harri-labor-sync.ts) intentionally does NOT call
 * this — keep the hourly hot path fast.
 */

import { prisma } from "@/lib/prisma"
import { withJobRun } from "@/lib/monitoring/job-run"
import { buildTeamUsersUrl, harriFetch, type HarriUser } from "@/lib/harri"
import { harriIsActive, syncCrewFromHarri } from "@/lib/checks/setup"
import { normalizeUsPhone } from "@/lib/checks/text"
import {
  dedupeByKey,
  upsertChangedRows,
  type ChangedUpsertSpec,
  type UpsertRow,
} from "@/lib/upsert-changed"

const CHUNK_SIZE = 10

type RefreshHarriEmployeesTrigger =
  | "cron"
  | "manual"
  | "webhook"
  | "github-actions"
  | "internal"

type RefreshHarriEmployeesOpts = {
  storeId: string
  brandId: number
  triggeredBy: RefreshHarriEmployeesTrigger
}

type RefreshHarriEmployeesResult = {
  requested: number
  fetched: number
  /** Rows sent to the database (new, changed or unchanged). */
  upserted: number
  /** Rows actually inserted or updated; `syncedAt` moves only on these. */
  changed: number
}

/** @@unique([storeId, userId]) */
const HARRI_EMPLOYEE_UPSERT: ChangedUpsertSpec = {
  table: "HarriEmployee",
  conflict: [
    { name: "storeId", type: "text" },
    { name: "userId", type: "int" },
  ],
  values: [
    { name: "brandId", type: "int" },
    { name: "employeeId", type: "int" },
    { name: "firstName", type: "text" },
    { name: "lastName", type: "text" },
    { name: "email", type: "text" },
    { name: "phone", type: "text" },
    { name: "status", type: "text" },
  ],
  touch: "syncedAt",
}

export async function refreshHarriEmployees(
  opts: RefreshHarriEmployeesOpts
): Promise<RefreshHarriEmployeesResult> {
  const { storeId, brandId, triggeredBy } = opts

  return withJobRun(
    "harri-employee-sync",
    { storeId, triggeredBy, metadata: { brandId } },
    async ({ addRows, markPartial }) => {
      // Pull every userId we've ever seen in alerts for this store. Distinct
      // gives us a stable, bounded list — no need to paginate the directory.
      const seen = await prisma.harriTimekeepingAlert.findMany({
        where: { storeId },
        distinct: ["userId"],
        select: { userId: true },
      })
      // Plus everyone scheduled in the last 60 days. Store checks need the
      // whole crew, not only the people who ever triggered a clock-in alert.
      const scheduled = await prisma.harriShift.findMany({
        where: {
          storeId,
          userId: { not: null },
          date: { gte: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000) },
        },
        distinct: ["userId"],
        select: { userId: true },
      })
      // Plus everyone still active here. Someone off the schedule for months
      // would otherwise never be asked about again.
      const [known, crew] = await Promise.all([
        prisma.harriEmployee.findMany({ where: { storeId }, select: { userId: true, status: true } }),
        prisma.crewMember.findMany({
          where: { storeId, source: "HARRI", active: true, harriUserId: { not: null } },
          select: { harriUserId: true },
        }),
      ])
      const active = known.filter((e) => harriIsActive(e.status)).map((e) => e.userId)
      const userIds = [
        ...new Set([
          ...active,
          ...crew.map((c) => c.harriUserId).filter((n): n is number => n !== null),
          ...seen.map((r) => r.userId),
          ...scheduled.map((r) => r.userId).filter((n): n is number => n !== null),
        ]),
      ].filter((n) => Number.isFinite(n) && n > 0)

      if (userIds.length === 0) {
        return { requested: 0, fetched: 0, upserted: 0, changed: 0 }
      }

      let fetched = 0
      let chunksFailed = 0
      let lastError = ""
      const employees: UpsertRow[] = []
      const answered: number[] = []
      let short = 0
      const back = new Set<number>()
      for (let i = 0; i < userIds.length; i += CHUNK_SIZE) {
        const chunk = userIds.slice(i, i + CHUNK_SIZE)
        let payload: { data?: HarriUser[] }
        try {
          payload = await harriFetch<{ data?: HarriUser[] }>(buildTeamUsersUrl(brandId, chunk))
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          chunksFailed++
          lastError = msg.slice(0, 200)
          console.warn(`[harri.employees] chunk failed for ${chunk.join(",")}: ${msg.slice(0, 200)}`)
          continue
        }
        const users = payload.data ?? []
        fetched += users.length
        // A request answered for only a few says nothing about the rest of it.
        if (users.length * 2 >= chunk.length) answered.push(...chunk)
        else short++

        for (const u of users) {
          if (!u.id || !Number.isFinite(u.id)) continue
          back.add(u.id)
          const phone =
            typeof u.phone === "string" || typeof u.phone === "number" ? normalizeUsPhone(String(u.phone)) : null
          employees.push({
            storeId,
            userId: u.id,
            brandId,
            employeeId: u.employee_id ?? null,
            firstName: u.first_name ?? null,
            lastName: u.last_name ?? null,
            email: u.email ?? null,
            phone,
            status: u.status ?? null,
          })
        }
      }

      // Not one person came back: the staff list has stopped loading, which a
      // success row used to hide (#455).
      if (fetched === 0) {
        throw new Error(`Harri sent nobody for ${userIds.length} people asked for${lastError ? `: ${lastError}` : ""}`)
      }
      if (chunksFailed > 0) {
        markPartial(`${chunksFailed} of ${Math.ceil(userIds.length / CHUNK_SIZE)} staff list requests failed: ${lastError}`)
      }

      // One bulk write that only touches new or changed people (last
      // sighting of a user wins, as the per-row upserts did).
      const rows = dedupeByKey(employees, (r) => String(r.userId))
      const upserted = rows.length
      const changed = await upsertChangedRows(prisma, HARRI_EMPLOYEE_UPSERT, rows)

      // Asked about, answered, and not on the list: no longer on this store's
      // team.
      const was = new Set(active)
      const gone = answered.filter((id) => was.has(id) && !back.has(id))
      if (gone.length > 0) {
        await prisma.harriEmployee.updateMany({ where: { storeId, userId: { in: gone } }, data: { status: "INACTIVE" } })
      }
      if (short > 0 && chunksFailed === 0) markPartial(`Harri left most people out of ${short} staff list requests; nobody in them was changed`)

      addRows(upserted)
      // Store checks: new people get a PIN, people who left lose theirs. The
      // roster above is already written; a crew-sync failure must not mark
      // this job failed, and the next run (or the owner's Sync) retries it.
      await syncCrewFromHarri(storeId).catch((err) => {
        console.error("[harri-employee-sync] crew sync failed", storeId, err)
      })
      return { requested: userIds.length, fetched, upserted, changed }
    }
  )
}
