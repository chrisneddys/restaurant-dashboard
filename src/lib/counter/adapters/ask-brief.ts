import { prisma } from "@/lib/prisma"
import { rowSales } from "@/lib/pnl"

/**
 * What is left of the old Ask morning brief (the owner replaced it with the
 * "Right now" rows of the approved "A · Thread" design, 2026-12-20, which
 * read `GET /api/chat/brief`). Its section loader, its three signal cards
 * and their cache went with it; two helpers stay:
 *
 *   - `briefHeadings` — the greeting both Ask pages still print;
 *   - `netSalesOn` — one day's statement Net sales, pinned by its own test.
 *
 * `accountId` is the tenancy boundary (`auth-scope.ts`): `netSalesOn` filters
 * through `store.accountId`.
 */

/** A local calendar date as the UTC-midnight instant `@db.Date` columns hold. */
function queryDate(local: Date): Date {
  const y = local.getFullYear()
  const m = String(local.getMonth() + 1).padStart(2, "0")
  const d = String(local.getDate()).padStart(2, "0")
  return new Date(`${y}-${m}-${d}T00:00:00.000Z`)
}

/**
 * The statement's Net sales for one day — `rowSales` in `@/lib/pnl`, the
 * figure the Overview and P&L print — not Otter's `fpNetSales + tpNetSales`,
 * so a signal here and the headline the owner then opens agree.
 */
export async function netSalesOn(
  accountId: string,
  storeIds: string[],
  days: Date[],
): Promise<Array<number | null>> {
  // One read for both days (`date in`), split by day below: the two single-day
  // reads it replaces each returned exactly their own day's rows.
  const wanted = days.map(queryDate)
  const rows = await prisma.otterDailySummary.findMany({
    where: { storeId: { in: storeIds }, store: { accountId }, date: { in: wanted } },
    select: {
      date: true,
      platform: true,
      fpGrossSales: true,
      tpGrossSales: true,
      fpDiscounts: true,
      tpDiscounts: true,
      fpServiceCharges: true,
      tpServiceCharges: true,
      tpRefundsAdjustments: true,
      fpLostRevenue: true,
      fpTaxCollected: true,
      tpTaxCollected: true,
    },
  })
  return wanted.map((d) => {
    const mine = rows.filter((r) => r.date.getTime() === d.getTime())
    return mine.length === 0 ? null : mine.reduce((t, r) => t + rowSales(r).net, 0)
  })
}

const TZ = "America/Los_Angeles"
const hourIn = new Intl.DateTimeFormat("en-US", { hour: "numeric", hour12: false, timeZone: TZ })
const weekdayIn = new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: TZ })

/**
 * The two lines over the brief, decided on the SERVER in the store's own
 * clock so the server and the browser print the same words (the Ask page
 * has had one hydration mismatch over a clock already).
 *
 *   greeting  "Good morning, Chris."   — the hour in LA, the first name
 *   since     "Since Saturday"         — the previous business day
 */
export function briefHeadings(now: Date, name: string | null): { greeting: string; since: string } {
  const hour = Number(hourIn.format(now))
  const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"
  const first = name?.trim().split(/\s+/)[0] ?? ""
  const yesterday = new Date(now.getTime() - 86_400_000)
  return {
    greeting: first ? `Good ${part}, ${first}.` : `Good ${part}.`,
    since: `Since ${weekdayIn.format(yesterday)}`,
  }
}
