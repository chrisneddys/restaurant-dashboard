/**
 * What a minute of voice costs, priced on the server from usage the browser
 * forwards (the Realtime call runs browser-to-OpenAI, so the server never
 * sees OpenAI's usage blocks itself).
 *
 * Rates read 2026-12-20:
 * - https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini
 * - https://developers.openai.com/api/docs/pricing ("Speech and transcription")
 *
 * `src/lib/monitoring/ai-usage.ts` has no rows for these models and is not
 * this module's to edit, so the cost is computed here and handed to
 * `recordAiUsage` as `costUsd`, the path that file documents for calls not
 * priced by its token table.
 */

/** USD per 1M tokens, by kind. */
export const REALTIME_PRICING_PER_MTOK: Record<
  string,
  { textIn: number; textCachedIn: number; textOut: number; audioIn: number; audioCachedIn: number; audioOut: number }
> = {
  "gpt-realtime-2.1-mini": {
    textIn: 0.6,
    textCachedIn: 0.06,
    textOut: 2.4,
    audioIn: 10,
    audioCachedIn: 0.3,
    audioOut: 20,
  },
}

/** USD per minute of transcribed audio. */
export const TRANSCRIBE_PRICING_PER_MINUTE: Record<string, number> = {
  "gpt-transcribe": 0.0045,
  "gpt-live-transcribe": 0.017,
  "gpt-4o-mini-transcribe": 0.003,
  "gpt-4o-transcribe": 0.006,
}

/** One flush of usage from the browser, summed over the responses it covers. */
export interface VoiceUsage {
  textInTokens: number
  textCachedInTokens: number
  audioInTokens: number
  audioCachedInTokens: number
  textOutTokens: number
  audioOutTokens: number
  transcribeSeconds: number
  /** Transcription reported in tokens rather than seconds (priced at the per-minute equivalent is impossible, so booked at a ceiling). */
  transcribeTokens: number
}

export function emptyVoiceUsage(): VoiceUsage {
  return {
    textInTokens: 0,
    textCachedInTokens: 0,
    audioInTokens: 0,
    audioCachedInTokens: 0,
    textOutTokens: 0,
    audioOutTokens: 0,
    transcribeSeconds: 0,
    transcribeTokens: 0,
  }
}

/**
 * Ceilings for a single flush. The browser flushes about once a minute, and a
 * minute of speech is on the order of 1–2k audio tokens. Anything past these
 * is a bug or a forged body; it is clamped, not trusted, so a bad client can
 * neither blow the ledger up nor zero it with negatives.
 */
const MAX_PER_FLUSH: VoiceUsage = {
  textInTokens: 200_000,
  textCachedInTokens: 200_000,
  audioInTokens: 200_000,
  audioCachedInTokens: 200_000,
  textOutTokens: 50_000,
  audioOutTokens: 100_000,
  transcribeSeconds: 3_600,
  transcribeTokens: 200_000,
}

/** Parse an untrusted body into clamped, non-negative integers. */
export function sanitizeVoiceUsage(body: unknown): VoiceUsage | null {
  if (!body || typeof body !== "object") return null
  const src = body as Record<string, unknown>
  const out = emptyVoiceUsage()
  let any = false
  for (const key of Object.keys(out) as (keyof VoiceUsage)[]) {
    const v = Number(src[key] ?? 0)
    const clean = Number.isFinite(v) ? Math.min(Math.max(0, v), MAX_PER_FLUSH[key]) : 0
    out[key] = key === "transcribeSeconds" ? clean : Math.round(clean)
    if (out[key] > 0) any = true
  }
  return any ? out : null
}

/** The dearest realtime row: an unpriced model is over-counted, never booked at $0. */
function realtimeRate(model: string) {
  const row = REALTIME_PRICING_PER_MTOK[model]
  if (row) return row
  const rows = Object.values(REALTIME_PRICING_PER_MTOK)
  const max = (k: keyof (typeof rows)[number]) => Math.max(...rows.map((r) => r[k]))
  return {
    textIn: max("textIn"),
    textCachedIn: max("textCachedIn"),
    textOut: max("textOut"),
    audioIn: max("audioIn"),
    audioCachedIn: max("audioCachedIn"),
    audioOut: max("audioOut"),
  }
}

