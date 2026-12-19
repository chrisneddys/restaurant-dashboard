import { prisma } from "@/lib/prisma"
import { getAccountStoreRows, getScopedStores } from "@/lib/account-stores"
import { cached, monthTags, stableKey } from "@/lib/cache/cached"
import { rangeTtl } from "@/lib/cache/range"
import { rangeScopedTags } from "@/lib/cache/closed-range"
import { isoDay, toQueryBounds, type DateRange } from "@/lib/counter/date-range"
import { businessCalendarDate } from "@/lib/counter/business-date"
import { shortStoreName } from "@/lib/checks/names"
import { readHarriAlertRows } from "@/lib/counter/labor-crew-load"
import {
  MISSED_CLOCK_IN_CODES,
  MISSED_CLOCK_OUT_CODES,
  TIME_RECORDS_DAYS,
  timeRecordsNeed,
  type TimeRecordsNeed,
} from "@/lib/counter/time-records"

/**
 * The leak ledger: Harri's timekeeping alerts turned into a table of where
 * PAID hours went that the published schedule did not ask for.
 *
 * ## The sign is the whole module
 *
 * Harri emits seven alert codes on this store's data, and they are not all
 * the same kind of thing:
 *
 * - `LATE_CLOCK_OUT` and `EARLY_CLOCK_IN` are **leaks** — the employee was on
 *   the clock, and paid, for time the schedule never asked for.
 * - `LATE_CLOCK_IN` and `EARLY_CLOCK_OUT` are the OPPOSITE — the store paid
 *   for LESS time than it scheduled. They are kind `"short"`, shown neutral:
 *   a shift that ran short is not a saving (the floor may have been
 *   understaffed for it), so the page never paints it green or calls it one.
 *   Counting these as leaks does not just
 *   add noise, it flips the sign on real dollars: over the measured window
 *   (2026-08-20 … 2026-08-26, Hollywood) a sign-blind sum of all four costed
 *   alert codes reports **24.94 leaked hours** where the true leak, leak
 *   codes only, is **13.47 hours** (at the window's blended rate of
 *   $20.42/h, $509 claimed against the true $275).
 * - `MISSED_CLOCK_OUT_OT_NOW`, `MISSED_CLOCK_IN` and `UNSCHEDULED_CLOCK_IN`
 *   carry a null `timeDiffSec` — Harri never recorded a duration for them —
 *   so they cannot be costed at all. They are surfaced as `uncostableAlerts`
 *   so a reader knows what the dollar total does NOT include, not folded
 *   into `$0` (see below).
 *
 * `classifyAlertCode` is the one function that draws these lines, and it is
 * an ALLOW-LIST for the two costed kinds — `"leak"` and `"short"` are each
 * named explicitly, and everything else, unconditionally, is `"uncostable"`.
 * That is deliberate: Harri can add an alert type any day, and a switch that
 * falls through an unrecognised code into the leak branch would silently
 * start counting money leaving the building on a code nobody has looked at.
 * The only way to be added to `"leak"` or `"short"` is to be named here.
 *
 * ## `null` is not `0`
 *
 * An uncostable row has `hours: null` and `cost: null`, never `0`. Zero is
 * the claim that a missed clock-out cost nothing; the truth is nobody
 * measured what it cost, and those are different sentences.
 *
 * ## `blendedRate` is taken in, never computed here
 *
 * The ledger's cost is `hours * blendedRate`, where `blendedRate` is
 * `LaborWeek.blendedRate` from `src/lib/counter/labor-week.ts`
 * (`cost / actualHours` over the same range). Computing a second rate here —
 * even the same formula, over the same range — would be a second place the
 * page's leak dollars and its labour dollars could drift from each other for
 * no operational reason, the exact defect class `labor-week.ts`'s own module
 * comment describes for its two sales figures.
 *
 * ## Scoping
 *
 * Stores are resolved through `accountId` FIRST, exactly as
 * `loadChannelMix`/`loadServiceProfile`/`loadLaborWeek` do — `storeId: null`
 * has to mean "every active store on this account", not "every store in the
 * database". This module deliberately does not import `@/lib/auth`, for the
 * same reason `channel-mix.ts` and `labor-week.ts` don't: that import pulls
 * in `@/lib/prisma` at MODULE LOAD, which throws without `DATABASE_URL` and
 * takes every importer down with it, tests included. The page already has an
 * `accountId` from its own session lookup.
 */

