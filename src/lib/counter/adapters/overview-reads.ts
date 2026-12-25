import { cache } from "react"
import { cached, stableKey } from "@/lib/cache/cached"
import { closedGeneration, decisionsVersion } from "@/lib/cache/closed-range"
import { buildIdentity } from "@/lib/cache/saved-account-read"
import { anomalyHorizon } from "@/lib/anomaly-window"
import {
  getAlertInbox,
  type AlertInboxData,
  type AlertInboxResult,
} from "@/app/actions/alerts/inbox-actions"
import { getRatingsSummary, type RatingsSummary } from "@/app/actions/ratings/ratings-actions"
import { loadTimeRecordsNeed } from "@/lib/counter/labor-leaks"
import { TIME_RECORDS_DAYS, type TimeRecordsNeed } from "@/lib/counter/time-records"
import { businessCalendarDate } from "@/lib/counter/business-date"
import { toQueryBounds } from "@/lib/counter/date-range"
import { SAVED_OPEN_TTL, savedRangeRead } from "@/lib/counter/adapters/saved-range-read"
import { loadScreens, type ScreenWarning } from "@/lib/counter/adapters/screens"
import { screenNeedsTag } from "@/lib/counter/screen-watch-tag"

/**
 * Four of the Overview's reads that ran on EVERY look, saved in Redis under a
 * version their writers move. Each returns exactly what the live function
 * returns; a hit runs no query.
 *
 * Who calls what: `adapters/overview.ts` only. The Alerts page keeps calling
 * `getAlertInbox` and `loadTimeRecordsNeed` live; nothing here changes what it
 * receives.
 *
 * ## Guest ratings (`getRatingsSummary`): three `OtterRating` reads
 *
 * | table         | writer                                                    | moves                      |
 * |---------------|-----------------------------------------------------------|----------------------------|
 * | `OtterRating` | `runMetricsSyncForStore` ratings phase, `$executeRaw`      | global generation (a raw   |
 * |               | through the hooked client, never inside `withScopedWrites`:| write names no model, so   |
 * |               | `/api/otter/sync` and `scripts/backfill-otter.ts` (Actions,| `isFigureWrite` counts it; |
 * |               | Upstash env set)                                          | 0 rows changed: no bump)   |
 * | `Store`       | the app (`FIGURE_MODELS`)                                 | global generation          |
 *
 * So the key carries the generation (and the build, as `savedAccountRead`'s
 * does). The window is NOT a fixed set of days: it is the 30 days back from
 * the moment of the read, to the millisecond. A saved answer is that read as
 * of when it was saved, so it is kept `SAVED_OPEN_TTL` (10 minutes) and no
 * longer: the window edge can move a review out of the 30 days in that time,
 * never a new review in (a new review is a sync write, which bumps).
 * `null` ("could not answer") is never saved: `cached` does not store it.
 *
 * ## The alert inbox (`getAlertInbox`): `Alert.findMany`, `Alert.groupBy`, `AlertPreference.findMany`
 *
 * | table             | writer                                                  | moves                         |
 * |-------------------|---------------------------------------------------------|-------------------------------|
 * | `Alert`           | the inbox actions (acknowledge, dismiss, close, undo),  | Decisions counter (hook,      |
 * |                   | the check actions, missed-check and PIN alerts, the     | `DECISIONS_MODELS`), bumped   |
 * |                   | nightly `alerts-ingest` (which also bumps first)        | before the action returns     |
 * | `Alert` (raw)     | the retention sweep's `$executeRaw` DELETE              | global generation             |
 * | `Store`           | the app                                                 | global generation             |
 * | `AlertPreference` | nothing in this app (no screen writes it; zero rows)    | nothing: TTL. The Overview    |
 * |                   |                                                         | does not read `muteRules`     |
 *
 * Keyed on `decisionsVersion` (LA date, global generation, inventory and
 * Decisions counters, the last 63 days' counters), plus the anomaly horizon's
 * UTC date (`anomalyHorizon` moves at UTC midnight, the LA date does not), the
 * account and the store asked for. A dismiss on the Alerts page bumps the
 * Decisions counter inside the action, so the next Overview look reloads.
 * Only an `ok` answer is saved; "unauthorized" goes straight back.
 *
 * ## Missed punches (`loadTimeRecordsNeed`): `HarriTimekeepingAlert.findMany`
 *
 * | table                   | writer                                            | moves                        |
 * |-------------------------|---------------------------------------------------|------------------------------|
 * | `HarriTimekeepingAlert` | `/api/cron/harri` inside `withScopedWrites`       | day counters of the whole    |
 * |                         |                                                   | ISO weeks it synced          |
 * |                         | `scripts/sync-harri-hourly.ts`, `backfill-harri.ts`| global generation (raw,      |
 * |                         | (Actions, Upstash env set)                        | unscoped)                    |
 * | `Store` (name)          | the app                                           | global generation            |
 *
 * So it is a `savedRangeRead` over its own seven days (10 minutes, since the
 * window ends today). Known gap, bounded by those 10 minutes: an alert row's
 * `date` is set on insert only, so an UPDATE of an older alert's timing that a
 * later day's fetch returns lands on a day the scoped sync may not bump. The
 * payload is counts and store names; no person's name is saved.
 *
 * ## Menu boards (`loadScreens`): the Screens page's own warnings
 *
 * Whether a TV is on lives in Redis and Pusher, which no counter follows, so
 * this one is kept five minutes and no longer. A picture change on the Screens
 * page clears it by tag (`screenNeedsTag`).
 *
 * ## The session
 *
 * The two actions read the session themselves on a miss; on a hit they do not
 * run. Both Overview pages (desk and phone) redirect a non-owner before they
 * call the adapter and pass the session's own `accountId`, which every key
 * here carries.
 */

