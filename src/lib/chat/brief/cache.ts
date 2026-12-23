import { getRedis } from "@/lib/cache/redis"
import { businessDay } from "@/lib/counter/business-date"
import { maxAsOfForTools } from "@/lib/chat/data-as-of"
import { chatPrisma } from "@/lib/chat/prisma-chat"
import { logger } from "@/lib/logger"
import type { ChatToolContext } from "@/lib/chat/tools/types"
import { buildBusinessBrief } from "./build"
import type { BusinessBrief } from "./types"

/**
 * THE BRIEF, CACHED — so a question almost never waits for it.
 *
 * ## Key
 *
 * `account + LA business day + freshness stamp`. The stamp is the newest
 * `MAX(syncedAt)` across the tables the brief reads (`maxAsOfForTools`, the
 * same reading the answer cache keys on, memoised for five minutes), so a
 * sync that lands moves the key by itself — no TTL guesses at when the data
 * changed. A brief is also refreshed after `FRESH_MS` whatever the stamp says,
 * because weather, crew and checks have no stamp.
 *
 * ## Stale-while-revalidate
 *
 *   fresh   (same stamp, same day, younger than FRESH_MS)   → served
 *   stale   (same day, younger than STALE_MS)               → served now, rebuilt in the background
 *   missing (or another day, or older than STALE_MS)        → built, and the question waits
 *
 * Two layers: a per-instance `Map` (0 ms) and Upstash Redis when it is
 * configured (one GET, shared by every instance). Builds for one account are
 * coalesced per instance, so ten questions at once start one build.
 *
 * A brief carries its `asOf`, and a stale brief is labelled with the time it
 * was built, so an answer from it never claims to be newer than it is.
 */

/** Tools whose tables the brief reads; their newest sync is the freshness stamp. */
const STAMP_TOOLS = ["getPnlSummary", "getHourlyTrend", "getTopMenuItems", "getTopInvoices", "getLaborActuals"]

const FRESH_MS = 10 * 60_000
const STALE_MS = 2 * 60 * 60_000
const REDIS_TTL_S = 6 * 60 * 60
/**
 * How long a servable brief waits to learn its stamp. A stamp held in memory
 * answers in well under a millisecond; anything slower is a database read,
 * and that is checked after the answer instead (see `getBusinessBrief`).
 */
const STAMP_PEEK_MS = 15
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
/** v3: newest invoices per store (2026-12-22). v2: windows computed as one period each, "Mon to yesterday" labels (2026-12-20). */
const KEY_PREFIX = "chat-brief:v4:"

interface Entry {
  brief: BusinessBrief
  /** `Date.now()` at build. */
  at: number
}

const memory = new Map<string, Entry>()
const inflight = new Map<string, Promise<BusinessBrief>>()
/** One more build per account, queued behind a build that started before a sync landed. */
const queued = new Map<string, Promise<BusinessBrief>>()

/** Test hook. */
export function clearBriefMemory(): void {
  memory.clear()
  inflight.clear()
  queued.clear()
}

export type BriefState = "fresh" | "stale" | "built"

export interface BriefRead {
  brief: BusinessBrief
  state: BriefState
  /** Time spent getting it, ms. */
  waitedMs: number
}

async function currentStamp(fresh = false): Promise<{ stamp: string; asOf: string | null }> {
  try {
    const asOf = await maxAsOfForTools(STAMP_TOOLS, fresh ? { fresh: true } : {})
    return { stamp: asOf ?? "none", asOf }
  } catch {
    return { stamp: "none", asOf: null }
  }
}

async function readShared(accountId: string): Promise<Entry | null> {
  const redis = getRedis()
  if (!redis) return null
  try {
    const hit = await redis.get<Entry>(`${KEY_PREFIX}${accountId}`)
    return hit && typeof hit === "object" && hit.brief ? hit : null
  } catch (err) {
    logger.warn("[chat-brief] redis read failed", err)
    return null
  }
}

async function writeShared(accountId: string, entry: Entry): Promise<void> {
  const redis = getRedis()
  if (!redis) return
  try {
    await redis.set(`${KEY_PREFIX}${accountId}`, entry, { ex: REDIS_TTL_S })
  } catch (err) {
    logger.warn("[chat-brief] redis write failed", err)
  }
}

function contextFor(accountId: string, ownerId: string | null): ChatToolContext {
  return { accountId, ownerId: ownerId ?? "system", prisma: chatPrisma, activeTools: null }
}

/**
 * Build now (coalesced per account), store in both layers.
 *
 * `afterSync` is the sync jobs' call: the stamp is read past its memo (so the
 * brief is stamped with the sync it follows), and if a build is already
 * running — one that started before the sync's rows landed — ONE more build
 * is queued behind it instead of the refresh being swallowed by it.
 */
