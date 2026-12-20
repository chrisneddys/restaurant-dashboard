import { NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions } from "@/lib/auth"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"
import { recordAiUsage } from "@/lib/monitoring/ai-usage"
import { VOICE_REALTIME_MODEL, VOICE_STT_MODEL } from "@/lib/chat/voice/config"
import { sanitizeVoiceUsage, voiceCostUsd } from "@/lib/chat/voice/pricing"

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
 */
export async function POST(req: Request) {
  const session = await getServerSession(authOptions)
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const limited = await rateLimit(req, RATE_LIMIT_TIERS.moderate)
  if (limited) return limited

  const body = await req.json().catch(() => null)
  const usage = sanitizeVoiceUsage(body)
  if (!usage) return new NextResponse(null, { status: 204 })

  await recordAiUsage({
    feature: "ask-voice",
    provider: "openai",
    model: VOICE_REALTIME_MODEL,
    inputTokens: usage.textInTokens + usage.audioInTokens,
    cachedTokens: usage.textCachedInTokens + usage.audioCachedInTokens,
    outputTokens: usage.textOutTokens + usage.audioOutTokens,
    userId: session.user.id,
    costUsd: voiceCostUsd(usage, VOICE_REALTIME_MODEL, VOICE_STT_MODEL),
  })
  return new NextResponse(null, { status: 204 })
}