/** Bump with any change to what a payload here holds or means. */
export const OVERVIEW_READS_SHAPE = 1

/** Ten minutes. See the module comment for why each read is kept no longer. */
export const OVERVIEW_SAVED_TTL = SAVED_OPEN_TTL

const ymd = (d: Date) => d.toISOString().slice(0, 10)

/** The global generation, once per render; null when Redis is off or the read failed. */
const generationThisRequest = cache(async (): Promise<string | null> => {
  try {
    return await closedGeneration()
  } catch (err) {
    console.error("[overview] generation read failed", err)
    return null
  }
})

/** The Decisions version, once per render; null when Redis is off or the read failed. */
const decisionsVersionThisRequest = cache(async (): Promise<string | null> => {
  try {
    return await decisionsVersion()
  } catch (err) {
    console.error("[overview] decisions version read failed", err)
    return null
  }
})

/* ── Guest ratings ────────────────────────────────────────────────────── */

type SavedRatings = Omit<RatingsSummary, "latestReviewAt" | "recent"> & {
  latestReviewAt: string | null
  recent: Array<Omit<RatingsSummary["recent"][number], "reviewedAt"> & { reviewedAt: string }>
}

function reviveRatings(s: SavedRatings | RatingsSummary): RatingsSummary {
  return {
    ...s,
    latestReviewAt: s.latestReviewAt === null ? null : new Date(s.latestReviewAt),
    recent: s.recent.map((r) => ({ ...r, reviewedAt: new Date(r.reviewedAt) })),
  }
}

export const ratingsKey = (accountId: string, storeId: string | null, build: string, generation: string) =>
  `counter:overview:v${OVERVIEW_READS_SHAPE}:ratings:${accountId}:${storeId ?? "all"}:b${build}:g${generation}`

/** `getRatingsSummary({ storeId })`, saved under the global generation for ten minutes. */
export async function savedRatingsSummary(input: {
  accountId: string
  storeId: string | null
}): Promise<RatingsSummary | null> {
  const read = () => getRatingsSummary({ storeId: input.storeId })
  const generation = await generationThisRequest()
  if (generation === null) return read()
  const saved = await cached<SavedRatings | RatingsSummary | null>(
    ratingsKey(input.accountId, input.storeId, buildIdentity(), generation),
    OVERVIEW_SAVED_TTL,
    [],
    read,
  )
  return saved === null || saved === undefined ? null : reviveRatings(saved)
}

/* ── The alert inbox ──────────────────────────────────────────────────── */

type SavedInbox = Omit<AlertInboxData, "alerts"> & {
  alerts: Array<
    Omit<AlertInboxData["alerts"][number], "occurredOn" | "detectedAt" | "acknowledgedAt"> & {
      occurredOn: string
      detectedAt: string
      acknowledgedAt: string | null
    }
  >
}

