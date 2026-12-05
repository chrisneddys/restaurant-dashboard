import type { CrewView } from "@/lib/checks/crew"

/**
 * How long the crew page waits before asking the server whether the check
 * changed. Since 2026-12-05 most asks are answered from Redis without waking
 * the database (`src/lib/checks/state-gate.ts`), so a phone can ask often and
 * an owner's checklist edit or a second person's tick shows within seconds.
 *
 * - Someone used the screen in the last 30 minutes: every 15 s.
 * - Nobody has touched it for 30 minutes (a tablet left on the page): every
 *   60 s, so a screen left on all day stays inside Upstash's free commands
 *   and Vercel's free calls. The first touch goes back to 15 s.
 * - Either way, right when the next thing on the clock happens (a window
 *   opening, Submit unlocking, the due time, the window closing) if that is
 *   sooner.
 */
export const ACTIVE_POLL_MS = 15_000
export const IDLE_POLL_MS = 60_000
/** No touch for this long and the page counts as left alone. */
export const IDLE_AFTER_MS = 30 * 60_000
/** Ask a moment after the event, so the server's clock has passed it too. */
const EVENT_SLACK_MS = 2_000
const MIN_DELAY_MS = 5_000
const RECENT_EVENT_MS = 60_000
const RETRY_MS = 10_000

export function nextPollDelay(view: CrewView, idle: boolean, now: number): number {
  const base = idle ? IDLE_POLL_MS : ACTIVE_POLL_MS
  const events: number[] = []
  if (view.active) events.push(view.active.submitFrom, view.active.dueAt, view.active.closesAt)
  if (view.next) events.push(view.next.opensAt)
  // An event that just passed but whose change hasn't shown up yet (the
  // server's clock a little behind, a slow answer): try again shortly.
  if (events.some((t) => t <= now && now - t < RECENT_EVENT_MS)) return Math.min(base, RETRY_MS)
  const upcoming = events.filter((t) => t > now)
  if (upcoming.length === 0) return base
  const untilEvent = Math.min(...upcoming) - now + EVENT_SLACK_MS
  return Math.max(MIN_DELAY_MS, Math.min(base, untilEvent))
}
