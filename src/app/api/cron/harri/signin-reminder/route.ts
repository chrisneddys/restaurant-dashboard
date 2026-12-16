import { NextResponse } from "next/server"
import { withCronAuth } from "@/lib/cron-auth"
import { prisma } from "@/lib/prisma"
import { sendEmail } from "@/lib/checks/email"
import { findRecentSuccess, withJobRun } from "@/lib/monitoring/job-run"
import { signinCountdown, signinReminderEmail, SIGNIN_AGE_JOB } from "@/lib/harri-rotation-health"
import { logger } from "@/lib/logger"

const REMINDER_JOB = "harri.signin-reminder"
/** One email a day: a second heartbeat the same day (the backup schedule) sends nothing. */
const ONCE_A_DAY_MS = 20 * 60 * 60 * 1000

/**
 * The owner's Harri sign-in countdown email (#383). Called by the daily Harri
 * heartbeat (GitHub Actions) from day 22 after a renewal. Reads the renewal
 * date the heartbeat recorded, and emails the account's report addresses
 * (the owners' own list, `Account.checkReportEmails`) of every account with
 * a store on Harri, at most once a day. Cron only.
 */
export const POST = withCronAuth(async () => {
  const last = await prisma.jobRun.findFirst({
    where: { jobName: SIGNIN_AGE_JOB, status: "SUCCESS" },
    orderBy: { startedAt: "desc" },
    select: { metadata: true },
  })
  const renewedAt = (last?.metadata as { renewedAt?: unknown } | null)?.renewedAt
  const countdown = typeof renewedAt === "string" ? signinCountdown(renewedAt) : null
  if (!countdown) return NextResponse.json({ sent: false, reason: "no renewal date recorded yet" })
  if (!countdown.remind) return NextResponse.json({ sent: false, reason: countdown.words })
  if (await findRecentSuccess(REMINDER_JOB, { withinMs: ONCE_A_DAY_MS })) {
    return NextResponse.json({ sent: false, reason: "already emailed today", words: countdown.words })
  }

  const accounts = await prisma.account.findMany({
    where: { stores: { some: { harriBrands: { some: { active: true } } } } },
    select: { id: true, checkReportEmails: true },
  })
  const lists = accounts.map((a) => ({ id: a.id, to: [...new Set(a.checkReportEmails)] })).filter((a) => a.to.length > 0)
  if (lists.length === 0) return NextResponse.json({ sent: false, reason: "no owner email on file" })

  // One email per account: an owner never sees another account's addresses.
  const email = signinReminderEmail(countdown)
  const result = await withJobRun(REMINDER_JOB, { triggeredBy: "cron", metadata: { daysLeft: countdown.daysLeft } }, async ({ addRows }) => {
    const results = await Promise.all(lists.map((a) => sendEmail({ to: a.to, ...email })))
    const failed = results.filter((r) => !r.ok)
    if (failed.length > 0) throw new Error(`reminder not sent: ${failed.map((r) => (r.ok ? "" : r.reason)).join("; ")}`)
    addRows(lists.length)
    return { ok: true }
  }).catch((err: unknown) => {
    logger.error("[harri.signin-reminder]", err)
    return null
  })
  return NextResponse.json({ sent: Boolean(result?.ok), words: countdown.words })
})
