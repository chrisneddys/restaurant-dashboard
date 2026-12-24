"use client"

import type { CSSProperties } from "react"
import type { ActionResult } from "@/lib/counter/actions/checks"
import type { CrewPatch } from "@/lib/checks/crew-people"

/** Runs one save: shows the change at once, says what happened, and puts it back if it did not save. */
export type Save = (
  key: string,
  work: () => Promise<ActionResult>,
  opts?: {
    patch?: CrewPatch
    /** The words in the bar once it is saved; the save's own message wins when `ownWords` is set. */
    said?: string
    ownWords?: boolean
    undo?: () => void
    onDone?: () => void
    onFailed?: () => void
  },
) => void

const PATHS = {
  eye: "M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  dice: "M8 4h8a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4zM9 9h.01M15 15h.01M15 9h.01M9 15h.01",
  sync: "M20 11a8 8 0 0 0-14-4L4 9M4 4v5h5M4 13a8 8 0 0 0 14 4l2-2M20 20v-5h-5",
} as const

export function CrewIcon({ name }: { name: keyof typeof PATHS }) {
  return (
    <svg className="ckk-i" width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  )
}

const REEL = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", ""]

/** The PIN as four cards. They turn over to show it, and a new number rolls into place. */
export function PinCards({ pin, shown, dim, typing }: { pin: string; shown: boolean; dim?: boolean; typing?: boolean }) {
  return (
    <div
      className={`cwc-pin${shown ? " is-on" : ""}${dim ? " is-dim" : ""}${typing ? " is-typing" : ""}`}
      role="img"
      aria-label={shown ? `PIN ${pin.split("").join(" ")}` : "PIN hidden"}
    >
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className="cwc-card" style={{ "--i": i, "--n": pin[i] ? Number(pin[i]) : 10 } as CSSProperties}>
          <i className="cwc-card__dot" />
          <i className="cwc-card__no">
            <span>
              {REEL.map((n) => (
                <em key={n || "none"}>{shown ? n : ""}</em>
              ))}
            </span>
          </i>
        </span>
      ))}
    </div>
  )
}

/** The same four cards, typed into. */
export function PinInput({ value, onChange, autoFocus }: { value: string; onChange: (pin: string) => void; autoFocus?: boolean }) {
  return (
    <label className="cwc-type">
      <PinCards pin={value} shown typing />
      <input
        inputMode="numeric"
        maxLength={4}
        autoComplete="off"
        aria-label="Four digit PIN"
        autoFocus={autoFocus}
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 4))}
      />
    </label>
  )
}
