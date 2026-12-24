/**
 * Gets `POST /api/chat` ready before the first question: one empty GET to the
 * same route (see its `GET`), so the route's code, the database connection,
 * the freshness stamps and the brief are in place while the owner is typing.
 *
 * Its own module, with no imports, so the palette and the Ask pages can call
 * it without pulling the AI SDK into their first JavaScript.
 */
/** At most one warm-up every few minutes per tab, however often the page is opened. */
const WARM_EVERY_MS = 4 * 60_000
let warmedAt = 0

export function warmAskRoute(now: number = Date.now()): void {
  if (typeof fetch !== "function" || now - warmedAt < WARM_EVERY_MS) return
  warmedAt = now
  void fetch("/api/chat", { method: "GET", credentials: "same-origin", priority: "low" } as RequestInit).catch(
    () => undefined,
  )
}

/** Test hook. */
export function resetAskWarm(): void {
  warmedAt = 0
}