function reviveInbox(d: SavedInbox | AlertInboxData): AlertInboxData {
  return {
    ...d,
    alerts: d.alerts.map((a) => ({
      ...a,
      occurredOn: new Date(a.occurredOn),
      detectedAt: new Date(a.detectedAt),
      acknowledgedAt: a.acknowledgedAt === null ? null : new Date(a.acknowledgedAt),
    })),
  }
}

export const inboxKey = (scope: string, version: string) =>
  `counter:overview:v${OVERVIEW_READS_SHAPE}:inbox:${scope}:${version}`

/** Thrown inside the saved loader so a refusal is handed back, never saved. */
class NotSaved {
  constructor(readonly result: AlertInboxResult) {}
}

/** `getAlertInbox({ storeId })`, saved under the Decisions version for ten minutes. */
export async function savedAlertInbox(input: {
  accountId: string
  storeId: string | null
}): Promise<AlertInboxResult> {
  const read = () => getAlertInbox({ storeId: input.storeId })
  const version = await decisionsVersionThisRequest()
  if (version === null) return read()
  const scope = stableKey({
    account: input.accountId,
    store: input.storeId ?? "all",
    horizon: ymd(anomalyHorizon()),
  })
  try {
    const data = await cached<SavedInbox | AlertInboxData>(inboxKey(scope, version), OVERVIEW_SAVED_TTL, [], async () => {
      const result = await read()
      if (!result.ok) throw new NotSaved(result)
      return result.data
    })
    return { ok: true, data: reviveInbox(data) }
  } catch (err) {
    if (err instanceof NotSaved) return err.result
    throw err
  }
}

/* ── Missed punches ───────────────────────────────────────────────────── */

/** The seven days `loadTimeRecordsNeed` reads, as it works them out. */
export function timeRecordsSpan(today: Date): { from: Date; to: Date } {
  const end = businessCalendarDate(today)
  const start = new Date(end.getFullYear(), end.getMonth(), end.getDate() - (TIME_RECORDS_DAYS - 1))
  const { startDate, endDate } = toQueryBounds({ start, end })
  return { from: startDate, to: endDate }
}

/** `loadTimeRecordsNeed`, saved under the version of its seven days. */
export async function savedTimeRecordsNeed(input: {
  accountId: string
  storeId: string | null
  today: Date
}): Promise<TimeRecordsNeed | null> {
  const span = timeRecordsSpan(input.today)
  const saved = await savedRangeRead(
    `overview:v${OVERVIEW_READS_SHAPE}:time-records`,
    { account: input.accountId, store: input.storeId ?? "all", from: ymd(span.from), to: ymd(span.to) },
    span,
    async () => ({ need: await loadTimeRecordsNeed(input) }),
  )
  return saved.need
}

/* ── Menu boards ──────────────────────────────────────────────────────── */

const SCREEN_NEEDS_TTL = 5 * 60
/** The money figures share this section, so a slow TV check is left out rather than waited for. */
const SCREEN_NEEDS_WAIT_MS = 1500
/**
 * How long a price change stays on Overview. A picture may never have shown
 * that price, and only the owner can tell; the Screens page keeps saying it
 * until the picture is changed.
 */
const PRICE_CHANGE_DAYS = 30

/** The Screens page's warnings for every store, or one. */
export async function savedScreenWarnings(input: {
  accountId: string
  storeId: string | null
  today: Date
}): Promise<ScreenWarning[]> {
  const read = cached<ScreenWarning[]>(
    `counter:overview:v${OVERVIEW_READS_SHAPE}:screens:${input.accountId}`,
    SCREEN_NEEDS_TTL,
    [screenNeedsTag(input.accountId)],
    async () => (await loadScreens(input.accountId)).warnings,
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<ScreenWarning[]>((resolve) => {
    timer = setTimeout(() => resolve([]), SCREEN_NEEDS_WAIT_MS)
  })
  const all = await Promise.race([read, late]).finally(() => clearTimeout(timer))
  const oldest = ymd(new Date(input.today.getTime() - PRICE_CHANGE_DAYS * 86_400_000))
  return all.filter(
    (w) => (input.storeId === null || w.storeId === input.storeId) && (w.kind === "off" || w.since >= oldest),
  )
}
