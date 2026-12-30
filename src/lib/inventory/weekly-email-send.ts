import { prisma } from "@/lib/prisma"
import { boardHints, figsOf, listOf, loadDismissed, loadFinished, loadLatestBoard, mark } from "@/lib/counter/adapters/inventory-plain"
import { countItems } from "@/lib/counter/adapters/count"
import { loadFlowWeeks } from "@/lib/counter/adapters/item-flow"
import { tallyOf, type Tally } from "@/lib/counter/inventory-plain"
import { sendEmail } from "@/lib/checks/email"
import { withJobRun } from "@/lib/monitoring/job-run"
import type { CountWeek } from "@/lib/inventory/count-week"
import {
  INVENTORY_EMAIL_JOB, weeklyInventoryEmail, type EmailRun, type WeeklyEmail,
} from "@/lib/inventory/weekly-email"

/**
 * The weekly inventory email's reads and its send. The words and layout are
 * `weekly-email.ts`, pure.
 *
 * Reads (docs/query-rules.md), all started together for one account:
 *  - `loadLatestBoard`: the home's one all-stores load (stores, finished
 *    inventories, the list, one `loadFlowWeeks` over every store's last two).
 *  - `loadWeekBeforeDollars`: the week before each store's latest, from the
 *    finished inventories (one bounded read), the list, and ONE
 *    `loadFlowWeeks` over every store's second- and third-newest inventory.
 *    React's `cache()` does not dedupe in a route handler, so the finished
 *    inventories and the list are read twice; for a weekly job that is two
 *    small reads, and it keeps the home's loader untouched.
 *  - `loadDismissed`: the "Did this move?" questions answered No, one read.
 *    The moves between stores themselves ride in the board's flow read, so
 *    every figure in the email is after them (the same as on screen), and
 *    the questions are the board's own (`boardHints`).
 * No per-store loop of queries. Tenancy: every read takes `accountId`.
 */

/** Each store's week before its latest week, tallied, by store id. A store with fewer than three finished inventories has none. */
export async function loadWeekBeforeDollars(accountId: string): Promise<Map<string, Tally>> {
  const [finished, rows] = await Promise.all([loadFinished(accountId), countItems(accountId)])
  const list = listOf(rows)
  const byStore = new Map<string, typeof finished>()
  for (const c of finished) {
    const got = byStore.get(c.storeId)
    if (got) got.push(c)
    else byStore.set(c.storeId, [c])
  }
  // Newest first: [0] closes the latest week, [1] opens it and closes the week before, [2] opens that.
  const asks = [...byStore].flatMap(([storeId, counts]) =>
    counts.length >= 3 ? [{ storeId, marks: [counts[2], counts[1]].map(mark) }] : [],
  )
  const out = new Map<string, Tally>()
  if (asks.length === 0) return out
  const flows = await loadFlowWeeks({ accountId, asks })
  for (const { storeId } of asks) {
    const week = flows.get(storeId)?.[0]
    if (week) out.set(storeId, tallyOf(list.map((item) => figsOf(item, week.get(item.id)))))
  }
  return out
}

/** The dashboard's public address, as the checks emails use it. */
export function dashboardBaseUrl(): string {
  return (process.env.NEXTAUTH_URL ?? "").replace(/\/+$/, "")
}

/** One account's email for `week`, or null when the account has no stores. */
export async function buildWeeklyInventoryEmail(accountId: string, week: CountWeek): Promise<WeeklyEmail | null> {
  const [board, before, dismissed] = await Promise.all([loadLatestBoard(accountId), loadWeekBeforeDollars(accountId), loadDismissed(accountId)])
  if (!board) return null
  return weeklyInventoryEmail({ board, week, before, hints: boardHints(board, dismissed), baseUrl: dashboardBaseUrl() })
}

/** The job's runs since `week` ended: one indexed read (`[jobName, startedAt DESC]`) for every account. */
export async function loadEmailRuns(week: Pick<CountWeek, "end">): Promise<EmailRun[]> {
  return prisma.jobRun.findMany({
    where: { jobName: INVENTORY_EMAIL_JOB, startedAt: { gte: week.end } },
    orderBy: { startedAt: "desc" },
    take: 200,
    select: { status: true, startedAt: true, metadata: true },
  })
}

/**
 * The accounts an email goes to: every account with an active store, or the
 * ones in `ids`. One read.
 *
 * `finishedOnly` (the scheduled send) also leaves out an account that has
 * never finished an inventory at any of its stores: with nothing in the week
 * that just ended and nothing ever, a demo or empty account would only mail
 * the owner "no store has figures". An account whose stores simply have not
 * done last week's inventory has finished ones before, so it still gets the
 * email, saying so.
 */
export async function emailAccounts(opts: { ids?: string[]; finishedOnly?: boolean } = {}): Promise<string[]> {
  const rows = await prisma.account.findMany({
    where: {
      ...(opts.ids ? { id: { in: opts.ids } } : {}),
      AND: [
        { stores: { some: { isActive: true } } },
        ...(opts.finishedOnly ? [{ stores: { some: { stockCounts: { some: { status: "COMPLETED" as const } } } } }] : []),
      ],
    },
    select: { id: true },
  })
  return rows.map((r) => r.id)
}

export type SendOutcome =
  | { accountId: string; sent: true; to: number }
  /** `failed`: it should have gone and did not. Without it there was nothing to send. */
  | { accountId: string; sent: false; reason: string; failed?: true }

/**
 * Build and send one account's email, recorded as a JobRun (RUNNING, then
 * SUCCESS or FAILURE) with `{ accountId, week }` in its metadata, which is
 * what `alreadySent` reads. A forced send is recorded with `forced: true`
 * and never stands in for the weekly one.
 */
export async function sendWeeklyInventoryEmail(opts: {
  accountId: string
  week: CountWeek
  to: string[]
  forced: boolean
  triggeredBy: "github-actions" | "manual"
}): Promise<SendOutcome> {
  const { accountId, week, to, forced } = opts
  try {
    return await withJobRun(
      INVENTORY_EMAIL_JOB,
      { triggeredBy: opts.triggeredBy, metadata: { accountId, week: week.startDay, forced, to: to.length } },
      async ({ addRows }) => {
        const email = await buildWeeklyInventoryEmail(accountId, week)
        if (!email) return { accountId, sent: false as const, reason: "no stores" }
        const r = await sendEmail({ to, ...email, ...(forced ? {} : { once: `${INVENTORY_EMAIL_JOB}/${accountId}/${week.startDay}` }) })
        if (!r.ok) throw new Error(r.reason)
        addRows(1)
        return { accountId, sent: true as const, to: to.length }
      },
    )
  } catch (err) {
    return { accountId, sent: false, failed: true, reason: err instanceof Error ? err.message : String(err) }
  }
}