export type LeakKind = "leak" | "short" | "uncostable"

export interface LeakRow {
  code: string
  /** "Clocked out late" — the words a manager reads, not the enum. */
  label: string
  kind: LeakKind
  alerts: number
  /** `null` for an uncostable code — NEVER `0`. */
  hours: number | null
  /** `hours * blendedRate`, or `null`. */
  cost: number | null
  people: number
}

export interface LeakLedger {
  rows: LeakRow[]
  /** Leak rows only. */
  leakedHours: number
  leakedCost: number
  /** Alerts on codes with no `timeDiffSec`, so the reader knows what is uncounted. */
  uncostableAlerts: number
}

/**
 * The two costed kinds are an ALLOW-LIST, named explicitly. Anything not in
 * either set — a `MISSED_*`/`UNSCHEDULED_*` code, or a code Harri has not
 * invented yet — falls through to `"uncostable"` by construction, not by
 * accident of switch-statement ordering.
 */
const LEAK_CODES = new Set<string>(["LATE_CLOCK_OUT", "EARLY_CLOCK_IN"])
const SHORT_CODES = new Set<string>(["LATE_CLOCK_IN", "EARLY_CLOCK_OUT"])

export function classifyAlertCode(code: string): LeakKind {
  if (LEAK_CODES.has(code)) return "leak"
  if (SHORT_CODES.has(code)) return "short"
  return "uncostable"
}

/** The words a manager reads. Known codes are hand-labelled; anything else
 *  (a code Harri adds later) is humanised from the enum rather than shown
 *  blank — its `kind` is always `"uncostable"` via `classifyAlertCode`
 *  regardless of what this function returns for it. */
const LABELS: Record<string, string> = {
  LATE_CLOCK_OUT: "Clocked out late",
  EARLY_CLOCK_IN: "Clocked in early",
  LATE_CLOCK_IN: "Clocked in late",
  EARLY_CLOCK_OUT: "Left early",
  MISSED_CLOCK_OUT_OT_NOW: "Missed clock-out",
  MISSED_CLOCK_IN: "Missed clock-in",
  UNSCHEDULED_CLOCK_IN: "Unscheduled clock-in",
}

