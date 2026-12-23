/**
 * BARGE-IN: WHEN DOES "THE SERVER HEARD SPEECH" MEAN "THE OWNER IS TALKING"?
 *
 * While the answer is playing, the server's VAD is the trigger and the local
 * mic level is the gate. The mic track is echo-cancelled by the browser
 * against the answer's own audio (same peer connection), so the owner's voice
 * arrives loud and the speaker's leftovers arrive quiet. A `speech_started`
 * with no matching local level within a short window is treated as echo or
 * kitchen noise: playback continues. Its transcript is NOT trusted blindly
 * either way — see `classifyUtterance` and `echoOf` below: a suspect
 * transcript that is a real sentence and does not repeat what the speaker
 * was saying is the owner after all (on an iPhone the local level can read
 * low or zero, so the level alone must never decide to drop a question).
 *
 * Pure: the hook feeds it levels and events with timestamps.
 */

/** A local level counts as the owner if it clears both of these. */
export const BARGE_MIN_LEVEL = 0.32
export const BARGE_OVER_FLOOR = 0.14
/** How far back and forward of the server event a loud enough sample may be. */
export const BARGE_LOOKBACK_MS = 450
export const BARGE_CONFIRM_MS = 500

export type BargeVerdict = "barge" | "wait" | "echo"

export class BargeInGate {
  private samples: { t: number; level: number }[] = []
  private floor = 0.05
  private pending: { itemId: string | null; at: number } | null = null

  /** Every mic level sample (~15/s). Returns "barge" if a pending event is now confirmed. */
  sample(level: number, t: number, playing: boolean): BargeVerdict | null {
    this.samples.push({ t, level })
    const cutoff = t - BARGE_LOOKBACK_MS - BARGE_CONFIRM_MS
    while (this.samples.length > 0 && this.samples[0].t < cutoff) this.samples.shift()
    // The floor is what "loud" is measured against. It drops quickly when the
    // room goes quiet and rises slowly (~13 s time constant at 15 samples/s),
    // so a sustained hood fan lifts it but a spoken sentence barely moves it.
    // Not updated while the answer plays: residual echo is not the room.
    if (!playing) {
      const k = level < this.floor ? 0.2 : 0.005
      this.floor = this.floor * (1 - k) + level * k
    }
    if (this.pending) {
      if (this.loud(level)) {
        this.pending = null
        return "barge"
      }
      if (t - this.pending.at > BARGE_CONFIRM_MS) {
        this.pending = null
        return "echo"
      }
    }
    return null
  }

  /** The server's VAD fired. `playing` is whether answer audio is audible now. */
  speechStarted(itemId: string | null, t: number, playing: boolean): BargeVerdict {
    if (!playing) return "barge"
    const recent = this.samples.some((s) => s.t >= t - BARGE_LOOKBACK_MS && this.loud(s.level))
    if (recent) return "barge"
    this.pending = { itemId, at: t }
    return "wait"
  }

  /** The item the gate is waiting on, so its transcript can be held back. */
  pendingItem(): string | null {
    return this.pending?.itemId ?? null
  }

  /** The transcript for `itemId` arrived first: stop waiting on it. */
  forget(itemId: string | null): void {
    if (this.pending && this.pending.itemId === itemId) this.pending = null
  }

  get noiseFloor(): number {
    return this.floor
  }

  reset(): void {
    this.samples = []
    this.pending = null
  }

  private loud(level: number): boolean {
    return level >= BARGE_MIN_LEVEL && level >= this.floor + BARGE_OVER_FLOOR
  }
}

/** RMS of a time-domain frame, mapped to a 0..1 level a waveform can draw. */
export function levelFromSamples(frame: Float32Array): number {
  if (frame.length === 0) return 0
  let sum = 0
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
  const rms = Math.sqrt(sum / frame.length)
  // sqrt curve: 0.3 RMS (a close shout) is full scale, 0.075 is half.
  return Math.min(1, Math.sqrt(rms / 0.3))
}