export function voiceCostUsd(u: VoiceUsage, realtimeModel: string, sttModel: string): number {
  const r = realtimeRate(realtimeModel)
  const textIn = Math.max(0, u.textInTokens - u.textCachedInTokens)
  const audioIn = Math.max(0, u.audioInTokens - u.audioCachedInTokens)
  const tokens =
    textIn * r.textIn +
    u.textCachedInTokens * r.textCachedIn +
    audioIn * r.audioIn +
    u.audioCachedInTokens * r.audioCachedIn +
    u.textOutTokens * r.textOut +
    u.audioOutTokens * r.audioOut
  const perMinute =
    TRANSCRIBE_PRICING_PER_MINUTE[sttModel] ??
    Math.max(...Object.values(TRANSCRIBE_PRICING_PER_MINUTE))
  // Token-reported transcription is booked at the realtime audio-input rate: a
  // ceiling, so it is counted by the spend cap rather than ignored.
  const transcribeTokens = u.transcribeTokens * r.audioIn
  return tokens / 1_000_000 + (u.transcribeSeconds / 60) * perMinute + transcribeTokens / 1_000_000
}

/** Fold a Realtime `response.done` usage block into a running total. */
export function addResponseUsage(total: VoiceUsage, usage: unknown): void {
  if (!usage || typeof usage !== "object") return
  const u = usage as {
    input_token_details?: {
      text_tokens?: number
      audio_tokens?: number
      cached_tokens_details?: { text_tokens?: number; audio_tokens?: number }
    }
    output_token_details?: { text_tokens?: number; audio_tokens?: number }
  }
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0)
  total.textInTokens += n(u.input_token_details?.text_tokens)
  total.audioInTokens += n(u.input_token_details?.audio_tokens)
  total.textCachedInTokens += n(u.input_token_details?.cached_tokens_details?.text_tokens)
  total.audioCachedInTokens += n(u.input_token_details?.cached_tokens_details?.audio_tokens)
  total.textOutTokens += n(u.output_token_details?.text_tokens)
  total.audioOutTokens += n(u.output_token_details?.audio_tokens)
}

/** Fold an input-transcription `usage` block (duration or tokens) into a total. */
export function addTranscriptionUsage(total: VoiceUsage, usage: unknown): void {
  if (!usage || typeof usage !== "object") return
  const u = usage as { type?: string; seconds?: number; input_tokens?: number; total_tokens?: number }
  if (u.type === "duration" && typeof u.seconds === "number" && u.seconds > 0) {
    total.transcribeSeconds += u.seconds
  } else if (u.type === "tokens") {
    const t = u.input_tokens ?? u.total_tokens ?? 0
    if (typeof t === "number" && t > 0) total.transcribeTokens += t
  }
}

export function isEmptyUsage(u: VoiceUsage): boolean {
  return Object.values(u).every((v) => v === 0)
}

/**
 * The longest one voice session may run. The browser is told it at mint time
 * (`maxSessionMs`) and ends the call there; OpenAI's client-secret API has no
 * session-length setting (its `expires_after` limits only how long the secret
 * can START a session — "the session itself may continue after that time"),
 * so this is enforced by the client and covered on the server by the reserve.
 */
export const VOICE_MAX_SESSION_MS = 10 * 60_000

/**
 * What the reserve assumes a minute of voice uses — generous on purpose, so a
 * session that never reports its usage is still counted at a ceiling:
 * a full minute of the owner's speech transcribed and heard by the model,
 * a full minute of answers read aloud, and a few thousand tokens of text in.
 * (Realtime audio is about 600 input / 1,200 output tokens a minute.)
 */
const RESERVE_USAGE_PER_MINUTE: VoiceUsage = {
  textInTokens: 4_000,
  textCachedInTokens: 0,
  audioInTokens: 600,
  audioCachedInTokens: 0,
  textOutTokens: 200,
  audioOutTokens: 1_200,
  transcribeSeconds: 60,
  transcribeTokens: 0,
}

/**
 * The spend booked when a session's key is minted, before the browser has
 * reported anything: `RESERVE_USAGE_PER_MINUTE` for the whole of
 * `VOICE_MAX_SESSION_MS`, priced like any usage. About $0.37 on
 * gpt-realtime-2.1-mini with gpt-transcribe. Usage the browser posts later
 * draws this down before anything new is booked, so a session costs
 * max(reserve, reported) — never reserve + reported, and never $0 when the
 * browser posts nothing.
 */
export function voiceSessionReserveUsd(
  realtimeModel: string,
  sttModel: string,
  maxSessionMs: number = VOICE_MAX_SESSION_MS,
): number {
  const minutes = maxSessionMs / 60_000
  const u = emptyVoiceUsage()
  for (const k of Object.keys(u) as (keyof VoiceUsage)[]) u[k] = RESERVE_USAGE_PER_MINUTE[k] * minutes
  return voiceCostUsd(u, realtimeModel, sttModel)
}
