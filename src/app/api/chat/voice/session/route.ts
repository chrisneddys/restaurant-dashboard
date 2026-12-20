import { createHash } from "node:crypto"
import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { checkDailyBudget } from "@/lib/chat/spend-cap"
import { loadVoiceVocabulary, type VocabularyDb } from "@/lib/chat/voice/vocabulary"
import { VOICE_MAX_SESSION_MS, voiceSessionReserveUsd } from "@/lib/chat/voice/pricing"
import { bookVoiceReserve } from "@/lib/chat/voice/reserve"
import {
  buildVoiceSessionRequest,
  REALTIME_CLIENT_SECRETS_URL,
  VOICE_REALTIME_MODEL,
  VOICE_STT_MODEL,
} from "@/lib/chat/voice/config"

/**
 * POST /api/chat/voice/session — a short-lived key for one voice session.
 *
 * The browser cannot hold `OPENAI_API_KEY`, so this mints an ephemeral
 * client secret (`/v1/realtime/client_secrets`) with the whole session
 * configuration baked in — model, noise reduction, VAD, transcription with
 * the account's own store and menu names as hints, and the read-aloud-only
 * instructions — and the browser uses it once to open its WebRTC call. The
 * browser cannot widen any of that: the secret carries the configuration.
 *
 * Guarded like `/api/chat`: a session, owner access, the per-user rate limit
 * and the daily AI spend cap, checked before anything is billed.
 *
 * SPEND IS BOOKED HERE, NOT ONLY WHEN THE BROWSER REPORTS IT. A minted key
 * books a reserve for a whole `VOICE_MAX_SESSION_MS` session (see
 * `@/lib/chat/voice/reserve`); the usage the browser posts to
 * `/api/chat/voice/usage` with `voiceSessionId` draws that down rather than
 * adding to it. The browser is told `maxSessionMs` and ends the call there:
 * OpenAI's client secrets have no session-length setting (`expires_after`
 * bounds only when a session may START), so the cap is the client's to keep
 * and the reserve is what it costs if it does not report.
 *
 * The secret is returned with `no-store` and never logged.
 */
export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!hasOwnerAccess(session.user.role)) {
    return NextResponse.json({ error: "Voice is owner-only for now" }, { status: 403 })
  }

  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) {
    logger.error("[voice] OPENAI_API_KEY is not set")
    return NextResponse.json({ error: "voice_unavailable" }, { status: 503 })
  }

  const accountId = session.user.accountId
  // Both in parallel: the vocabulary is cached per account, the budget per
  // minute, so a warm start is two memory reads.
  // The rate limit rides along with them (it is a Redis round trip of its
  // own, and was the first ~50 ms of every voice start); it is still the
  // first verdict applied.
  const [limited, budget, keywords] = await Promise.all([
    rateLimit(req, RATE_LIMIT_TIERS.moderate),
    checkDailyBudget(accountId),
    loadVoiceVocabulary(prisma as unknown as VocabularyDb, accountId).catch(() => [] as string[]),
  ])
  if (limited) return limited
  if (budget.overBudget) {
    logger.warn(
      `[voice] accountId=${accountId} over daily AI budget spent=${budget.spentUsd} budget=${budget.budgetUsd}`,
    )
    return NextResponse.json(
      {
        error: "daily_budget_reached",
        message: `This account has reached its daily AI limit of $${budget.budgetUsd.toFixed(2)}.`,
      },
      { status: 429, headers: { "Retry-After": "3600" } },
    )
  }

  let res: Response
  try {
    res = await fetch(REALTIME_CLIENT_SECRETS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "OpenAI-Safety-Identifier": safetyId(session.user.id),
      },
      body: JSON.stringify(buildVoiceSessionRequest({ keywords })),
      signal: AbortSignal.timeout(8_000),
    })
  } catch (err) {
    logger.error("[voice] client secret request failed", err)
    return NextResponse.json({ error: "upstream_unreachable" }, { status: 502 })
  }
  if (!res.ok) {
    // OpenAI's error body names the bad field; it never contains a secret.
    const detail = await res.text().catch(() => "")
    logger.error(`[voice] client secret refused status=${res.status} ${detail.slice(0, 500)}`)
    return NextResponse.json({ error: "upstream_refused" }, { status: 502 })
  }
  const data = (await res.json().catch(() => null)) as { value?: unknown; expires_at?: unknown } | null
  if (!data || typeof data.value !== "string" || !data.value) {
    logger.error("[voice] client secret response had no value")
    return NextResponse.json({ error: "upstream_invalid" }, { status: 502 })
  }

  // Booked once the key exists (a refused mint costs nothing), before the
  // browser can open a call with it.
  const voiceSessionId = await bookVoiceReserve({
    userId: session.user.id,
    model: VOICE_REALTIME_MODEL,
    costUsd: voiceSessionReserveUsd(VOICE_REALTIME_MODEL, VOICE_STT_MODEL),
  })

  return NextResponse.json(
    {
      value: data.value,
      expiresAt: typeof data.expires_at === "number" ? data.expires_at : null,
      model: VOICE_REALTIME_MODEL,
      sttModel: VOICE_STT_MODEL,
      // Post with every usage flush, so it draws down the reserve.
      voiceSessionId,
      // End the call here; the reserve covers a session this long.
      maxSessionMs: VOICE_MAX_SESSION_MS,
    },
    { headers: { "Cache-Control": "no-store" } },
  )
}

/** A stable, non-reversible id for OpenAI's abuse tracking. */
function safetyId(userId: string): string {
  return createHash("sha256").update(`ask-voice:${userId}`).digest("hex")
}