/* ── What a finished transcript was ─────────────────────────────────────
 *
 * In a kitchen the server's VAD fires on clatter, a cough, the hood fan and
 * the phone's own speaker. Pausing the voice on every one is fine (it resumes);
 * stopping the ANSWER is not. So the engine only acts on what the transcript
 * turns out to say:
 *
 *   - "noise": empty, filler ("uh", "um", "hmm"), the phrases speech models
 *     invent for silence ("thank you", "thanks for watching"), or shorter than
 *     the minimum while an answer is being read;
 *   - "stop": a short command to stop reading ("stop", "quiet", "stop
 *     talking") — stops the voice, asks nothing;
 *   - "question": anything else.
 */
export type UtteranceKind = "noise" | "stop" | "question"

/** While an answer is being read, a new question must be at least this many words. */
export const MIN_BARGE_WORDS = 2
/** A transcript the gate suspected of being echo needs this many words to count as the owner. */
export const MIN_SUSPECT_WORDS = 3
/** Share of a suspect transcript's words that, found in what was just read aloud, make it echo. */
export const ECHO_OVERLAP = 0.6

const FILLERS = new Set(["uh", "um", "uhm", "umm", "erm", "er", "ah", "oh", "hmm", "hm", "mm", "mhm", "huh", "eh"])

/** Transcripts of nothing: what speech models emit for a clatter or a cough. */
const NOISE_PHRASES = new Set(["you", "thank you", "thanks for watching", "bye", "okay", "ok", "yeah", "so"])

const STOP_COMMANDS = new Set([
  "stop",
  "stop it",
  "stop talking",
  "stop reading",
  "stop please",
  "please stop",
  "ok stop",
  "okay stop",
  "quiet",
  "be quiet",
  "quiet please",
  "shh",
  "shush",
  "hush",
  "enough",
  "thats enough",
  "hold on",
  "cancel",
  "cancel that",
  "never mind",
  "nevermind",
  "forget it",
])

/** Lower-case words without punctuation; "$4,210" stays one token ("4210"). */
export function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/(\d),(?=\d{3})/g, "$1")
    .replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}.\s]/gu, " ")
    .replace(/\.(?!\d)/g, " ")
    .split(/\s+/)
    .filter(Boolean)
}

export function classifyUtterance(text: string, minWords = 1): UtteranceKind {
  const words = normalizeWords(text)
  if (words.length === 0) return "noise"
  const joined = words.join(" ")
  if (STOP_COMMANDS.has(joined)) return "stop"
  if (NOISE_PHRASES.has(joined)) return "noise"
  const real = words.filter((w) => !FILLERS.has(w))
  if (real.length === 0) return "noise"
  if (real.length < minWords) return "noise"
  return "question"
}

/** How many real words a transcript has (fillers not counted). */
export function wordCount(text: string): number {
  return normalizeWords(text).filter((w) => !FILLERS.has(w)).length
}

const NUMBER_TOKEN = /^\d/
const NUMBER_WORDS = new Set(
  (
    "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen " +
    "seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand " +
    "million billion point percent dollar dollars cent cents and a"
  ).split(" "),
)

/**
 * Is this transcript the phone's own speaker? True when most of its words
 * (numbers aside — the voice says "four thousand" where the text says
 * "4,000") appear in what was recently sent to be read aloud.
 */
export function echoOf(text: string, recentlyRead: readonly string[]): boolean {
  const words = normalizeWords(text).filter((w) => !FILLERS.has(w) && !NUMBER_TOKEN.test(w) && !NUMBER_WORDS.has(w))
  if (words.length === 0) return false
  const said = new Set<string>()
  for (const r of recentlyRead) for (const w of normalizeWords(r)) said.add(w)
  let hits = 0
  for (const w of words) if (said.has(w)) hits++
  return hits / words.length >= ECHO_OVERLAP
}
