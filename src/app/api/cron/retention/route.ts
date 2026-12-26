import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { withCronAuth } from "@/lib/cron-auth"
import { withJobRun } from "@/lib/monitoring/job-run"
import { logger } from "@/lib/logger"
import { AGED_OUT_NOTE, anomalyHorizon } from "@/lib/anomaly-window"
import { purgeOldCheckPhotos } from "@/lib/checks/photo-retention"
import { rollOldUsageHours } from "@/lib/usage/retention"

export const maxDuration = 60

// Tables that grow unbounded (audit logs + per-day forecast rows) and the age
// past which their rows stop being useful. Deletes are date-bounded and run
// nightly, so steady-state each pass only trims one day's tail.
const POLICIES = [
  { table: "JobRun", dateColumn: "startedAt", retentionDays: 90 },
  { table: "ErrorEvent", dateColumn: "occurredAt", retentionDays: 90 },
  // Highest-volume writer here: one row per page view, written from the client
  // on every navigation. 90 days is what the engagement surfaces actually read.
  { table: "PageView", dateColumn: "enteredAt", retentionDays: 90 },
  // One row per service metric every two hours. Thirteen months keeps a
  // year-on-year comparison possible.
  { table: "ServiceUsage", dateColumn: "capturedAt", retentionDays: 400 },
] as const

const BATCH_SIZE = 5000
// Cap work per table per run so the very first pass over a large backlog can't
// exceed the function timeout. The next nightly run picks up where this left
// off; steady-state never approaches the cap.
const MAX_BATCHES = 50

/**
 * Delete rows older than `cutoff` from `table` in bounded batches. Returns the
 * number deleted and whether the per-run cap was hit (backlog remains).
 * Identifiers are hardcoded literals (never user input), so Prisma.raw is safe.
 */
async function purgeOldRows(
  table: string,
  dateColumn: string,
  cutoff: Date,
): Promise<{ deleted: number; capped: boolean }> {
  const ident = (name: string) => Prisma.raw(`"${name}"`)
  let deleted = 0

  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const n = await prisma.$executeRaw(Prisma.sql`
      DELETE FROM ${ident(table)}
      WHERE "id" IN (
        SELECT "id" FROM ${ident(table)}
        WHERE ${ident(dateColumn)} < ${cutoff}
        LIMIT ${BATCH_SIZE}
      )
    `)
    deleted += n
    if (n < BATCH_SIZE) return { deleted, capped: false }
  }

  return { deleted, capped: true }
}

/**
 * Nightly data-retention sweep. Trims unbounded audit/forecast tables so the
 * Neon database doesn't accumulate years of monitoring rows. Triggered by the
 * `.github/workflows/retention.yml` schedule (or a manual owner request).
 */
export const POST = withCronAuth(
  async (_request, { fromCron, accountId }) => {
    const startedAt = Date.now()
    try {
      const result = await withJobRun(
        "maintenance.retention",
        { triggeredBy: fromCron ? "cron" : "manual" },
        async ({ addRows }) => {
          const now = Date.now()
          const outcomes: Array<{
            table: string
            deleted: number
            capped: boolean
          }> = []

          for (const policy of POLICIES) {
            const cutoff = new Date(
              now - policy.retentionDays * 24 * 60 * 60 * 1000,
            )
            const { deleted, capped } = await purgeOldRows(
              policy.table,
              policy.dateColumn,
              cutoff,
            )
            addRows(deleted)
            outcomes.push({ table: policy.table, deleted, capped })
            if (capped) {
              logger.warn(
                `[cron/retention] ${policy.table} hit batch cap; backlog remains for next run`,
              )
            }
          }

          // Anomalies aren't deleted — they stay as history — but nothing ever
          // closed them, so the Decisions briefing accumulated an unbounded
          // "50 open anomalies" list whose oldest entry was three months old.
          // Age them out of the open feed instead.
          const expired = await prisma.anomalyEvent.updateMany({
            where: { status: "OPEN", occurredOn: { lt: anomalyHorizon() } },
            data: { status: "EXPIRED" },
          })
          addRows(expired.count)
          outcomes.push({
            table: "AnomalyEvent (expired)",
            deleted: expired.count,
            capped: false,
          })

          // The same for the alerts on Needs you, which already hides them past
          // this age: open but unseen is not open. Kept, and marked as closed
          // by the app, never as something the owner looked at.
          const agedOut = await prisma.alert.updateMany({
            where: {
              status: "OPEN",
              occurredOn: { lt: anomalyHorizon() },
              ...(accountId ? { store: { accountId } } : {}),
            },
            data: { status: "DISMISSED", explanation: AGED_OUT_NOTE },
          })
          addRows(agedOut.count)
          outcomes.push({ table: "Alert (closed by age)", deleted: agedOut.count, capped: false })

          // Crew check photos past the account's keep time (Store checks >
          // Links & email): files leave storage, the check records stay. An
          // owner running this by hand sweeps only their own account.
          const photoRuns = await purgeOldCheckPhotos({ now: new Date(now), accountId })
          for (const r of photoRuns) {
            addRows(r.photos)
            outcomes.push({ table: "Check photos (storage)", deleted: r.photos, capped: r.capped })
            if (r.capped) logger.warn("[cron/retention] check photos hit batch cap; backlog remains for next run")
            if (r.failed > 0 || r.error) {
              logger.error("[cron/retention] some check photos could not be deleted", { failed: r.failed, error: r.error })
            }
          }

          // Usage counts by the hour are kept 35 days, then added up by day.
          // Last, and unable to fail the job: the purges above have committed.
          try {
            const usageDays = await rollOldUsageHours(prisma)
            addRows(usageDays)
            outcomes.push({ table: "UsageHour (rolled into days)", deleted: usageDays, capped: false })
          } catch (err) {
            logger.warn("[cron/retention] usage hours not rolled into days; next run retries", err)
          }

          return outcomes
        },
      )

      return NextResponse.json({
        outcomes: result,
        totalDeleted: result.reduce((n, o) => n + o.deleted, 0),
        durationMs: Date.now() - startedAt,
      })
    } catch (err) {
      logger.error("[cron/retention] failed:", err)
      return NextResponse.json(
        {
          error: "retention failed",
          message: err instanceof Error ? err.message : String(err),
          durationMs: Date.now() - startedAt,
        },
        { status: 500 },
      )
    }
  },
  { ownerFallback: { forbiddenMessage: "Only owners can run retention cleanup" } },
)
