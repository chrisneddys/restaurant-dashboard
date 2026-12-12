import { cache } from "react"
import { getRedis } from "./redis"
import {
  bumpHit,
  bumpMiss,
  bumpWrite,
  bumpBust,
  bumpFailure,
  prefixOf,
} from "@/lib/monitoring/cache-stats"
import { recordError } from "@/lib/monitoring/errors"
import { cacheNamespace } from "./namespace"
import {
  CLOSED_RANGE_TTL,
  closedRangeVersion,
  OPEN_VERSIONED_TAG,
  parseClosedMarker,
  parseOpenVersionedMarker,
} from "./closed-range"

/**
 * Tag-aware read-through cache backed by Upstash Redis.
 *
 * Usage:
 *   await cached(
 *     `pnl:account:${accountId}:range:${range}`,
 *     300,                              // TTL in seconds
 *     ["pnl", `account:${accountId}`],  // tags this key belongs to
 *     () => loadPnLUncached(...),       // loader; runs on miss
 *   )
 *
 * Each tag is backed by a Redis Set named `tag:{tag}` whose members are
 * cache keys. `bustTags(["pnl"])` reads the tag set, deletes every key it
 * contains, then deletes the tag set itself. Sets are sized by the number
 * of distinct keys that share the tag, which for our use case (per-owner
 * aggregations) stays small — under a few hundred entries. Each set expires
 * no sooner than the longest TTL of any key added to it, so a tag nobody
 * busts goes away with its keys instead of growing forever.
 *
 * Failure mode: if Redis is unreachable or env vars aren't set, both
 * `cached()` and `bustTags()` log and fall through to the loader / no-op.
 * Callers never see a cache failure; they just don't get the speedup.
 */

const TAG_PREFIX = "tag:"

/**
 * Month tags — how a writer invalidates only the ranges it actually touched.
 *
 * ## The problem these solve
 *
 * `getAllStoresPnL` caches per (account, start, end, granularity) for 600s and
 * tags every entry `"pnl"`. Three writers then bust that one tag:
 * `/api/cron/otter/hourly` EVERY HOUR, `/api/cron/harri` and `/api/otter/sync`
 * every four. `bustTags(["pnl"])` deletes every key in the tag, so an hourly
 * sync that wrote today and yesterday also evicted a trailing-eight-week
 * statement from six weeks ago that it did not touch. The 600s TTL never got
 * to matter: the entry was gone long before it expired.
 *
 * A month tag lets a writer say WHICH months moved. A reader's key joins the
 * tag for every month its range spans, and a writer busts only the months it
 * wrote. September's statement survives an October sync.
 *
 * ## Why months, and not days
 *
 * One tag set per day would be ~30x the sets for the same effect: a cached
 * range almost always spans whole weeks or months, so a day-granular bust
 * would still hit nearly every key a month-granular one does. Months are the
 * coarsest unit that separates "the range I am looking at" from "the range
 * the sync just wrote", which is the distinction that was missing.
 *
 * ## UTC, on both sides, deliberately
 *
 * Under-invalidation here means stale money on screen, so the two sides must
 * agree about which month a date is in. They do, and not by luck:
 * `toQueryBounds` builds its bounds as `Date.UTC(localY, localM, localD)`, so
 * a key's UTC month IS its local calendar month; and `datesCovered` from the
 * hourly sync is a list of LA calendar days as `YYYY-MM-DD`, parsed here as
 * UTC. Both therefore name the same month for the same day.
 *
 * The failure directions are not symmetric, and the safe one is chosen
 * throughout: tagging a key with a month it barely touches costs one
 * unnecessary refetch, while missing a month shows a stale figure. Ranges are
 * expanded to whole months on the key side for that reason.
 */
const MONTH_TAG_PREFIX = "pnl:m:"

/**
 * The tag for ranges too long to enumerate, and the reason it exists.
 *
 * A custom range is user input (`?from=…&to=…`), so nothing stops a reader
 * asking for twenty years and producing 240 tags on one key. Past
 * `MAX_MONTH_TAGS` the range gets this single tag instead — and every narrow
 * bust below includes it, so such a key is still invalidated by any writer.
 * Coarse, but never stale: the alternative (silently dropping the month tags)
 * would leave a key that no narrow bust can ever reach.
 */
const WIDE_RANGE_TAG = `${MONTH_TAG_PREFIX}wide`
const MAX_MONTH_TAGS = 24

