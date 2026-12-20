"use client"

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { useDraft } from "@/components/counter/keep/use-draft"

/**
 * The phone's question box, living INSIDE the bottom bar (mock-ups C4A1–A5).
 *
 * On the Ask page the bottom bar's pill turns into "ask mode" and renders an
 * empty `<div id="m-ask-slot">` (`shell/m-tabs.tsx`). This component portals
 * its input, mic and send button into that slot once it exists. Where there
 * is no slot — a test, or a shell that has not been rebuilt — it draws the
 * same composer in place instead, so the page always has a way to ask.
 *
 * The draft text is held HERE, above the portal, so the composer moving
 * between the fallback and the slot never loses what was typed.
 *
 * 44px targets and a 16px input, so iOS Safari does not zoom on focus. The
 * input never blocks while an answer streams: a question sent mid-answer is
 * queued by the page and answered in order. Send becomes Stop only while the
 * input is empty and an answer is in flight.
 */
export const ASK_SLOT_ID = "m-ask-slot"

export function PhoneComposer({
  placeholder,
  onSubmit,
  busy,
  onStop,
  voice,
}: {
  placeholder: string
  onSubmit: (question: string) => void
  busy: boolean
  onStop: () => void
  /** The mic (`AskVoice`), or nothing. */
  voice?: ReactNode
}) {
  const [value, setValue, clearDraft] = useDraft("ask-question", "", { isEmpty: (v) => v.trim() === "" })
  const host = useSlot(ASK_SLOT_ID)
  const [focused, setFocused] = useState(false)
  useKeyboardLift(focused)

  const send = () => {
    const q = value.trim()
    if (!q) return
    setValue("")
    clearDraft()
    onSubmit(q)
  }
  const stopping = busy && value.trim() === ""

  const form = (
    <form
      className="ath-pcomp"
      onFocus={() => setFocused(true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false)
      }}
      onSubmit={(e) => {
        e.preventDefault()
        send()
      }}
    >
      <input
        type="text"
        enterKeyHint="send"
        autoComplete="off"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
      />
      {voice}
      <button
        type={stopping ? "button" : "submit"}
        className={`ath-send${stopping ? " is-stop" : ""}`}
        aria-label={stopping ? "Stop the answer" : "Send"}
        onClick={stopping ? onStop : undefined}
        hidden={!stopping && value.trim() === ""}
      >
        {stopping ? (
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 19V5M6 11l6-6 6 6" />
          </svg>
        )}
      </button>
    </form>
  )

  if (host === undefined) return null
  if (host) return createPortal(form, host)
  return <div className="ath-pcomp-fallback">{form}</div>
}

/**
 * The slot element, once it is in the document — `undefined` on the server and
 * through hydration (nothing is drawn, so nothing jumps), `null` when there is
 * none. Re-read whenever the document changes, so the slot arriving after
 * this page (or being replaced as the bar switches modes) is picked up; the
 * read is one `getElementById`.
 */
export function useSlot(id: string): HTMLElement | null | undefined {
  return useSyncExternalStore(
    subscribeDom,
    () => document.getElementById(id),
    () => undefined,
  )
}

function subscribeDom(onChange: () => void): () => void {
  if (typeof MutationObserver === "undefined") return () => {}
  const mo = new MutationObserver(onChange)
  mo.observe(document.body, { childList: true, subtree: true })
  return () => mo.disconnect()
}

/** The CSS variable the bar and the voice stage lift by (counter-components.css). */
export const KEYBOARD_VAR = "--ath-kb"

/**
 * Lifts the fixed bottom bar above the iOS keyboard while the field has focus.
 *
 * iOS Safari does not shrink the layout viewport for the keyboard, so a
 * `position: fixed; bottom` bar stays behind it. `visualViewport` does shrink:
 * the keyboard's height is what the window has below the visual viewport.
 * That number goes into one CSS variable, written at most once a frame, and
 * the bar moves by `translate` — nothing is laid out again. Only while the
 * field is focused (a pinch-zoom also moves the visual viewport), removed on
 * blur and on unmount, and a no-op where `visualViewport` is missing.
 */
export function useKeyboardLift(active: boolean): void {
  useEffect(() => {
    if (!active || typeof window === "undefined") return
    const vv = window.visualViewport
    if (!vv) return
    const root = document.documentElement
    let frame = 0
    let last = -1
    const write = () => {
      frame = 0
      const inset = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
      if (inset === last) return
      last = inset
      root.style.setProperty(KEYBOARD_VAR, `${inset}px`)
    }
    const schedule = () => {
      if (frame === 0) frame = requestAnimationFrame(write)
    }
    vv.addEventListener("resize", schedule)
    vv.addEventListener("scroll", schedule)
    schedule()
    return () => {
      vv.removeEventListener("resize", schedule)
      vv.removeEventListener("scroll", schedule)
      if (frame !== 0) cancelAnimationFrame(frame)
      root.style.removeProperty(KEYBOARD_VAR)
    }
  }, [active])
}
