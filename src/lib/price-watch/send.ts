import { prisma } from "@/lib/prisma"
import { sendEmail } from "@/lib/checks/email"
import { withJobRun } from "@/lib/monitoring/job-run"
import { loadPriceMoves, priceMoveWindows } from "@/lib/counter/price-move"
import { loadShownUnits } from "@/lib/counter/adapters/shown-units"
import { moveInShownUnit } from "@/lib/counter/shown-unit"
import type { EmailRun } from "@/lib/inventory/weekly-email"
import { dashboardBaseUrl } from "@/lib/inventory/weekly-email-send"
import {
  FULL_CARDS, PRICE_WATCH_JOB, pickPriceWatch, priceWatchEmail, type PriceWatchEmail, type WatchItem, type WatchSource,
} from "@/lib/price-watch/email"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { researchListings } from "@/lib/price-watch/research"

/**
 * The weekly price email's reads and its send. The words and the one-page
 * cut are `email.ts`, pure; the web look-up is `research.ts`.
 *
 * Reads (docs/query-rules.md), for one account:
 *  - `loadPriceMoves`: the one all-stores price-move load every price page
 *    reads (saved per account and business day, so on a Monday the Prices
 *    page and this share it).
 *  - `loadSources`: ONE read of the newest invoice lines for the few items
 *    shown in full (at most `FULL_CARDS`), for the vendor and the name the
 *    vendor uses. Bounded by those ids and the price-move history window.
 *  - then one web look-up per full card, together (`researchListings`).
 *  - `loadShownUnits`: ONE read of the count list, for the unit each price is
 *    said in ("$1.79 a bottle"), the same one the Prices page uses.
 * No per-item query. Tenancy: every read takes `accountId`.
 */

/** The newest invoice line of each item in `ids`: who it came from and what the vendor calls it. One read. */
export async function loadSources(accountId: string, ids: string[], asOf: Date): Promise<Map<string, WatchSource>> {
  const out = new Map<string, WatchSource>()
  if (ids.length === 0) return out
  const { day, since } = priceMoveWindows(asOf)
  const lines = await prisma.invoiceLineItem.findMany({
    where: {
      canonicalIngredientId: { in: ids },
      quantity: { gt: 0 },
      invoice: { accountId, invoiceDate: { gte: since, lte: day } },
    },
    orderBy: { invoice: { invoiceDate: "desc" } },
    select: { canonicalIngredientId: true, productName: true, invoice: { select: { vendorName: true } } },
  })
  for (const l of lines) {
    const id = l.canonicalIngredientId
    if (id === null || out.has(id)) continue
    out.set(id, { vendor: normalizeVendorName(l.invoice.vendorName), product: l.productName })
  }
  return out
}

/** "Mon, Dec 21", the day in Los Angeles. */
export function dateLabelOf(now: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "short", day: "numeric" }).format(now)
}

/**
 * One account's email as of `now`, or null when the account has no priced
 * item at all (a demo or empty account). `research: false` skips the web
 * look-ups (a dry run that should cost nothing).
 */
export async function buildPriceWatchEmail(accountId: string, now: Date, opts: { research?: boolean } = {}): Promise<PriceWatchEmail | null> {
  const [set, unitOf] = await Promise.all([loadPriceMoves({ accountId, asOf: now }), loadShownUnits(accountId)])
  if (set.moves.size === 0) return null
  const watch = pickPriceWatch([...set.moves.values()].map((m) => moveInShownUnit(m, unitOf(m))))
  const top = watch.up.slice(0, FULL_CARDS)
  const sources = await loadSources(accountId, top.map((m) => m.id), now)
  const withSource: WatchItem[] = top.map((m) => ({ ...m, source: sources.get(m.id) ?? null }))
  const listings = opts.research === false ? new Map() : await researchListings(withSource)
  const cards = withSource.map((m) => ({ ...m, research: listings.get(m.id) ?? null }))
  return priceWatchEmail({
    watch: { up: [...cards, ...watch.up.slice(FULL_CARDS)], down: watch.down },
    dateLabel: dateLabelOf(now),
    baseUrl: dashboardBaseUrl(),
  })
}

/** The job's runs since `since`: one indexed read (`[jobName, startedAt DESC]`) for every account. */
export async function loadPriceWatchRuns(since: Date): Promise<EmailRun[]> {
  return prisma.jobRun.findMany({
    where: { jobName: PRICE_WATCH_JOB, startedAt: { gte: since } },
    orderBy: { startedAt: "desc" },
    take: 200,
    select: { status: true, startedAt: true, metadata: true },
  })
}

export type SendOutcome =
  | { accountId: string; sent: true; to: number }
  /** `failed`: it should have gone and did not. Without it there was nothing to send. */
  | { accountId: string; sent: false; reason: string; failed?: true }

/**
 * Build and send one account's email, recorded as a JobRun with
 * `{ accountId, week }` in its metadata, which is what `alreadySent` reads.
 * A forced send is recorded with `forced: true` and never stands in for the
 * weekly one.
 */
export async function sendPriceWatchEmail(opts: {
  accountId: string
  /** The week the send belongs to (its Monday, "YYYY-MM-DD"). */
  week: string
  now: Date
  to: string[]
  forced: boolean
  triggeredBy: "github-actions" | "manual"
}): Promise<SendOutcome> {
  const { accountId, week, to, forced } = opts
  try {
    return await withJobRun(
      PRICE_WATCH_JOB,
      { triggeredBy: opts.triggeredBy, metadata: { accountId, week, forced, to: to.length } },
      async ({ addRows }) => {
        const email = await buildPriceWatchEmail(accountId, opts.now)
        if (!email) return { accountId, sent: false as const, reason: "no priced items" }
        const r = await sendEmail({ to, ...email, ...(forced ? {} : { once: `${PRICE_WATCH_JOB}/${accountId}/${week}` }) })
        if (!r.ok) throw new Error(r.reason)
        addRows(1)
        return { accountId, sent: true as const, to: to.length }
      },
    )
  } catch (err) {
    return { accountId, sent: false, failed: true, reason: err instanceof Error ? err.message : String(err) }
  }
}
