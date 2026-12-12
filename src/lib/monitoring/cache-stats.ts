import { after } from "next/server"
import { randomUUID } from "node:crypto"
import { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"

type Counter = { hits: number; misses: number; writes: number; busts: number; failures: number }

const counters = new Map<string, Counter>()

// Was 200, paired with a 10-minute cron that was never wired up — so on this
// traffic no instance ever reached the threshold before exiting and CacheStat
// sat two months stale while the admin cache page read from it. The cron is
// gone (an HTTP call flushes one arbitrary lambda's Map, not the fleet's), so
// this is the only path that can work; it has to fire at real traffic.
const FLUSH_EVERY_OPS = 25
let opsSinceFlush = 0

function getOrCreate(prefix: string): Counter {
  let c = counters.get(prefix)
  if (!c) {
    c = { hits: 0, misses: 0, writes: 0, busts: 0, failures: 0 }
    counters.set(prefix, c)
  }
  return c
}

function runFlush(): Promise<void> {
  return flushCacheStats().then(
    () => undefined,
    (err) => console.error("[cache-stats] flush failed", err),
  )
}

/**
 * Every FLUSH_EVERY_OPS operations, schedule a flush for after the response
 * (`after`), so the write neither delays nor shares a connection with the
 * render. Outside a request (scripts, and anything else `after` refuses) it
 * throws synchronously; then the flush runs fire-and-forget, with its own
 * catch, so it can never become an unhandled rejection.
 *
 * The counter resets when the flush is scheduled, not when it runs, so one
 * request schedules one flush per 25 operations. The flush snapshots the map
 * when it runs, so a later flush finding it empty is a no-op.
 */
function maybeFlush() {
  opsSinceFlush++
  if (opsSinceFlush < FLUSH_EVERY_OPS) return
  opsSinceFlush = 0
  try {
    after(runFlush)
  } catch {
    void runFlush()
  }
}

export function bumpHit(prefix: string)     { getOrCreate(prefix).hits++;     maybeFlush() }
export function bumpMiss(prefix: string)    { getOrCreate(prefix).misses++;   maybeFlush() }
export function bumpWrite(prefix: string)   { getOrCreate(prefix).writes++;   maybeFlush() }
export function bumpBust(prefix: string)    { getOrCreate(prefix).busts++;    maybeFlush() }
export function bumpFailure(prefix: string) { getOrCreate(prefix).failures++; maybeFlush() }

/**
 * Add all in-process counters to CacheStat in ONE statement: a multi-row
 * `INSERT … ON CONFLICT ("hourBucket", "keyPrefix") DO UPDATE` that adds each
 * row's counts to the stored ones. Snapshots and clears the in-process map
 * synchronously before the DB work, so bumps during the flush land in the
 * next one and two overlapping flushes write disjoint counts; the additive
 * `DO UPDATE` is atomic per row, so two statements on the same bucket both
 * land.
 *
 * The statement is all-or-nothing: on failure every snapshotted count is
 * restored for the next pass, never lost and never written twice.
 *
 * Sent through `$queryRaw`, not `$executeRaw`: the Prisma write hook
 * (`withClosedRangeBust` in `@/lib/prisma`) treats any `$executeRaw` as a
 * figure write and would bump the global generation — dropping every saved
 * figure — every 25 cache operations. CacheStat is monitoring, not a figure,
 * so it must move no version; `$queryRaw` is not a write op to the hook.
 *
 * Note on serverless: counters are PER-PROCESS. On Vercel each lambda
 * instance has its own Map. Counts below FLUSH_EVERY_OPS are lost when the
 * process exits. The CacheStat panel is therefore directional, not exact.
 * Acceptable for monitoring; not for billing.
 */
export async function flushCacheStats(): Promise<{ flushed: number }> {
  if (counters.size === 0) return { flushed: 0 }

  const snapshot = new Map(counters)
  counters.clear()
  opsSinceFlush = 0

  const hour = new Date()
  hour.setMinutes(0, 0, 0)

  const rows = [...snapshot].map(
    ([prefix, c]) => Prisma.sql`(
      ${randomUUID()}, ${hour}, ${prefix},
      ${c.hits}, ${c.misses}, ${c.writes}, ${c.busts}, ${c.failures}
    )`,
  )

  try {
    await prisma.$queryRaw(Prisma.sql`
      INSERT INTO "CacheStat"
        ("id", "hourBucket", "keyPrefix", "hits", "misses", "writes", "busts", "failures")
      VALUES ${Prisma.join(rows)}
      ON CONFLICT ("hourBucket", "keyPrefix") DO UPDATE SET
        "hits"     = "CacheStat"."hits"     + EXCLUDED."hits",
        "misses"   = "CacheStat"."misses"   + EXCLUDED."misses",
        "writes"   = "CacheStat"."writes"   + EXCLUDED."writes",
        "busts"    = "CacheStat"."busts"    + EXCLUDED."busts",
        "failures" = "CacheStat"."failures" + EXCLUDED."failures"
    `)
    return { flushed: snapshot.size }
  } catch (err) {
    console.error("[cache-stats] flush failed", err)
    // Restore counts so the next pass writes them.
    for (const [prefix, c] of snapshot) {
      const restore = getOrCreate(prefix)
      restore.hits     += c.hits
      restore.misses   += c.misses
      restore.writes   += c.writes
      restore.busts    += c.busts
      restore.failures += c.failures
    }
    return { flushed: 0 }
  }
}

/**
 * "pnl:account:xyz" → "pnl". For ungrouped keys (no colon), the whole key
 * is the prefix. Used to bucket counters by namespace.
 */
export function prefixOf(cacheKey: string): string {
  const idx = cacheKey.indexOf(":")
  return idx > 0 ? cacheKey.slice(0, idx) : cacheKey
}
