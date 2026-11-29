/**
 * Sends the in-memory usage counts to Redis: one command, at most once every
 * five minutes per server instance. The roll-up job drains the list into the
 * database (`scripts/cron/usage-rollup.ts`).
 *
 * An instance recycled before it flushes loses at most five minutes of its own
 * counts. Redis missing, slow or failing: the counts are dropped and the
 * request that triggered the flush is untouched.
 */
import { waitUntil } from "@vercel/functions"
import { count, oldestAgeMs, takePending } from "./meter"
import { rawRedis } from "./raw-redis"

export const PENDING_KEY = "usage:pending"
export const FLUSH_AFTER_MS = 300_000
const REDIS_WAIT_MS = 800
/**
 * How long the flush on SIGTERM waits for Redis. Vercel allows a function
 * 500 ms after SIGTERM and then terminates it, so the shutdown flush must
 * give up well inside that (the 800 ms cap above would be cut off mid-send).
 */
export const SHUTDOWN_WAIT_MS = 400

/**
 * Only production sends. A preview deploy and a developer's machine usually
 * share production's Redis, and their requests and CPU are not production's
 * usage. Read at call time so a test can set it.
 */
const sends = (): boolean => process.env.VERCEL_ENV === "production"

let flushing = false

export async function flushNow(waitMs = REDIS_WAIT_MS): Promise<void> {
  try {
    if (!sends()) return
    const redis = rawRedis()
    const payload = takePending()
    if (!redis || !payload) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("usage flush timed out")), waitMs)
    })
    try {
      await Promise.race([redis.rpush(PENDING_KEY, JSON.stringify(payload)), late])
      count("other", "redisCommands")
    } finally {
      clearTimeout(timer)
    }
  } catch {
    // Dropped. Counting never fails a request.
  }
}

/**
 * Called as each request ends. `waitUntil` keeps the instance alive until the
 * command is sent, after the response has gone.
 */
export function maybeFlush(now = Date.now()): void {
  try {
    if (flushing || oldestAgeMs(now) <= FLUSH_AFTER_MS) return
    if (!sends()) {
      // Nothing will ever be sent from here; drop the counts so they cannot pile up.
      takePending()
      return
    }
    flushing = true
    const done = flushNow().finally(() => {
      flushing = false
    })
    waitUntil(done)
  } catch {
    // `waitUntil` outside a request: the flush still runs, it is only not held open.
  }
}

let shutdownInstalled = false

/**
 * Sends what is pending when the platform asks the instance to stop. Without
 * this, an instance that goes quiet for under five minutes and is then
 * recycled loses everything it counted.
 *
 * The listener only flushes; it never calls `process.exit`, on purpose
 * (checked 2026-11-28). Vercel's Functions API reference ("SIGTERM signal")
 * says a function gets SIGTERM before it is terminated, may run "up to 500
 * milliseconds" after it, and "after this period, the function instance will
 * be terminated immediately"; its own example handler only cleans up. Exiting
 * here would cut short any request still finishing on the instance. Off
 * Vercel, `next start` installs its own SIGTERM handler that exits with 143
 * after its cleanup, so adding a listener does not keep a local server or a
 * container alive. And off production `flushNow` sends nothing at all.
 * The wait is `SHUTDOWN_WAIT_MS`, inside the 500 ms.
 */
export function installShutdownFlush(): void {
  if (shutdownInstalled) return
  shutdownInstalled = true
  process.once("SIGTERM", () => {
    void flushNow(SHUTDOWN_WAIT_MS)
  })
}

export function resetFlushForTest(): void {
  flushing = false
  shutdownInstalled = false
}
