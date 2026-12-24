/**
 * What a turn cost and where it was recorded — one shape, two sources.
 *
 * `POST /api/chat` stamps this on the assistant message as metadata at
 * `finish` (see `messageMetadata` in the route); `adapters/ask.ts` reads the
 * same fields back off `ChatTurn` + `AiUsageEvent` for a thread opened from
 * the rail. The footer under an answer prints these and nothing it estimated
 * itself: a turn with no usage row prints no cost (D2).
 */
export interface AskTurnMeta {
  /** The `ChatTurn` row this answer became — what a thumb writes to. */
  chatTurnId: string | null
  costUsd: number | null
  durationMs: number | null
  /** `ChatTurn.feedback` as stored: `up`, `down:<reason>`, or nothing yet. */
  feedback: string | null
  /**
   * Served from the answer cache rather than computed by the model.
   *
   * The footer says so. Without it a cached turn reads as "$0.000 · 0.2s",
   * which is true of THIS turn and invites the reader to conclude the model
   * got cheaper — the answer was simply already known.
   */
  cached: boolean
  /** When the answer this turn replayed was first written, ISO. Cached turns only. */
  cachedAt: string | null
  /** Tools that came back with an error this turn — the sources the answer could not read. */
  failed: string[]
  /**
   * Why each of them did not come back, by tool name.
   *
   * The route has always persisted `ChatTurn.toolErrors` as
   * `{ toolName: message }`, and this shape kept only `Object.keys` of it — so
   * a timeout, a permission error and a bad argument all reached the reader as
   * the same three words, "did not come back". The message is already on the
   * row; it was being thrown away one step before the screen.
   */
  failedReasons: Record<string, string>
  /** The model ran out of room before it finished. */
  cut?: boolean
}

/**
 * Why a question got no answer, in the owner's words. The SDK puts a refused
 * request's whole body in `error.message`, so this reads the code out of it
 * and never prints what it does not recognise.
 */
export function ownerFailure(error: unknown): string {
  const raw = (error instanceof Error ? error.message : typeof error === "string" ? error : "").trim()
  let code = ""
  try {
    const body: unknown = JSON.parse(raw)
    if (body && typeof body === "object") code = String((body as { error?: unknown }).error ?? "")
  } catch {
    // Not a refusal's body.
  }
  if (code === "daily_budget_reached") return "Today's AI limit is used up. It works again after midnight."
  if (/unauthori/i.test(code)) return "You've been signed out. Sign in again, then ask."
  if (/owner-only|forbidden/i.test(code)) return "Only owners can ask questions here."
  if (/too many|rate.?limit/i.test(code)) return "That was a lot of questions at once. Wait a minute, then ask again."
  if (/not found/i.test(code)) return "That conversation was deleted. Ask again to start a new one."
  if (/failed to fetch|network|load failed|connection/i.test(raw)) return "No connection. Check the internet, then ask again."
  // Sentences the server wrote for the owner, mid-answer (`ownerErrorMessage`).
  if (OWNER_SENTENCES.has(raw)) return raw
  return FAILED_SENTENCE
}

/**
 * What is stored at the end of an answer that never finished. The chat reads
 * it back when the conversation is replayed; the reader sees the state it
 * names (`unfinishedFrom`), never the words.
 */
export const UNFINISHED_NOTES = {
  STOPPED: "[Stopped before the answer finished.]",
  RATE_LIMITED: "[This answer failed: the AI provider was rate-limiting requests.]",
  ERROR: "[This answer failed before it finished.]",
} as const

/** A stored answer's own words, and how it ended when it did not finish. */
export function unfinishedFrom(stored: string): { text: string; ended: "stopped" | "failed" | null } {
  const text = stored.trimEnd()
  for (const [kind, note] of Object.entries(UNFINISHED_NOTES)) {
    if (text.endsWith(note)) return { text: text.slice(0, -note.length).trim(), ended: kind === "STOPPED" ? "stopped" : "failed" }
  }
  return { text: stored, ended: null }
}

export const FAILED_SENTENCE = "The answer didn't come back. Ask again."
export const BUSY_SENTENCE = "The AI is busy right now. Wait a minute, then ask again."
export const SLOW_SENTENCE = "That took too long, so it was stopped. Ask again."
const OWNER_SENTENCES: ReadonlySet<string> = new Set([FAILED_SENTENCE, BUSY_SENTENCE, SLOW_SENTENCE])

/**
 * One short clause for why a source is missing, in the owner's words.
 *
 * Never the message itself. Raw errors name columns, tables and arguments,
 * and one reached the owner on 2026-12-22 ("unknown column "id" for this
 * dataset; columns: store, day, ..."). The full text is in the server log.
 */
export function failureClause(raw: string | undefined): string {
  const m = (raw ?? "").trim()
  if (/not owned|unauthori|forbidden|permission/i.test(m)) return "not available on this account"
  if (/rate.?limit|429/i.test(m)) return "too many questions at once"
  if (/timeout|timed out|ETIMEDOUT|AbortError/i.test(m)) return "took too long to read"
  return "could not be read just now"
}

/** The model named a column or argument the lookup does not take. The data was fine. */
function isMisasked(raw: string): boolean {
  return /unknown column|orderBy|refused:|needs (a|an|at least|one|values)\b|limited to|invalid|validation|expected|must be/i.test(raw)
}

/**
 * The failures an answer still has to own up to.
 *
 * A turn often misses once and gets it right on the next step. Naming that
 * first miss under a finished answer told the owner something was missing when
 * nothing was. A failure is settled when the same lookup came back AFTER it,
 * or, if the lookup was only asked wrongly, when any lookup answered at all.
 *
 * @param after lookups known to have come back after these failures.
 * @param ever  every lookup that came back in the turn, in any order.
 */
export function openFailures(
  errors: Record<string, string>,
  { after = [], ever = [] }: { after?: readonly string[]; ever?: readonly string[] },
): Record<string, string> {
  const answered = [...after, ...ever].some((t) => !NOT_A_SOURCE.has(t))
  return Object.fromEntries(
    Object.entries(errors).filter(([tool, raw]) => !after.includes(tool) && !(answered && isMisasked(raw))),
  )
}

/** Lookups that read no figures: one coming back settles nothing. */
const NOT_A_SOURCE = new Set(["fileReturn", "describeSchema", "listStores"])

/** Reads the route's metadata off a UI message; `null` if it never landed. */
export function readAskTurnMeta(metadata: unknown): AskTurnMeta | null {
  if (!metadata || typeof metadata !== "object") return null
  const m = metadata as Record<string, unknown>
  if (typeof m.chatTurnId !== "string") return null
  return {
    chatTurnId: m.chatTurnId,
    costUsd: typeof m.costUsd === "number" ? m.costUsd : null,
    durationMs: typeof m.durationMs === "number" ? m.durationMs : null,
    feedback: typeof m.feedback === "string" ? m.feedback : null,
    cached: m.cached === true,
    cachedAt: typeof m.cachedAt === "string" ? m.cachedAt : null,
    failed: Array.isArray(m.failed) ? m.failed.filter((t): t is string => typeof t === "string") : [],
    failedReasons: readFailedReasons(m.failedReasons),
    ...(m.cut === true ? { cut: true } : {}),
  }
}

/** `{ toolName: message }` off metadata or a `ChatTurn.toolErrors` row. */
export function readFailedReasons(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {}
  const out: Record<string, string> = {}
  for (const [tool, message] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof message === "string" && message.trim()) out[tool] = message
  }
  return out
}
