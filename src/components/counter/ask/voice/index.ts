/**
 * Voice for Ask. See `use-voice.ts` for the hook and `engine.ts` for how it
 * works (one OpenAI Realtime WebRTC call: mic in, the answer's voice out).
 */
export type VoiceState = "off" | "connecting" | "listening" | "hearing" | "speaking" | "error"

export interface VoiceApi {
  supported: boolean
  state: VoiceState // listening = mic open, silence; hearing = speech detected
  partial: string // live transcript of the current utterance
  /**
   * 0..1 mic level, ~15 updates a second. Reading it does not re-render: it is
   * the value at the time of reading. Use `useVoiceLevel()` or
   * `subscribeVoiceLevel()` to animate a waveform.
   */
  level: number
  error: string | null // plain-words message for the owner
  note: string | null // a short note for a moment: "Didn't catch that. Still reading.", "Read the numbers on screen"
  start(): Promise<void> // called from a tap
  stop(): void
  speakDelta(text: string): void // streamed answer text, in order
  speakEnd(): void // the answer finished streaming
  cancelSpeech(): void
}

export { useVoice, useVoiceLevel } from "./use-voice"
export { subscribeVoiceLevel, getVoiceLevel } from "./level-store"