/** `2026-08` — the UTC month a date falls in. */
function utcMonthKey(d: Date): string {
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`
}

/**
 * One tag per calendar month the range touches, inclusive of both ends.
 * Attach these to a cache entry alongside its broad tag.
 */
export function monthTags(start: Date, end: Date): string[] {
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    // An unparseable bound cannot be placed in a month. Fall back to the tag
    // every bust reaches rather than tagging nothing.
    return [WIDE_RANGE_TAG]
  }
  const [lo, hi] = start.getTime() <= end.getTime() ? [start, end] : [end, start]

  const months: string[] = []
  const cursor = new Date(Date.UTC(lo.getUTCFullYear(), lo.getUTCMonth(), 1))
  const last = Date.UTC(hi.getUTCFullYear(), hi.getUTCMonth(), 1)
  while (cursor.getTime() <= last) {
    if (months.length >= MAX_MONTH_TAGS) return [WIDE_RANGE_TAG]
    months.push(`${MONTH_TAG_PREFIX}${utcMonthKey(cursor)}`)
    cursor.setUTCMonth(cursor.getUTCMonth() + 1)
  }
  return months
}

/**
 * The tags a writer should bust, given the calendar days it wrote.
 *
 * Accepts `YYYY-MM-DD` strings (what the hourly sync's `datesCovered`
 * reports) and `Date`s. Always includes `WIDE_RANGE_TAG`, so a range too long
 * to enumerate is still invalidated — see that constant.
 */
export function monthTagsForDates(dates: Array<string | Date>): string[] {
  const out = new Set<string>([WIDE_RANGE_TAG])
  for (const d of dates) {
    const parsed = typeof d === "string" ? new Date(`${d.slice(0, 10)}T00:00:00Z`) : d
    if (Number.isNaN(parsed.getTime())) continue
    out.add(`${MONTH_TAG_PREFIX}${utcMonthKey(parsed)}`)
  }
  return [...out]
}

/** The month tags covering an inclusive date range a writer wrote. */
export function monthTagsForRange(start: Date, end: Date): string[] {
  const tags = monthTags(start, end)
  return tags.includes(WIDE_RANGE_TAG) ? tags : [...tags, WIDE_RANGE_TAG]
}

/**
 * In-flight sharing within one server render.
 *
 * Several sections of one page often ask for the same key at the same moment
 * (Overview: the labor fold, the fee groups, a rollup the SPLH series and the
 * statement both need). On a cold cache every one of them missed Redis and ran
 * its own loader, so the database saw the same query several times per page.
 * React's `cache()` scopes this map to one request; outside a render (route
 * handlers, crons, scripts) it is a fresh map per call, i.e. no sharing.
 *
 * Every caller gets its own `structuredClone`, so a caller that mutates its
 * copy cannot change what another section renders. Values are JSON-shaped already (Redis
 * stores them as JSON), so cloning is always possible.
 */
const requestInflight = cache(() => new Map<string, Promise<unknown>>())

export async function cached<T>(
  key: string,
  ttlSeconds: number,
  tags: string[],
  loader: () => Promise<T>,
): Promise<T> {
  const inflight = requestInflight()
  // A read inside a versioned save (`OPEN_VERSIONED_TAG`) must not join the
  // same key's tagged read from outside one: that one may be served the entry
  // the versioned read exists to avoid.
  const flightKey = tags.some((t) => t.startsWith(OPEN_VERSIONED_TAG)) ? `${key}#ov` : key
  let run = inflight.get(flightKey) as Promise<T> | undefined
  if (!run) {
    run = cachedUncoalesced(key, ttlSeconds, tags, loader)
    inflight.set(flightKey, run)
    // A failed load must not poison the rest of the render: drop it so the
    // next caller retries.
    run.catch(() => inflight.delete(flightKey))
  }
  // EVERY caller gets its own copy, the first included, so a section that
  // sorts or pushes into its result cannot change what a later one reads.
  return run.then((v) => (v === null || v === undefined ? v : structuredClone(v)))
}

