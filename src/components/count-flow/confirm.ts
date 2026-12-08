"use client"

import { useEffect, useRef, useState } from "react"

/**
 * How long a "tap again to confirm" has to be on screen before the
 * confirming tap counts. A double tap is two taps 100 to 300 ms apart; the
 * question it would be answering ("Tap again to send without 28 items") was
 * not on screen long enough to be seen, let alone read. 700 ms is past any
 * double tap and still shorter than reading the line, so someone who does
 * mean it never has to tap a third time.
 */
export const CONFIRM_MS = 700

/** Not asked yet; asked but too fresh to answer; ready for the confirming tap. */
export type ConfirmState = "off" | "wait" | "ready"

/**
 * THE ONE PLACE every two-step confirmation on the inventory screens goes
 * through: sending with items missing, saving zero over a number, saving a
 * very big number, and the "you typed this and didn't save" question. None
 * of them changes the screen, so the guard for taps that follow a screen
 * change (`SETTLE_MS` in `count-flow.tsx`) never saw them, and a fast double
 * tap answered a question nobody had read.
 *
 * `ok()` is the button's tap: the first one asks and answers false, any tap
 * in the next `CONFIRM_MS` is dropped, and a tap after that answers true.
 * `state` is for the button to show which of the three it is in (`armedClass`),
 * so the wait can be seen and the confirming button does not look like the
 * one that was tapped first.
 */
export function useConfirm(): {
  state: ConfirmState
  /** A tap on the button: true only for a confirming tap that came late enough. */
  ok: () => boolean
  /** Asks without a tap of its own: the question is put by another button. */
  ask: () => void
  /** Whether a tap now may answer the question. */
  ready: () => boolean
  /** The question is withdrawn: what it was about changed. */
  off: () => void
} {
  const [state, setState] = useState<ConfirmState>("off")
  // The truth a tap is judged by, readable in the same tick it is set; `state` only draws it.
  const now = useRef<ConfirmState>("off")
  const timer = useRef<number | null>(null)
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
    },
    [],
  )

  const set = (to: ConfirmState) => {
    now.current = to
    setState(to)
  }
  const ask = () => {
    if (now.current !== "off") return
    set("wait")
    clear()
    timer.current = window.setTimeout(() => set("ready"), CONFIRM_MS)
  }
  const off = () => {
    clear()
    if (now.current !== "off") set("off")
  }
  const ready = () => now.current === "ready"
  const ok = () => {
    if (now.current === "off") ask()
    return ready()
  }
  return { state, ok, ask, ready, off }
}

/** The classes a button wears while its confirmation is asked: dimmed while it cannot be answered yet, marked once it can. */
export function armedClass(state: ConfirmState): string {
  return state === "off" ? "" : state === "wait" ? " ckn__armed ckn__wait" : " ckn__armed"
}
