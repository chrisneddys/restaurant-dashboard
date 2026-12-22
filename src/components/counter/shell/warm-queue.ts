/**
 * The pages the app fetches before anyone asks, one at a time while nothing
 * else is happening.
 *
 * `IntentLink` fetches a page when a finger lands on its link, which is only
 * ~80 ms before the tap completes: not enough on a phone network, so the
 * reader still met a skeleton. The few links people press most (the bottom
 * bar, the open section's own pages) are marked `warm`, and wait here for a
 * quiet moment after the page has settled. Then the tap has nothing to wait
 * for.
 *
 * Kept small on purpose, because each one is a real page render on the
 * server: only marked links, one every `GAP_MS`, never while the tab is
 * hidden, never on a connection asking to save data. The router keeps what
 * was fetched (`staleTimes` in next.config.ts), so going back and forth does
 * not fetch again.
 */
const SETTLE_MS = 700
const GAP_MS = 180

const waiting = new Set<() => void>()
let timer: ReturnType<typeof setTimeout> | null = null

function savesData(): boolean {
  const c = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
  return Boolean(c?.saveData) || c?.effectiveType === "2g" || c?.effectiveType === "slow-2g"
}

function whenIdle(run: () => void) {
  // Safari has no requestIdleCallback; the gap between turns is enough there.
  if (typeof requestIdleCallback === "function") requestIdleCallback(run, { timeout: 1000 })
  else run()
}

function next(delay: number) {
  if (timer !== null || waiting.size === 0) return
  timer = setTimeout(() => {
    timer = null
    if (waiting.size === 0) return
    if (document.hidden) {
      document.addEventListener("visibilitychange", () => next(SETTLE_MS), { once: true })
      return
    }
    whenIdle(() => {
      const first = waiting.values().next().value
      if (first) {
        waiting.delete(first)
        first()
      }
      next(GAP_MS)
    })
  }, delay)
}

/** Run `fetchIt` in a quiet moment. Returns the way to call it off. */
export function warmLater(fetchIt: () => void): () => void {
  if (savesData()) return () => {}
  waiting.add(fetchIt)
  next(SETTLE_MS)
  return () => {
    waiting.delete(fetchIt)
    // Nothing left to fetch: stop the clock rather than let it fire for no one.
    if (waiting.size === 0 && timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
}
