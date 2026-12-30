import { NextRequest, NextResponse } from "next/server"
import { withCronAuth } from "@/lib/cron-auth"
import { logger } from "@/lib/logger"
import {
  alreadySent, emailWeek, inSendWindow, inventoryEmailRecipients, isEmailAddress, sendWindow,
} from "@/lib/inventory/weekly-email"
import {
  buildWeeklyInventoryEmail, emailAccounts, loadEmailRuns, sendWeeklyInventoryEmail,
} from "@/lib/inventory/weekly-email-send"

/** Long enough for every store's week to be read and mailed. In the file, not `vercel.json`: a one-route entry there lost to the general 10 s one, and Monday's emails were cut off (#433). */
export const maxDuration = 60

/**
 * The weekly inventory email (owner, 2026-12-16/17): every Monday morning,
 * one email per account with each store's week that just ended.
 *
 * Called hourly on Monday mornings by `.github/workflows/inventory-email.yml`
 * (GitHub's schedule is unreliable here, so it asks several times). The
 * scheduled send:
 *  - only goes out from Monday 8:00 am LA to Wednesday 4:00 am LA for the
 *    week that just ended (`sendWindow`); any other time it answers
 *    `{ skipped: "outside-window" }` without touching the database;
 *  - skips an account that has never finished an inventory at any store
 *    (`emailAccounts`' `finishedOnly`), so a demo or empty account never
 *    mails the owner; an account whose stores have not done last week's
 *    inventory still gets it, saying so;
 *  - goes at most once per account and week: each send is a JobRun of
 *    `inventory.weekly-email` with `{ accountId, week }` in its metadata, and
 *    a SUCCESS (or a RUNNING one under ten minutes old) for that pair stops
 *    the next call (`alreadySent`). A failed send is recorded as FAILURE and
 *    the next hourly call tries again.
 *
 * Who: `INVENTORY_EMAIL_TO`, else `DEFAULT_INVENTORY_EMAIL_TO`. From: the
 * checks emails' sender (`CHECKS_EMAIL_FROM`, else `EMAIL_FROM`).
 *
 * Manual, with the cron bearer or an owner's session (an owner only ever gets
 * their own account):
 *  - `?dry=1`: build it and answer `{ week, emails: [{ accountId, subject,
 *    html, text }] }`, sending nothing (GET or POST). `&view=html` answers the
 *    first email's HTML as a page.
 *  - `?force=1&to=<email>`: send it now to that one address, whatever the
 *    time and whether or not the week's email already went. Recorded with
 *    `forced: true`, so it never stands in for the weekly send.
 *  - `&account=<id>` (cron bearer only) narrows either to one account.
 */
async function handle(req: NextRequest, ctx: { fromCron: boolean; accountId: string | null }, method: "GET" | "POST"): Promise<Response> {
  const q = new URL(req.url).searchParams
  const dry = q.get("dry") === "1"
  const force = q.get("force") === "1"
  if (method === "GET" && !dry) return NextResponse.json({ error: "GET only builds a dry run (?dry=1); sending is POST" }, { status: 405 })

  const now = new Date()
  const week = emailWeek(now)
  const asked = q.get("account")
  const accounts = ctx.accountId ? [ctx.accountId] : asked ? [asked] : null

  if (dry) {
    const ids = accounts ?? (await emailAccounts())
    const built = await Promise.all(ids.map(async (accountId) => ({ accountId, email: await buildWeeklyInventoryEmail(accountId, week) })))
    const emails = built.flatMap((b) => (b.email ? [{ accountId: b.accountId, ...b.email }] : []))
    if (q.get("view") === "html") {
      return emails[0]
        ? new Response(emails[0].html, { headers: { "content-type": "text/html; charset=utf-8" } })
        : NextResponse.json({ error: "No account with stores" }, { status: 404 })
    }
    return NextResponse.json({ dry: true, week: week.startDay, to: inventoryEmailRecipients(), emails })
  }

  if (force) {
    const to = q.get("to")
    if (!isEmailAddress(to)) return NextResponse.json({ error: "A forced send needs one address: ?force=1&to=<email>" }, { status: 400 })
    const ids = accounts ?? (await emailAccounts())
    const results = await Promise.all(
      ids.map((accountId) => sendWeeklyInventoryEmail({ accountId, week, to: [to.trim()], forced: true, triggeredBy: ctx.fromCron ? "github-actions" : "manual" })),
    )
    return NextResponse.json({ forced: true, week: week.startDay, results })
  }

  if (!inSendWindow(now)) {
    const { opens, closes } = sendWindow(emailWeek(now))
    return NextResponse.json({ skipped: "outside-window", week: week.startDay, opens: opens.toISOString(), closes: closes.toISOString() })
  }

  // The scheduled send skips an account that has never finished an inventory (`emailAccounts`).
  const [ids, runs] = await Promise.all([emailAccounts({ ids: accounts ?? undefined, finishedOnly: true }), loadEmailRuns(week)])
  const due = ids.filter((id) => !alreadySent(runs, id, week.startDay, now))
  if (due.length === 0) return NextResponse.json({ skipped: "already-sent", week: week.startDay })

  const to = inventoryEmailRecipients()
  const results = await Promise.all(
    due.map((accountId) => sendWeeklyInventoryEmail({ accountId, week, to, forced: false, triggeredBy: ctx.fromCron ? "github-actions" : "manual" })),
  )
  for (const r of results) {
    if (r.sent) continue
    if (r.failed) logger.error("[inventory.weekly-email] not sent", new Error(r.reason))
    else logger.warn("[inventory.weekly-email] nothing to send", { accountId: r.accountId, reason: r.reason })
  }
  // A send that failed turns the GitHub job red (`--fail-with-body`), so a missed email is seen the same morning (#486).
  const failed = results.some((r) => !r.sent && r.failed)
  return NextResponse.json({ week: week.startDay, results }, { status: failed ? 500 : 200 })
}

const OWNER_ONLY = { ownerFallback: { forbiddenMessage: "Only an owner can send the inventory email" } }

export const POST = withCronAuth((req, ctx) => handle(req, ctx, "POST"), OWNER_ONLY)
export const GET = withCronAuth((req, ctx) => handle(req, ctx, "GET"), OWNER_ONLY)
