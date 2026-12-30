import { NextRequest, NextResponse } from "next/server"
import { withCronAuth } from "@/lib/cron-auth"
import { logger } from "@/lib/logger"
import { alreadySent, emailWeek, inSendWindow, isEmailAddress, sendWindow } from "@/lib/inventory/weekly-email"
import { emailAccounts } from "@/lib/inventory/weekly-email-send"
import { priceWatchRecipients } from "@/lib/price-watch/email"
import { buildPriceWatchEmail, loadPriceWatchRuns, sendPriceWatchEmail } from "@/lib/price-watch/send"

/** Long enough for the web price look-ups before the send. In the file, not `vercel.json`: a one-route entry there lost to the general 10 s one, and Monday's emails were cut off (#433). */
export const maxDuration = 120

/**
 * The weekly price email (owner, 2026-12-19): every Monday morning, one email
 * per account with the prices that went up enough to be worth a call, what to
 * say, and where the same product is listed elsewhere. Always one page
 * (`src/lib/price-watch/email.ts`).
 *
 * Called on Monday mornings by `.github/workflows/price-watch-email.yml` and
 * the sync ticker. It keeps the inventory email's hours and its once-a-week
 * rule on purpose, so both arrive together:
 *  - only from Monday 8:00 am LA to Wednesday 4:00 am LA (`sendWindow`); any
 *    other time it answers `{ skipped: "outside-window" }` without touching
 *    the database;
 *  - at most once per account and week: each send is a JobRun of
 *    `prices.weekly-email` with `{ accountId, week }` in its metadata, and a
 *    SUCCESS (or a RUNNING one under ten minutes old) stops the next call. A
 *    failed send is FAILURE and the next call tries again;
 *  - an account with no priced item at all (demo, empty) gets nothing.
 *
 * Who: `PRICE_WATCH_EMAIL_TO`, else `DEFAULT_PRICE_WATCH_TO`. From: the
 * checks emails' sender.
 *
 * Manual, with the cron bearer or an owner's session (an owner only ever gets
 * their own account):
 *  - `?dry=1`: build it and answer `{ emails: [...] }`, sending nothing and
 *    doing no web look-up (GET or POST). `&view=html` answers the first
 *    email's HTML as a page.
 *  - `?force=1&to=<email>`: send it now to that one address, whatever the
 *    time. Recorded with `forced: true`, so it never stands in for the
 *    weekly send.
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
  const triggeredBy = ctx.fromCron ? ("github-actions" as const) : ("manual" as const)

  if (dry) {
    const ids = accounts ?? (await emailAccounts())
    const built = await Promise.all(ids.map(async (accountId) => ({ accountId, email: await buildPriceWatchEmail(accountId, now, { research: false }) })))
    const emails = built.flatMap((b) => (b.email ? [{ accountId: b.accountId, ...b.email }] : []))
    if (q.get("view") === "html") {
      return emails[0]
        ? new Response(emails[0].html, { headers: { "content-type": "text/html; charset=utf-8" } })
        : NextResponse.json({ error: "No account with priced items" }, { status: 404 })
    }
    return NextResponse.json({ dry: true, to: priceWatchRecipients(), emails })
  }

  if (force) {
    const to = q.get("to")
    if (!isEmailAddress(to)) return NextResponse.json({ error: "A forced send needs one address: ?force=1&to=<email>" }, { status: 400 })
    const ids = accounts ?? (await emailAccounts())
    const results = await Promise.all(ids.map((accountId) => sendPriceWatchEmail({ accountId, week: week.startDay, now, to: [to.trim()], forced: true, triggeredBy })))
    return NextResponse.json({ forced: true, results })
  }

  if (!inSendWindow(now)) {
    const { opens, closes } = sendWindow(week)
    return NextResponse.json({ skipped: "outside-window", opens: opens.toISOString(), closes: closes.toISOString() })
  }

  const [ids, runs] = await Promise.all([emailAccounts({ ids: accounts ?? undefined }), loadPriceWatchRuns(week.end)])
  const due = ids.filter((id) => !alreadySent(runs, id, week.startDay, now))
  if (due.length === 0) return NextResponse.json({ skipped: "already-sent", week: week.startDay })

  const to = priceWatchRecipients()
  const results = await Promise.all(due.map((accountId) => sendPriceWatchEmail({ accountId, week: week.startDay, now, to, forced: false, triggeredBy })))
  for (const r of results) {
    if (r.sent) continue
    if (r.failed) logger.error("[prices.weekly-email] not sent", new Error(r.reason))
    else logger.warn("[prices.weekly-email] nothing to send", { accountId: r.accountId, reason: r.reason })
  }
  // A send that failed turns the GitHub job red (`--fail-with-body`), so a missed email is seen the same morning (#486).
  const failed = results.some((r) => !r.sent && r.failed)
  return NextResponse.json({ week: week.startDay, results }, { status: failed ? 500 : 200 })
}

const OWNER_ONLY = { ownerFallback: { forbiddenMessage: "Only an owner can send the price email" } }

export const POST = withCronAuth((req, ctx) => handle(req, ctx, "POST"), OWNER_ONLY)
export const GET = withCronAuth((req, ctx) => handle(req, ctx, "GET"), OWNER_ONLY)
