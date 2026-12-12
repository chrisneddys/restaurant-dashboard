// Sync-job health queries — global job status (getSyncs), the per-store
// readiness grid, the OtterOrder details backlog, and OtterStore sync
// freshness.

import { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { JOB_SCHEDULES, isOverdue } from "../job-schedules"

type SyncRow = {
  jobName: string
  lastRunAt: Date | null
  status: "RUNNING" | "SUCCESS" | "FAILURE" | "PARTIAL" | null
  rowsWritten: number | null
  durationMs: number | null
  overdue: boolean
  cadenceLabel: string
}

export async function getSyncs(storeId?: string | null): Promise<SyncRow[]> {
  // One DISTINCT ON pass over JobRun instead of a findFirst per known job —
  // same [jobName, startedAt DESC] index, single round trip. Jobs that have
  // never run still get a null row via the JOB_SCHEDULES left-merge below.
  const latest = await prisma.$queryRaw<
    {
      jobName: string
      startedAt: Date
      status: SyncRow["status"]
      rowsWritten: number | null
      durationMs: number | null
    }[]
  >`
    SELECT DISTINCT ON ("jobName")
      "jobName",
      "startedAt",
      status::text AS status,
      "rowsWritten",
      "durationMs"
    FROM "JobRun"
    ${storeId ? Prisma.sql`WHERE "storeId" = ${storeId}` : Prisma.empty}
    ORDER BY "jobName", "startedAt" DESC
  `
  const byJob = new Map(latest.map((r) => [r.jobName, r]))
  return Object.keys(JOB_SCHEDULES).map((jobName) => {
    const row = byJob.get(jobName)
    return {
      jobName,
      lastRunAt: row?.startedAt ?? null,
      status: row?.status ?? null,
      rowsWritten: row?.rowsWritten ?? null,
      durationMs: row?.durationMs ?? null,
      overdue: isOverdue(jobName, row?.startedAt ?? null),
      cadenceLabel: JOB_SCHEDULES[jobName].description,
    }
  })
}

// ───────────────────────────────────────────────────────────────────────
// Per-store readiness queries (P1c)
// Per-store JobRun rows are useless if the read path collapses across stores.
// These queries fan out: getSyncsByStore returns last run per (jobName,
// storeId), getPendingOrderDetails surfaces the OrderDetails backlog, and
// getStaleStores flags stores whose Otter sync hasn't completed recently.
// ───────────────────────────────────────────────────────────────────────

