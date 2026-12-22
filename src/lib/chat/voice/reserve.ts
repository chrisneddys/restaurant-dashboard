import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { recordAiUsage } from "@/lib/monitoring/ai-usage"

/**
 * THE VOICE RESERVE — spend booked when a session's key is minted.
 *
 * The Realtime call runs browser-to-OpenAI, so the server learns what a
 * session cost only when the browser posts its usage. A tab closed before the
 * first flush, a lost beacon or a modified client used to book $0. So the
 * session route books `voiceSessionReserveUsd` (pricing.ts) up front, as its
 * own `AiUsageEvent` row (feature `ask-voice-reserve`, which the daily spend
 * cap sums like every row), and returns the row's id as the session id.
 *
 * Each usage post is booked in full on its own row AND draws the reserve row
 * down by the same amount, floored at zero, in one statement. So a session's
 * total is max(reserve, reported): the reserve until the reported spend
 * passes it, the reported spend after. No schema change.
 *
 * When the session ENDS CLEANLY (the owner taps stop, leaves the page, or the
 * session cap is reached) the browser's last usage post says `final`, and the
 * reserve is settled to zero: what the session used has been reported on its
 * own rows by then, bar a sentence still being read when stop was tapped. Without this a ten-second question stayed booked
 * at the full ten-minute reserve (~$0.37) for good, which showed voice at
 * about 50 times its real cost on 2026-12-20. A session that drops, errors or
 * whose tab is killed never says `final`, so its reserve stands as before.
 */
export const VOICE_RESERVE_FEATURE = "ask-voice-reserve"

/** How long after minting a reserve can still be drawn down. Longer than any session. */
const RESERVE_WINDOW_HOURS = 3

export async function bookVoiceReserve(input: {
  userId: string
  model: string
  costUsd: number
}): Promise<string | null> {
  return recordAiUsage({
    feature: VOICE_RESERVE_FEATURE,
    provider: "openai",
    model: input.model,
    inputTokens: 0,
    outputTokens: 0,
    userId: input.userId,
    costUsd: input.costUsd,
    durationMs: 0,
  })
}

/**
 * Draw `costUsd` off this user's reserve for this session. False when there is
 * no such reserve (another user's id, an old one, a forged one): the caller's
 * full booking then simply stands, which over-counts rather than under-counts.
 */
export async function drawDownVoiceReserve(input: {
  reserveId: string
  userId: string
  costUsd: number
}): Promise<boolean> {
  if (!(input.costUsd > 0)) return false
  try {
    const n = await prisma.$executeRaw`
      UPDATE "AiUsageEvent"
         SET "estimatedCostUsd" = GREATEST("estimatedCostUsd" - ${input.costUsd}::numeric, 0)
       WHERE id = ${input.reserveId}
         AND "userId" = ${input.userId}
         AND feature = ${VOICE_RESERVE_FEATURE}
         AND "occurredAt" > now() - make_interval(hours => ${RESERVE_WINDOW_HOURS})
    `
    return n > 0
  } catch (err) {
    logger.warn("[voice] reserve draw-down failed; usage booked in full", err)
    return false
  }
}

/**
 * Settle this user's reserve for this session to zero: the session ended
 * cleanly and its usage was reported in full on `ask-voice` rows. False when
 * there is no such reserve (another user's, an old or a forged id).
 */
export async function settleVoiceReserve(input: { reserveId: string; userId: string }): Promise<boolean> {
  try {
    const n = await prisma.$executeRaw`
      UPDATE "AiUsageEvent"
         SET "estimatedCostUsd" = 0
       WHERE id = ${input.reserveId}
         AND "userId" = ${input.userId}
         AND feature = ${VOICE_RESERVE_FEATURE}
         AND "occurredAt" > now() - make_interval(hours => ${RESERVE_WINDOW_HOURS})
    `
    return n > 0
  } catch (err) {
    logger.warn("[voice] reserve settle failed; reserve stands", err)
    return false
  }
}
