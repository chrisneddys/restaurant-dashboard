"use client"

import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react"
import { browserDeps, VoiceEngine, type VoiceSnapshot } from "./engine"
import { getVoiceLevel, subscribeVoiceLevel } from "./level-store"
import type { VoiceApi } from "./index"

const SERVER_SNAPSHOT: VoiceSnapshot = { supported: false, state: "off", partial: "", error: null, note: null }
const serverSnapshot = () => SERVER_SNAPSHOT

/**
 * Voice for Ask: hear the owner, hand each finished utterance to the chat,
 * and read the chat's streamed answer aloud. No UI.
 *
 * Re-renders only when `state`, `partial` or `error` change. `level` is NOT
 * state: reading `voice.level` during render gives the value at that render
 * and never causes one. A waveform should call `useVoiceLevel()` (re-renders
 * only that component) or `subscribeVoiceLevel(fn)` (no renders at all, for
 * a canvas).
 *
 * `onBargeIn(question)` fires only once the owner's words over an answer
 * turn out to be a real question (noise resumes the reading; "stop" stops
 * it). After it (or `cancelSpeech()`), the rest of the answer that was
 * streaming is not spoken; `speakEnd()` ends that. A UI that aborts an
 * answer's stream should still call `speakEnd()`. Without `onBargeIn` the
 * question goes to `onUtterance`.
 */
export function useVoice(opts: { onUtterance(text: string): void; onBargeIn?(question: string): void; onStop?(): void }): VoiceApi {
  const [engine] = useState(() => new VoiceEngine(browserDeps()))
  const snap = useSyncExternalStore(engine.subscribe, engine.getSnapshot, serverSnapshot)

  const onUtterance = useEffectEvent((text: string) => opts.onUtterance(text))
  const onBargeIn = useEffectEvent((q: string) => (opts.onBargeIn ? opts.onBargeIn(q) : opts.onUtterance(q)))

  const onStop = useEffectEvent(() => opts.onStop?.())

  useEffect(() => {
    engine.setEvents({ utterance: (t) => onUtterance(t), bargeIn: (q) => onBargeIn(q), stop: () => onStop() })
    return () => {
      engine.setEvents(null)
      engine.stop()
    }
  }, [engine])

  return toApi(engine, snap)
}

/** Outside the hook so the getter is not a render-time value the compiler memoises. */
function toApi(engine: VoiceEngine, snap: VoiceSnapshot): VoiceApi {
  return {
    supported: snap.supported,
    state: snap.state,
    partial: snap.partial,
    error: snap.error,
    note: snap.note,
    get level() {
      return getVoiceLevel()
    },
    start: engine.start,
    stop: engine.stop,
    speakDelta: engine.speakDelta,
    speakEnd: engine.speakEnd,
    cancelSpeech: engine.cancelSpeech,
  }
}

/** The mic level (0..1, ~15 updates/s) for the one component that draws it. */
export function useVoiceLevel(): number {
  return useSyncExternalStore(subscribeVoiceLevel, getVoiceLevel, () => 0)
}