function labelFor(code: string): string {
  const known = LABELS[code]
  if (known) return known
  return code
    .toLowerCase()
    .split("_")
    .map((word, i) => (i === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ")
}

interface Bucket {
  alerts: number
  /** Sum of `|timeDiffSec|` across rows that carried one. */
  secs: number
  people: Set<number>
}

/**
 * The ledger, off raw alert rows already scoped to a range and store set.
 *
 * Pulled out as its own pure function — the brief's own assertions (the
 * classify cases, the 13.47h/$275 total, the null contract, the 41-alert
 * uncostable count) are all against this function, never against Prisma.
 */
export function leakLedger(
  rows: Array<{ alertCode: string; timeDiffSec: number | null; userId: number }>,
  blendedRate: number,
): LeakLedger {
  const buckets = new Map<string, Bucket>()

  for (const r of rows) {
    const b = buckets.get(r.alertCode) ?? { alerts: 0, secs: 0, people: new Set<number>() }
    b.alerts += 1
    if (r.timeDiffSec !== null) b.secs += Math.abs(r.timeDiffSec)
    b.people.add(r.userId)
    buckets.set(r.alertCode, b)
  }

  const outRows: LeakRow[] = []
  let leakedHours = 0
  let leakedCost = 0
  let uncostableAlerts = 0

  for (const [code, b] of buckets) {
    const kind = classifyAlertCode(code)
    const costable = kind !== "uncostable"
    const hours = costable ? b.secs / 3600 : null
    const cost = costable ? (hours as number) * blendedRate : null

    if (kind === "uncostable") {
      uncostableAlerts += b.alerts
    } else if (kind === "leak") {
      leakedHours += hours as number
      leakedCost += cost as number
    }

    outRows.push({
      code,
      label: labelFor(code),
      kind,
      alerts: b.alerts,
      hours,
      cost,
      people: b.people.size,
    })
  }

  return { rows: outRows, leakedHours, leakedCost, uncostableAlerts }
}

/**
 * The range's leak ledger, queried.
 *
 * ONE query against `HarriTimekeepingAlert` answers the whole ledger — every
 * alert in range, for the account's active stores, folded by
 * `leakLedger` above. That read is `readHarriAlertRows`, shared per request
 * with the crew's Time clock rows, so a cold Labor page reads the alerts once.
 */
export async function loadLeakLedger(input: {
  range: DateRange
  storeId: string | null
  accountId: string
  blendedRate: number
}): Promise<LeakLedger> {
  const { range, storeId, accountId, blendedRate } = input
  const { startDate, endDate } = toQueryBounds(range)

  const stores = await getScopedStores(accountId, storeId ?? null)
  // A storeId that is not on this account resolves to no stores, not to the
  // whole account (same rule as `loadChannelMix`/`loadServiceProfile`/
  // `loadLaborWeek`).
  if (stores.length === 0) {
    return { rows: [], leakedHours: 0, leakedCost: 0, uncostableAlerts: 0 }
  }
  const storeIds = stores.map((s) => s.id)

  // The rows themselves are cached — every selected column is a string or a
  // number, so they round-trip exactly. `blendedRate` is SPLH's figure and
  // stays outside the key: it only enters at `leakLedger`, and a ledger keyed
  // on a float would cache nothing while today is open.
  const alerts = await cached(
    `counter:leaks:${stableKey({ ids: [...storeIds].sort(), from: startDate, to: endDate })}`,
    rangeTtl(endDate),
    // Written by `runHarriLaborSync`, which the harri cron runs before it
    // busts `harri`, `dash` and the months it wrote. No Otter table here, so
    // no `otter` tag — an hourly sales sync should not evict a timekeeping ledger.
    rangeScopedTags(startDate, endDate, ["harri", "dash", ...monthTags(startDate, endDate)]),
    // The same read as the crew's Time clock rows (`readHarriAlertRows`), shared
    // within the request; mapped back to the three columns this ledger has
    // always saved, so the cached payload and its key are unchanged.
    async () =>
      (await readHarriAlertRows([...storeIds].sort().join(","), startDate.toISOString(), endDate.toISOString())).map(
        (r) => ({ alertCode: r.alertCode, timeDiffSec: r.timeDiffSec, userId: r.userId }),
      ),
  )

  return leakLedger(alerts, blendedRate)
}

/**
 * The missed clock-ins and clock-outs Harri flagged over the last
 * `TIME_RECORDS_DAYS` business days, for Needs you. Read-only: nothing is
 * written, and no `Alert` row is created for them.
 *
 * Scoped by `accountId` through `store: { accountId }` (the tenancy
 * boundary), and narrowed to one store when `storeId` is given. Harri does not
 * tell us when a punch is fixed, so these are "flagged", not "still open".
 */
export async function loadTimeRecordsNeed(input: {
  accountId: string
  storeId: string | null
  today: Date
}): Promise<TimeRecordsNeed | null> {
  const { accountId, storeId, today } = input
  const end = businessCalendarDate(today)
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (TIME_RECORDS_DAYS - 1))
  const { startDate, endDate } = toQueryBounds({ start, end })

  // Store names come from the request's one store read (`@/lib/account-stores`,
  // every store of the account), not from a `store: { select: { name } }`
  // relation, which Prisma runs as a second `Store ... WHERE id IN` query.
  const [rows, stores] = await Promise.all([
    prisma.harriTimekeepingAlert.findMany({
      where: {
        store: storeId === null ? { accountId } : { accountId, id: storeId },
        date: { gte: startDate, lte: endDate },
        alertCode: { in: [...MISSED_CLOCK_IN_CODES, ...MISSED_CLOCK_OUT_CODES] },
      },
      select: { alertCode: true, storeId: true },
    }),
    getAccountStoreRows(accountId),
  ])
  const nameOf = new Map(stores.map((s) => [s.id, s.name]))

  return timeRecordsNeed(
    rows.map((r) => ({ alertCode: r.alertCode, storeName: shortStoreName(nameOf.get(r.storeId) ?? "") })),
    isoDay(start),
    isoDay(end),
  )
}
