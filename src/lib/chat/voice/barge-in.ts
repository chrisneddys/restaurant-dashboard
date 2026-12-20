/**
 * BARGE-IN: WHEN DOES "THE SERVER HEARD SPEECH" MEAN "THE OWNER IS TALKING"?
 *
 * While the answer is playing, the server's VAD is the trigger and the local
 * mic level is the gate. The mic track is echo-cancelled by the browser
 * against the answer's own audio (same peer connection), so the owner's voice
 * arrives loud and the speaker's leftovers arrive quiet. A `speech_started`
 * with no matching local level within a short window is treated as echo or
 * kitchen noise: playback continues, and that utterance's transcript is
 * dropped so the assistant never answers itself.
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
