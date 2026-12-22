import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"
import { recordAiUsage } from "@/lib/monitoring/ai-usage"
import { VOICE_REALTIME_MODEL, VOICE_STT_MODEL } from "@/lib/chat/voice/config"
import { sanitizeVoiceUsage, voiceCostUsd } from "@/lib/chat/voice/pricing"
import { drawDownVoiceReserve, settleVoiceReserve } from "@/lib/chat/voice/reserve"

/**
 * POST /api/chat/voice/usage — book what a voice session spent.
 *
 * The Realtime call runs browser-to-OpenAI, so OpenAI's usage blocks
 * (`response.done` for the voice, transcription `usage` for the mic) reach
 * the browser only. The hook sums them and posts them here about once a
 * minute and when voice stops (`sendBeacon`). The server prices them itself
 * (`voiceCostUsd`) and clamps every field, so the body can only say how many
 * tokens and seconds — never what they cost — and a forged body can neither
 * zero nor explode the ledger. It lands in `AiUsageEvent` as feature
 * `ask-voice`, which is what the daily spend cap sums.
 *
 * With the `voiceSessionId` the session route returned, the same amount is
 * drawn off that session's reserve (`@/lib/chat/voice/reserve`), so a session
 * costs max(reserve, reported) rather than both. The post sent when voice is
 * stopped cleanly carries `final: true`; after booking it, the reserve is
 * settled to zero, so a finished session costs exactly what it reported (it
 * may carry no usage at all, only the id and `final`). Owner-only, like the
 * session route: nobody else can open a voice session to report on.
 */
export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!hasOwnerAccess(session.user.role)) {
    return NextResponse.json({ error: "Voice is owner-only for now" }, { status: 403 })
  }
  const limited = await rateLimit(req, RATE_LIMIT_TIERS.moderate)
  if (limited) return limited

  const body = await req.json().catch(() => null)
  const raw = (body ?? {}) as { voiceSessionId?: unknown; final?: unknown }
  const sessionId =
    typeof raw.voiceSessionId === "string" && raw.voiceSessionId.length > 0 && raw.voiceSessionId.length <= 64
      ? raw.voiceSessionId
      : null
  const usage = sanitizeVoiceUsage(body)

  // Null when the write failed: then the reserve is the only record of this
  // spend, so it is neither drawn down nor settled.
  let booked = true
  if (usage) {
    const costUsd = voiceCostUsd(usage, VOICE_REALTIME_MODEL, VOICE_STT_MODEL)
    const rowId = await recordAiUsage({
      feature: "ask-voice",
      provider: "openai",
      model: VOICE_REALTIME_MODEL,
      inputTokens: usage.textInTokens + usage.audioInTokens,
      cachedTokens: usage.textCachedInTokens + usage.audioCachedInTokens,
      outputTokens: usage.textOutTokens + usage.audioOutTokens,
      userId: session.user.id,
      costUsd,
    })
    booked = rowId !== null
    if (sessionId && booked) await drawDownVoiceReserve({ reserveId: sessionId, userId: session.user.id, costUsd })
  }
  if (sessionId && booked && raw.final === true) {
    await settleVoiceReserve({ reserveId: sessionId, userId: session.user.id })
  }
  return new NextResponse(null, { status: 204 })
}
