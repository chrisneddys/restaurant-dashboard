"use client"

import dynamic from "next/dynamic"
import type { VoiceState } from "@/components/counter/ask/voice"

/**
 * Voice for Ask, behind `next/dynamic`.
 *
 * The voice engine (`./voice`) is only worth its bytes once someone taps the
 * mic, so it rides in its own chunk that starts loading after hydration. Until
 * it lands a 44px placeholder holds the mic's place, so the composer does not
 * shift when it arrives; a browser without voice support then drops the
 * button altogether (`supported` false).
 */
export interface AskSpeech {
  /** Unique per question sent — a new id cancels speech still playing. */
  id: string
  /** The filed verdict, once known. Spoken first if it beats the paragraph. */
  verdict: string
  /** The model's paragraph so far. */
  prose: string
  /** The answer has settled; say the rest and finish. */
  done: boolean
}

export interface AskVoiceProps {
  /** A finished utterance — sent exactly as if it had been typed. */
  onUtterance: (text: string) => void
  /**
   * The owner asked a new question over the answer being read (noise and
   * "stop" never get here): stop the answer and ask this first. Without it
   * the question goes to `onUtterance`.
   */
  onBargeIn?: (question: string) => void
  /** "Stop" or "cancel" said while an answer is being worked out. */
  onStop?: () => void
  /** Coarse state for the page (the mark talks while `speaking`). */
  onState?: (state: VoiceState) => void
  /** The newest answer, as it streams. */
  speech?: AskSpeech | null
  /** Phone: the transcript floats above the bottom bar. Desk: above the dock. */
  stage: "phone" | "desk"
  disabled?: boolean
  /** Changes to this start listening, for a mic button that lives elsewhere. 0 does nothing. */
  startKey?: number
}

const Body = dynamic(() => import("./ask-voice-body").then((m) => m.AskVoiceBody), {
  ssr: false,
  loading: () => <span className="ath-mic is-ph" aria-hidden="true" />,
})

export function AskVoice(props: AskVoiceProps) {
  return <Body {...props} />
}
