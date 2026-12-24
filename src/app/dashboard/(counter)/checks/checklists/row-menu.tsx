"use client"

import type { KeyboardEvent, ReactNode } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { Glyph, type GlyphName } from "./task-ui"
import { Icon } from "../kit"

export type MenuItem = { key: string; icon: GlyphName | "right"; text: string; hint?: string; bad?: boolean; onPick: () => void }
/** Where the ⋯ that opened it sits, so the desk's menu can hang from it. */
export type MenuAt = { top: number; bottom: number; right: number }

export const menuAt = (el: Element): MenuAt => {
  const r = el.getBoundingClientRect()
  return { top: r.top, bottom: r.bottom, right: window.innerWidth - r.right }
}

/**
 * The menu behind a ⋯ button: hung from it on the desk (above it when there is
 * no room below), a sheet at the foot of a phone. A native modal dialog, so
 * Escape and a tap anywhere else close it and the focus goes back to the ⋯.
 */
export function RowMenu({ label, at, phone, items, onClose }: { label: string; at: MenuAt; phone: boolean; items: MenuItem[]; onClose: () => void }) {
  // Rows are 48px, 60 with a hint, inside 6px of padding.
  const tall = items.reduce((n, i) => n + (i.hint ? 60 : 48), 14)
  const below = at.bottom + 4 + tall <= window.innerHeight - 8
  const place = phone ? undefined : below ? { top: at.bottom + 4, right: at.right } : { top: Math.max(8, at.top - 4 - tall), right: at.right }
  const step = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
    e.preventDefault()
    const all = [...e.currentTarget.querySelectorAll("button")]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus()
  }
  return (
    <ModalDialog className={`cle-over${phone ? " cle-over--foot" : ""}`} aria-label={label} onClose={onClose} onClick={onClose}>
      <div className="cle-menu" style={place} onKeyDown={step} onClick={(e) => e.stopPropagation()}>
        {items.map((i) => (
          <button
            key={i.key}
            type="button"
            className={i.bad ? "is-bad" : undefined}
            onClick={() => {
              onClose()
              i.onPick()
            }}
          >
            {i.icon === "right" ? <Icon name="right" /> : <Glyph name={i.icon} />}
            <span>
              {i.text}
              {i.hint && <small>{i.hint}</small>}
            </span>
          </button>
        ))}
      </div>
    </ModalDialog>
  )
}

/** A question or a short form over the page: centred on the desk, a sheet at the foot of a phone. */
export function Sheet({ label, phone, onClose, children }: { label: string; phone: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <ModalDialog className={`cle-over cle-over--dim${phone ? " cle-over--foot" : ""}`} aria-label={label} onClose={onClose} onClick={onClose}>
      <div className="cle-sheet" onClick={(e) => e.stopPropagation()}>
        <h2>{label}</h2>
        {children}
      </div>
    </ModalDialog>
  )
}
