import { NextResponse } from "next/server"
import { JobStatus } from "@/generated/prisma/client"
import { withCronAuth } from "@/lib/cron-auth"
import { runningStallMinutes } from "@/lib/monitoring/job-schedules"
import { groupLiveErrors, LIVE_ERROR_WINDOW_MS, type FailureRow } from "@/lib/monitoring/live-errors"
import { prisma } from "@/lib/prisma"

export const maxDuration = 60

/** Far above a normal two days (single figures); a flood needs only its newest rows to be named. */
const MAX_ROWS = 1000
/** Anyone can send these, so they are read apart: a flood of them must not push out real failures. */
const MAX_SIGNED_OUT = 200
const EVENT = { id: true, occurredAt: true, source: true, route: true, message: true, stack: true, userId: true, metadata: true } as const
const LIVE = { metadata: { path: ["live"], equals: true } }

const asObject = (v: unknown) =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null

/**
 * The last two days' failures, grouped by fault and safe to publish.
 * `.github/workflows/live-errors.yml` reads this and files the issues.
 *
 * Everything returned has been through `groupLiveErrors`: the caller's logs
 * are public, so raw messages never leave here.
 */
export const GET = withCronAuth(
  async () => {
    const now = new Date()
    const since = new Date(now.getTime() - LIVE_ERROR_WINDOW_MS)

    const [events, signedOut, jobs, turns] = await Promise.all([
      prisma.errorEvent.findMany({
        where: { occurredAt: { gte: since }, NOT: { source: "client", userId: null }, ...LIVE },
        orderBy: { occurredAt: "desc" },
        take: MAX_ROWS,
        select: EVENT,
      }),
      prisma.errorEvent.findMany({
        where: { occurredAt: { gte: since }, source: "client", userId: null, ...LIVE },
        orderBy: { occurredAt: "desc" },
        take: MAX_SIGNED_OUT,
        select: EVENT,
      }),
      prisma.jobRun.findMany({
        where: {
          startedAt: { gte: since },
          OR: [
            // A job GitHub started and that failed opens its own incident there.
            { status: { in: [JobStatus.FAILURE, JobStatus.PARTIAL] }, triggeredBy: { not: "github-actions" } },
            { status: JobStatus.RUNNING },
          ],
        },
        orderBy: { startedAt: "desc" },
        take: MAX_ROWS,
        select: { id: true, startedAt: true, jobName: true, status: true, errorMessage: true, errorStack: true },
      }),
      prisma.chatTurn.findMany({
        where: { occurredAt: { gte: since }, status: { in: ["ERROR", "TOOL_FAILED"] } },
        orderBy: { occurredAt: "desc" },
        take: MAX_ROWS,
        select: { id: true, occurredAt: true, status: true, errorMessage: true, toolErrors: true },
      }),
    ])

    const rows: FailureRow[] = [...events, ...signedOut].map((e) => ({
      origin: "ErrorEvent",
      id: e.id,
      at: e.occurredAt,
      source: e.source,
      route: e.route,
      message: e.message,
      stack: e.stack,
      trusted: e.source !== "client" || e.userId !== null,
      metadata: asObject(e.metadata),
    }))
    for (const j of jobs) {
      const stuck = j.status === JobStatus.RUNNING
      if (stuck && now.getTime() - j.startedAt.getTime() < runningStallMinutes(j.jobName) * 60_000) continue
      // A partial run with no reason is a sync that found nothing new.
      if (j.status === JobStatus.PARTIAL && !j.errorMessage) continue
      rows.push({
        origin: "JobRun",
        id: j.id,
        at: j.startedAt,
        source: stuck ? "job-stuck" : j.status === JobStatus.PARTIAL ? "job-partial" : "job",
        message: stuck ? "It started and never reported finishing" : (j.errorMessage ?? ""),
        stack: j.errorStack,
        trusted: true,
        metadata: { name: j.jobName },
      })
    }
    for (const t of turns) {
      const base = { origin: "ChatTurn" as const, id: t.id, at: t.occurredAt, trusted: true }
      if (t.status === "ERROR") {
        rows.push({ ...base, source: "chat", message: t.errorMessage ?? "" })
        continue
      }
      for (const [name, message] of Object.entries(asObject(t.toolErrors) ?? {})) {
        rows.push({ ...base, source: "chat-lookup", message: String(message), metadata: { name } })
      }
    }

    return NextResponse.json({ checkedAt: now.toISOString(), read: rows.length, errors: groupLiveErrors(rows) })
  },
  { unauthorized: { status: 403, error: "forbidden" } },
)