async function cachedUncoalesced<T>(
  key: string,
  ttlSeconds: number,
  tags: string[],
  loader: () => Promise<T>,
): Promise<T> {
  const redis = getRedis()
  if (!redis) return loader()

  const prefix = prefixOf(key)
  // After `prefixOf`, so usage stats group by figure, not by environment.
  // See `./namespace`: a preview on another database must not save here.
  key = `${cacheNamespace()}${key}`

  // A past-day read (see `./closed-range`): keyed by the range's version
  // instead of tagged, and kept for the long TTL. Reading the version can fail
  // like any Redis read; then the figure is simply not saved.
  const closed = tags.map(parseClosedMarker).find((m) => m !== null)
  if (closed) {
    let version: string | null
    try {
      version = await closedRangeVersion(closed.from, closed.to)
    } catch (err) {
      console.error("[cache] closed-range version read failed", { key, err })
      bumpFailure(prefix)
      return loader()
    }
    if (version === null) return loader()
    key = `${key}:cv${version}`
    ttlSeconds = CLOSED_RANGE_TTL
    tags = []
  }

  // An open-range read inside a versioned save (see `runInVersionedSave` in
  // `./closed-range`): ALSO keyed by the range's version, so a write that
  // retires the save retires this too. Keeps the caller's TTL and its tags.
  const open = closed ? null : tags.map(parseOpenVersionedMarker).find((m) => m !== null)
  if (open) {
    let version: string | null
    try {
      version = await closedRangeVersion(open.from, open.to)
    } catch (err) {
      console.error("[cache] open-range version read failed", { key, err })
      bumpFailure(prefix)
      return loader()
    }
    if (version === null) return loader()
    key = `${key}:ov${version}`
    tags = tags.filter((t) => !t.startsWith(OPEN_VERSIONED_TAG))
  }

  try {
    const hit = await redis.get<T>(key)
    if (hit !== null && hit !== undefined) {
      bumpHit(prefix)
      return hit
    }
  } catch (err) {
    console.error("[cache] read failed", { key, err })
    bumpFailure(prefix)
    await recordError({
      source: "cache",
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
      metadata: { op: "read", key },
    })
    return loader()
  }

  bumpMiss(prefix)
  const value = await loader()

  // Don't cache null/undefined — Upstash JSON-decodes "null" back to null,
  // which is indistinguishable from a key miss on read. The early-exit
  // paths that return null in our server actions are already fast.
  if (value === null || value === undefined) return value

  try {
    // Pipeline the SET + tag-membership writes so the whole "publish"
    // costs one round-trip.
    const pipe = redis.pipeline()
    pipe.set(key, value, { ex: ttlSeconds })
    for (const tag of tags) {
      const setKey = `${TAG_PREFIX}${tag}`
      pipe.sadd(setKey, key)
      // A tag set used to live forever: its members expire on their own, the
      // set never did, so every tag kept the names of keys long gone and grew
      // without bound until something busted it. Now the set lives exactly as
      // long as its longest-lived member could: NX gives a set with no expiry
      // (new, or from before this) this key's TTL, and GT extends one that
      // has a shorter expiry than this key. Neither ever shortens it, so a
      // live key is never orphaned from its tag and busting still reaches it.
      // (GT alone would never apply: Redis treats "no expiry" as infinite.)
      pipe.expire(setKey, ttlSeconds, "NX")
      pipe.expire(setKey, ttlSeconds, "GT")
    }
    await pipe.exec()
    bumpWrite(prefix)
  } catch (err) {
    console.error("[cache] write failed", { key, err })
    bumpFailure(prefix)
    await recordError({
      source: "cache",
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
      metadata: { op: "write", key },
    })
  }

  return value
}

/**
 * Deterministic compact serialization of the args object used to derive a
 * cache key. Keys are sorted so `{a:1,b:2}` and `{b:2,a:1}` collide. Dates
 * are serialized via ISO; primitives via String(); nested objects recurse.
 */
export function stableKey(obj: unknown): string {
  if (obj === null || obj === undefined) return ""
  if (obj instanceof Date) return obj.toISOString()
  if (typeof obj !== "object") return String(obj)
  if (Array.isArray(obj)) return `[${obj.map(stableKey).join(",")}]`
  const o = obj as Record<string, unknown>
  return Object.keys(o)
    .sort()
    .map((k) => `${k}=${stableKey(o[k])}`)
    .join("|")
}

/**
 * Invalidate every cached key tagged with any of `tags`. Call this in the
 * mutation path that changes the underlying data. Multiple tag busts can
 * be passed in one call; they're processed in parallel.
 */
export async function bustTags(tags: string[]): Promise<void> {
  if (tags.length === 0) return
  const redis = getRedis()
  if (!redis) return

  try {
    await Promise.all(
      tags.map(async (tag) => {
        const setKey = `${TAG_PREFIX}${tag}`
        const members = (await redis.smembers(setKey)) as string[]
        if (members.length === 0) {
          await redis.del(setKey)
          bumpBust(tag)
          return
        }
        const pipe = redis.pipeline()
        for (const k of members) pipe.del(k)
        pipe.del(setKey)
        await pipe.exec()
        bumpBust(tag)
      }),
    )
  } catch (err) {
    console.error("[cache] bustTags failed", { tags, err })
    for (const tag of tags) bumpFailure(tag)
    await recordError({
      source: "cache",
      message: err instanceof Error ? err.message : String(err),
      stack: err instanceof Error ? err.stack : undefined,
      metadata: { op: "bust", tags },
    })
  }
}
