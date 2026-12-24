"use client"

import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react"
import { createPortal } from "react-dom"
import { useVoice, useVoiceLevel, type VoiceState } from "@/components/counter/ask/voice"
import type { AskVoiceProps, AskSpeech } from "./ask-voice"

/**
 * The mic, the live transcript and the answer read aloud. Loaded on demand by
 * `ask-voice.tsx`, so the voice engine is never in the Ask route's first load.
 *
 * ## Why the waveform lives here and nowhere else
 *
 * The mic level changes about fifteen times a second. Only `Wave` subscribes
 * to it (`useVoiceLevel`), so those renders stop at five `<i>`s: the thread,
 * the composer's input and the page above never see them. The page learns
 * only the coarse `state` (off → listening → speaking …), which changes a few
 * times per question.
 *
 * ## What is spoken
 *
 * Only a turn that STARTED while voice was on — a typed question in a quiet
 * moment is not read out. Its verdict first when it is known before any of
 * the paragraph has been spoken, then the paragraph as it streams, released a
 * sentence at a time so a half-written "From getDailySales…" provenance line
 * is never read before the answer settles and splits it off. `speakEnd` when
 * the turn completes.
 */
export function AskVoiceBody({ onUtterance, onBargeIn, onStop, onState, speech, stage, disabled, startKey = 0 }: AskVoiceProps) {
  const utter = useRef(onUtterance)
  const barge = useRef(onBargeIn)
  useLayoutEffect(() => {
    utter.current = onUtterance
    barge.current = onBargeIn
  })

  const voice = useVoice({
    onUtterance: (text) => utter.current(text),
    onBargeIn: (q) => (barge.current ? barge.current(q) : utter.current(q)),
    onStop,
  })
  const { state, supported } = voice

  useEffect(() => {
    onState?.(state)
  }, [state, onState])

  useSpeakAnswer(voice, speech)

  const begin = useEffectEvent(() => {
    if (supported && (state === "off" || state === "error")) void voice.start()
  })
  useEffect(() => {
    if (startKey > 0) begin()
  }, [startKey])

  if (!supported) return null
  const on = state !== "off" && state !== "error"
  const hearing = state === "listening" || state === "hearing" || state === "connecting"

  const label =
    state === "off" || state === "error"
      ? "Talk"
      : state === "speaking"
        ? "Stop talking"
        : "Stop listening"

  // A note ("Didn't catch that. Still reading.", "Read the numbers on screen")
  // shows even while the answer is being read: nothing the owner said is
  // dropped without one.
  const note = voice.note
  const stageNode =
    hearing || state === "error" || note ? (
      <div className={`ath-vstage${stage === "phone" ? " is-phone" : ""}`} role="status" aria-live="polite">
        {state === "error" ? (
          <p className="ath-vstage__err">{plainError(voice.error)}</p>
        ) : hearing ? (
          <>
            <p className={`ath-vstage__said${voice.partial ? "" : " is-idle"}`}>
              {voice.partial || (state === "connecting" ? "Starting the mic…" : "Listening…")}
            </p>
            <Wave />
          </>
        ) : null}
        {note && state !== "error" ? <p className="ath-vstage__note">{note}</p> : null}
      </div>
    ) : null

  return (
    <>
      <button
        type="button"
        className={`ath-mic${on ? " is-on" : ""}${state === "speaking" ? " is-speaking" : ""}`}
        aria-label={label}
        aria-pressed={on}
        disabled={disabled && !on}
        onClick={() => {
          if (state === "speaking") voice.cancelSpeech()
          else if (on) voice.stop()
          else void voice.start()
        }}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
        </svg>
      </button>
      {stageNode && stage === "phone" && typeof document !== "undefined"
        ? createPortal(<div className="ct-root ct-phone ath-vhost">{stageNode}</div>, document.body)
        : stageNode}
    </>
  )
}

/**
 * Five bars scaled by the mic level — transform only, no layout. The level
 * store re-renders THIS component alone (~15 times a second).
 */
function Wave() {
  const level = useVoiceLevel()
  const l = Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0))
  return (
    <span className="ath-wave" aria-hidden="true">
      {[0.55, 0.85, 1, 0.85, 0.55].map((k, i) => (
        <i key={i} style={{ transform: `scaleY(${(0.18 + 0.82 * l * k).toFixed(3)})` }} />
      ))}
    </span>
  )
}

function plainError(error: string | null): string {
  const e = (error ?? "").trim()
  if (!e) return "The mic stopped. Tap it to try again."
  if (/denied|not ?allowed|permission/i.test(e)) return "The mic is blocked. Allow it in your browser settings, then tap it again."
  if (/network|offline|socket|connect/i.test(e)) return "Lost the connection. Tap the mic to try again."
  return e
}

const LIVE: ReadonlySet<VoiceState> = new Set(["connecting", "listening", "hearing", "speaking"])

/**
 * Feeds the newest answer to the voice as it streams. Tracks, per turn, how
 * much has been spoken so a re-render never repeats a word.
 */
function useSpeakAnswer(
  voice: { state: VoiceState; speakDelta(t: string): void; speakEnd(): void; cancelSpeech(): void },
  speech: AskSpeech | null | undefined,
) {
  const fed = useRef<{ id: string | null; active: boolean; verdict: boolean; said: number; ended: boolean }>({
    id: null,
    active: false,
    verdict: false,
    said: 0,
    ended: true,
  })
  const { state, speakDelta, speakEnd, cancelSpeech } = voice

  useEffect(() => {
    if (!speech) return
    let f = fed.current
    if (f.id !== speech.id) {
      // The turn being read was replaced before it finished: silence it, then
      // end it, so the engine stops dropping text and the new turn is heard
      // (`cancelSpeech` drops everything until the next `speakEnd`).
      if (f.active && !f.ended) {
        cancelSpeech()
        speakEnd()
      }
      f = { id: speech.id, active: LIVE.has(state), verdict: false, said: 0, ended: false }
      fed.current = f
    }
    if (!f.active || f.ended) return

    if (!f.verdict && f.said === 0 && speech.verdict) {
      f.verdict = true
      speakDelta(endSentence(speech.verdict))
    }
    // Release whole sentences while streaming; everything once it is done.
    const upto = speech.done ? speech.prose.length : lastBreak(speech.prose)
    if (upto > f.said) {
      const chunk = speech.prose.slice(f.said, upto)
      f.said = upto
      if (chunk.trim()) speakDelta(chunk)
    }
    if (speech.done) {
      if (!f.verdict && f.said === 0 && speech.verdict) speakDelta(endSentence(speech.verdict))
      f.ended = true
      speakEnd()
    }
  }, [speech, state, speakDelta, speakEnd, cancelSpeech])
}

function endSentence(s: string): string {
  const t = s.trim()
  return /[.!?]$/.test(t) ? `${t} ` : `${t}. `
}

/** Index just past the last sentence end or line break, or 0. */
function lastBreak(s: string): number {
  let at = 0
  const re = /[.!?](?=\s)|\n/g
  for (let m = re.exec(s); m; m = re.exec(s)) at = m.index + 1
  return at
}
