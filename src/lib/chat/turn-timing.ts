/**
 * WHICH LANE ANSWERED, AND HOW FAST — recorded on every turn without a schema
 * change.
 *
 * Production schema changes need their own owner-approved step, so the timing
 * rides in columns that already exist:
 *
 *   - `AiUsageEvent.feature`   "chat-fast" for the fast lane's call, "chat" for
 *                              the tool loop's (an escalated turn writes both;
 *                              the spend cap sums every feature, so both count)
 *   - `AiUsageEvent.durationMs` the call's own wall time
 *   - `ChatTurn.finishReason`  the model's finish reason, then `;key=value`
 *                              pairs: `stop;lane=fast;ttft=840;first=910;total=1380`
 *
 * `finishReason === "cached"` stays exactly that for an answer-cache hit,
 * because `adapters/ask.ts` compares it as a whole string.
 *
 * The same numbers go to the client on the message metadata (`lane`,
 * `firstTokenMs`, `firstPartMs`, `totalMs`).
 */

export type ChatLane = "fast" | "tools" | "escalated" | "cached"

export interface TurnTiming {
  lane: ChatLane
  /** Model's first token, from the request's start. */
  firstTokenMs: number | null
  /** The first part the reader could see (the filed verdict, or the first text), from the request's start. */
  firstPartMs: number | null
  totalMs: number
  /** Why a fast attempt handed over, for an escalated turn. */
  escalation?: string | null
}

const clean = (s: string) => s.replace(/[;=\s]+/g, "_").slice(0, 60)

/** `stop;lane=fast;ttft=840;first=910;total=1380` — fits `ChatTurn.finishReason`. */
export function encodeTurnTiming(finishReason: string | null | undefined, t: TurnTiming): string {
  const pairs = [
    `lane=${t.lane}`,
    t.firstTokenMs !== null ? `ttft=${Math.round(t.firstTokenMs)}` : null,
    t.firstPartMs !== null ? `first=${Math.round(t.firstPartMs)}` : null,
    `total=${Math.round(t.totalMs)}`,
    t.escalation ? `why=${clean(t.escalation)}` : null,
  ].filter(Boolean)
  return [finishReason ?? "unknown", ...pairs].join(";")
}

/** The inverse, for anything reading `ChatTurn` back (reports, the bench). */
export function parseTurnTiming(
  stored: string | null | undefined,
): { finishReason: string | null; timing: Partial<TurnTiming> } {
  if (!stored) return { finishReason: null, timing: {} }
  const [reason, ...pairs] = stored.split(";")
  const timing: Partial<TurnTiming> = {}
  for (const p of pairs) {
    const [k, v] = p.split("=")
    if (k === "lane") timing.lane = v as ChatLane
    else if (k === "ttft") timing.firstTokenMs = Number(v)
    else if (k === "first") timing.firstPartMs = Number(v)
    else if (k === "total") timing.totalMs = Number(v)
    else if (k === "why") timing.escalation = v
  }
  return { finishReason: reason || null, timing }
}