export function rebuildBusinessBrief(
  accountId: string,
  opts: {
    ownerId?: string | null
    now?: Date
    ctx?: ChatToolContext
    afterSync?: boolean
    /** Read the stamp past its memo without queueing (the queued build itself). */
    freshStamp?: boolean
  } = {},
): Promise<BusinessBrief> {
  const running = inflight.get(accountId)
  if (running) {
    if (!opts.afterSync) return running
    const waiting = queued.get(accountId)
    if (waiting) return waiting
    const next = running
      .catch(() => undefined)
      .then(() => {
        queued.delete(accountId)
        // Fresh stamp, but no further queueing: whatever runs now started after the sync.
        return rebuildBusinessBrief(accountId, { ...opts, afterSync: false, freshStamp: true })
      })
    queued.set(accountId, next)
    return next
  }
  const fresh = opts.afterSync === true || opts.freshStamp === true
  const run = (async () => {
    const { stamp, asOf } = await currentStamp(fresh)
    const brief = await buildBusinessBrief({
      ctx: opts.ctx ?? contextFor(accountId, opts.ownerId ?? null),
      now: opts.now,
      stamp,
      asOf,
    })
    const entry: Entry = { brief, at: Date.now() }
    memory.set(accountId, entry)
    await writeShared(accountId, entry)
    logger.info(
      `[chat-brief] built accountId=${accountId} ms=${brief.buildMs} chars=${brief.text.length} unavailable=${brief.unavailable.join("|") || "none"}`,
    )
    return brief
  })()
  inflight.set(accountId, run)
  run.then(
    () => inflight.delete(accountId),
    () => inflight.delete(accountId),
  )
  return run
}

/**
 * The account's brief, as fast as it can be had.
 *
 * `background` schedules a stale entry's rebuild; the route passes Next's
 * `after()` so the rebuild outlives the response. Without one the rebuild runs
 * as a floating promise, which is fine in scripts and tests.
 */
export async function getBusinessBrief(
  accountId: string,
  opts: {
    ownerId?: string | null
    now?: Date
    ctx?: ChatToolContext
    background?: (task: () => Promise<unknown>) => void
  } = {},
): Promise<BriefRead> {
  const started = performance.now()
  const now = opts.now ?? new Date()
  const day = businessDay(now)
  const waited = () => Math.round(performance.now() - started)
  const servable = (e: Entry | null): e is Entry =>
    e !== null && e.brief.businessDay === day && Date.now() - e.at < STALE_MS

  /*
   * THE STAMP IS NOT ON THE QUESTION'S PATH.
   *
   * The stamp only decides whether a brief young enough to serve is ALSO
   * current (fresh) or should be rebuilt behind the answer (stale). Either
   * way that brief is what the question gets. It used to be awaited first,
   * and on an instance that had not read it yet that is five `MAX(syncedAt)`
   * reads on a database connection that may not be open: longer than the
   * route waits for a brief at all (`BRIEF_WAIT_MS`), so the first question
   * on every new instance missed a brief that was sitting in Redis and took
   * the slow lane (measured live 2026-12-20: 9.1 s and 9.8 s against 1.3 s).
   * It is read alongside now, and awaited only where nothing can be served.
   */
  const stampRead = currentStamp()
  stampRead.catch(() => undefined)

  let entry = memory.get(accountId) ?? null
  if (!servable(entry) || Date.now() - entry.at >= FRESH_MS) {
    // Another instance may hold a newer one (a sync's rebuild lands there).
    const shared = await readShared(accountId)
    if (shared && (!entry || shared.at > entry.at)) {
      entry = shared
      memory.set(accountId, shared)
    }
  }

  if (servable(entry)) {
    const served = entry
    const young = Date.now() - served.at < FRESH_MS
    const rebuild = () =>
      rebuildBusinessBrief(accountId, opts).catch((err) =>
        logger.warn("[chat-brief] background rebuild failed", err),
      )
    const schedule = (task: () => Promise<unknown>) => {
      if (opts.background) opts.background(task)
      else void task()
    }
    if (!young) {
      if (!inflight.has(accountId)) schedule(rebuild)
      return { brief: served.brief, state: "stale", waitedMs: waited() }
    }
    // Young enough: the stamp says whether a sync has landed since. A stamp
    // already in memory answers at once; one that needs the database is
    // checked after the answer, and a changed one rebuilds for the next.
    const known = await Promise.race([stampRead, wait(STAMP_PEEK_MS).then(() => null)])
    if (known === null) {
      schedule(async () => {
        const { stamp } = await stampRead
        if (stamp !== served.brief.stamp && !inflight.has(accountId)) await rebuild()
      })
      return { brief: served.brief, state: "fresh", waitedMs: waited() }
    }
    if (known.stamp === served.brief.stamp) return { brief: served.brief, state: "fresh", waitedMs: waited() }
    if (!inflight.has(accountId)) schedule(rebuild)
    return { brief: served.brief, state: "stale", waitedMs: waited() }
  }
  const brief = await rebuildBusinessBrief(accountId, opts)
  return { brief, state: "built", waitedMs: waited() }
}

/**
 * For the sync jobs: rebuild every account's brief the sync touched, after
 * the sync's response. The sync routes call it through
 * `refreshBriefsAfterSync` (`./after-sync`), which decides the accounts and
 * runs it in `after()`.
 */
export async function refreshBusinessBriefs(accountIds: readonly string[]): Promise<void> {
  await Promise.all(
    [...new Set(accountIds)].map((id) =>
      rebuildBusinessBrief(id, { afterSync: true }).catch((err) =>
        logger.warn(`[chat-brief] refresh failed accountId=${id}`, err),
      ),
    ),
  )
}
