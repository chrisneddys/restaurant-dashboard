/**
 * The one VoiceState the UI draws, from the facts the hook tracks.
 * Pure so the precedence is tested rather than re-derived in components.
 */
export type VoicePhase = "off" | "connecting" | "ready" | "error"

export interface VoiceFacts {
  phase: VoicePhase
  /** Server VAD says someone is talking and the gate did not call it echo. */
  hearing: boolean
  /** Answer audio is queued, being generated, or audible. */
  speaking: boolean
}

export type VoiceStateName = "off" | "connecting" | "listening" | "hearing" | "speaking" | "error"

export function deriveVoiceState(f: VoiceFacts): VoiceStateName {
  if (f.phase === "error") return "error"
  if (f.phase === "off") return "off"
  if (f.phase === "connecting") return "connecting"
  // A barge-in cancels speech before `hearing` is set, so both true means the
  // gate is still deciding whether it is echo: keep showing the answer.
  if (f.speaking) return "speaking"
  if (f.hearing) return "hearing"
  return "listening"
}

/** Plain-words messages for the owner. */
export const VOICE_ERRORS = {
  unsupported: "Voice isn't available in this browser. You can still type.",
  micDenied:
    "The microphone is blocked. Allow it for this site in Settings, then tap the mic again.",
  noMic: "No microphone was found on this device.",
  micBusy: "The microphone is being used by another app. Close it and try again.",
  offline: "No internet connection. Voice will work again once you're back online.",
  budget: "Today's AI limit is reached. Voice works again after midnight; you can still type.",
  signedOut: "You've been signed out. Sign in again to use voice.",
  tooMany: "Too many voice starts in a minute. Wait a moment and tap the mic again.",
  failed: "Voice couldn't connect. Tap the mic to try again.",
  slow: "Voice took too long to connect. Tap the mic to try again.",
  dropped: "Voice lost its connection. Tap the mic to try again.",
} as const

/** Map a getUserMedia failure to a message. */
export function micErrorMessage(err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? ""
  if (name === "NotAllowedError" || name === "SecurityError") return VOICE_ERRORS.micDenied
  if (name === "NotFoundError" || name === "OverconstrainedError") return VOICE_ERRORS.noMic
  if (name === "NotReadableError" || name === "AbortError") return VOICE_ERRORS.micBusy
  return VOICE_ERRORS.failed
}

/** Map the session route's status to a message. */
export function sessionErrorMessage(status: number, body?: { error?: string } | null): string {
  if (status === 401) return VOICE_ERRORS.signedOut
  if (status === 429 && body?.error === "daily_budget_reached") return VOICE_ERRORS.budget
  if (status === 429) return VOICE_ERRORS.tooMany
  return VOICE_ERRORS.failed
}

/**
 * Short notes the voice shows for a moment beside the answer. A transcript is
 * never dropped without one of these, so the owner knows they were heard.
 */
export const VOICE_NOTES = {
  noise: "Didn't catch that. Still reading.",
  missed: "Didn't catch that.",
  echo: "That sounded like the speaker. Still reading.",
  stopped: "Stopped reading.",
  numbers: "Read the numbers on screen",
  timedOut: "Voice turned off after a long session. Tap the mic to keep talking.",
} as const
