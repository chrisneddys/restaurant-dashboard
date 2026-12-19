import { cache } from "react"
import { cached, stableKey } from "@/lib/cache/cached"
import {
  CLOSED_RANGE_TTL,
  closedRangeVersion,
  isClosedRange,
  laDatesBetween,
  runInVersionedSave,
} from "@/lib/cache/closed-range"

/**
 * A range-scoped load saved in Redis under the version of the days it reads:
 * the Menu pages' scheme (hub, profit, catalog, item), shared here so the rule
 * is written once. No Prisma here: `menu-catalog-reads.ts` (outside
 * `adapters/`) uses it too and takes its read as an argument.
 *
 * ## The version
 *
 * `closedRangeVersion(from, to)` (`@/lib/cache/closed-range`): the global
 * generation, which the hook in `@/lib/prisma` bumps after every unscoped
 * write to a model in `FIGURE_MODELS` (a recipe, mapping, store or invoice
 * edit, a manual or scripted Otter sync, the orders sync, a COGS recompute
 * outside the sweep), plus one counter per day, which the scoped writers
 * (`withScopedWrites`: the hourly Otter sync, the COGS sweep) bump for exactly
 * the days they wrote. A write moves the version, the key changes, and the
 * next look loads again. The version is read before the data and every bump
 * lands after its write, so rows loaded before a write are saved under a
 * version that write retired.
 *
 * That holds for a range that includes TODAY as well, so an open range is not
 * tagged: the broad `otter`/`dash` tags are not busted by a recipe, mapping or
 * invoice edit, nor by the orders sync. The TTL is only the backstop for
 * writes this app never sees (SQL by hand, a script run without the Upstash
 * env): `CLOSED_RANGE_TTL` for a past span, `SAVED_OPEN_TTL` for one that
 * includes today.
 *
 * ## Reads nested inside
 *
 * The loader runs inside `runInVersionedSave`, so a tagged range read inside it
 * (`getItemDiscounts`) is keyed by its own range's version too and cannot hand
 * back an entry older than the outer version. See `runInVersionedSave`.
 *
 * ## Not saved
 *
 * Without Redis, when the version read fails, for an unparseable span, or for
 * a span over `MAX_SAVED_DAYS` days (a version would read that many counters):
 * then `read` simply runs.
 *
 * `cached` hands back JSON, and never stores a null: a caller wraps a nullable
 * answer (`{ item: null }`, `{ before }`) and revives anything that is not
 * plain JSON (a Date) itself.
 */

/** Ten minutes: the backstop for an unseen write to a range that includes today. */
export const SAVED_OPEN_TTL = 10 * 60

/** Past this many days a version would read too many counters; the read is not saved. */
export const MAX_SAVED_DAYS = 400

const ymd = (d: Date) => d.toISOString().slice(0, 10)

/** The days a load reads, end to end: the range and anything beside it (a comparison window). */
export interface SavedSpan {
  from: Date
  to: Date
}

export function savedSpan(
  startDate: Date,
  endDate: Date,
  windows: ReadonlyArray<{ startDate: Date; endDate: Date }> | null = null,
): SavedSpan {
  let from = startDate
  let to = endDate
  for (const w of windows ?? []) {
    if (w.startDate < from) from = w.startDate
    if (w.endDate > to) to = w.endDate
  }
  return { from, to }
}

/**
 * A saved load's Redis key (before the environment namespace `cached` adds).
 * `name` carries the load and the shape of its payload (`menuhub:v2:counts`);
 * bump the shape with any change to what a payload holds or means.
 */
export const savedRangeKey = (name: string, scope: string, version: string) =>
  `counter:${name}:${scope}:${version}`

/** The TTL a span is saved for. */
export function savedRangeTtl(span: SavedSpan): number {
  return isClosedRange(span.to) ? CLOSED_RANGE_TTL : SAVED_OPEN_TTL
}

/** One MGET per render for every saved load on the page that shares a span. */
const versionThisRequest = cache(async (from: string, to: string): Promise<string | null> => {
  try {
    return await closedRangeVersion(from, to)
  } catch (err) {
    console.error("[cache] saved range version read failed", err)
    return null
  }
})

/**
 * Unsaved reads already started in this render, by load and scope.
 *
 * When a load is not saved (no Redis, a failed version read, an over-long
 * span) `cached` is never reached, and with it went its in-flight sharing:
 * Overview's channel strip and its per-store cards both ask `chanrows` for the
 * same range, and each ran the same `OtterDailySummary` read. Two asks for the
 * same name and scope in one render are the same answer, so the second joins
 * the first. Outside a render `cache` hands out a fresh map per call, so
 * nothing is shared there.
 */
const unsavedThisRequest = cache(() => new Map<string, Promise<unknown>>())

function readOnce<T>(key: string, read: () => Promise<T>): Promise<T> {
  const inflight = unsavedThisRequest()
  let run = inflight.get(key) as Promise<T> | undefined
  if (!run) {
    run = read()
    inflight.set(key, run)
    // A failed read must not poison the rest of the render.
    run.catch(() => inflight.delete(key))
  }
  // Each caller its own copy, as `cached` gives: one that edits its result
  // cannot change what another section renders.
  return run.then((v) => (v === null || v === undefined ? v : structuredClone(v)))
}

/**
 * Run `read`, saved under the span's version. `scope` is everything else the
 * answer depends on (account, sorted store set, range, slug), and must hold
 * the account: it is the tenancy boundary of the key.
 */
export async function savedRangeRead<T>(
  name: string,
  scope: Record<string, unknown>,
  span: SavedSpan,
  read: () => Promise<T>,
): Promise<T> {
  const once = () =>
    readOnce(
      `${name}|${stableKey(scope)}|${span.from.getTime()}|${span.to.getTime()}`,
      read,
    )
  if (Number.isNaN(span.from.getTime()) || Number.isNaN(span.to.getTime())) return read()
  const from = ymd(span.from)
  const to = ymd(span.to)
  const [lo, hi] = from <= to ? [from, to] : [to, from]
  if (laDatesBetween(lo, hi).length > MAX_SAVED_DAYS) return once()
  const version = await versionThisRequest(lo, hi)
  if (version === null) return once()
  return cached(savedRangeKey(name, stableKey(scope), version), savedRangeTtl(span), [], () =>
    runInVersionedSave(read),
  )
}
