"use client"

import { useEffect, useEffectEvent, type ReactNode } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"

/**
 * One check, full screen on a phone, with Back at the top. The page under it
 * stops scrolling while it is open, and the phone's back gesture closes it
 * instead of leaving the page.
 */
export function PhoneView({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  // onBack changes identity on every render; an effect event reads the latest
  // one without reopening the view.
  const back = useEffectEvent(onBack)
  // A native modal <dialog> (ModalDialog) keeps the page behind inert and
  // still, so <body> is no longer locked. Escape asks it to close, which goes
  // through history like the Back button does.
  useEffect(() => {
    // A history entry of its own, so the system back closes the view.
    window.history.pushState({ ckView: true }, "")
    const onPop = () => back()
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
    // Opened once per view.
  }, [])
  return (
    <ModalDialog className="ckp-view" aria-label={title} onClose={() => window.history.back()}>
      <div className="ckp-view__bar">
        <button type="button" className="ckp-back" onClick={() => window.history.back()}>
          ‹ Back
        </button>
        <span className="ck-mono">{title}</span>
      </div>
      <div className="ckp-view__body">{children}</div>
    </ModalDialog>
  )
}
