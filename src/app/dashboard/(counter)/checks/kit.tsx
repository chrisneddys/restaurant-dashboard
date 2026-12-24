"use client"

import "@/styles/counter-checks-kit.css"

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { useOnPhone } from "@/components/counter/shell/use-surface"
import { PhoneView } from "./checks-plain-ui"

/**
 * The pieces every rebuilt Store checks page shares (History, Checks report,
 * Checklists, Crew & PINs, Links & email; owner-approved wireframes
 * 2026-12-24): a list with the picked thing open beside it, its rows, the
 * switch, the search box, the progress ring and the "Saved · Undo" bar. Tab
 * bars are the shared `Tabs`; buttons are the shared `Button`.
 */

/**
 * A list with the picked thing beside it. On the desk both show at once and
 * each scrolls on its own, so opening something never moves the page. On a
 * phone the list is the page and the picked thing opens over it full screen,
 * with Back (and the phone's own back gesture).
 */
export function Split({
  list,
  children,
  open,
  title,
  onClose,
  narrow,
}: {
  list: ReactNode
  /** The picked thing. */
  children: ReactNode
  /** Phone only: the picked thing is open. The desk always shows it. */
  open: boolean
  /** Phone only: named in the bar beside Back. */
  title: string
  onClose: () => void
  /** Desk only: a slim list (330px) for names; otherwise the two share the width. */
  narrow?: boolean
}) {
  const phone = useOnPhone()
  if (phone) {
    return (
      <>
        {list}
        {open && (
          <PhoneView title={title} onBack={onClose}>
            <div className="cks-over">{children}</div>
          </PhoneView>
        )}
      </>
    )
  }
  return (
    <div className={`cks-split${narrow ? " cks-split--narrow" : ""}`}>
      <div className="cks-split__list">{list}</div>
      <section className="cks-split__pane" aria-label={title}>
        {children}
      </section>
    </div>
  )
}

/** One row of a list: what it is, a line under it, and how it stands at the right. */
export function PickRow({
  lead,
  title,
  sub,
  end,
  current,
  index = 0,
  onClick,
}: {
  lead?: ReactNode
  title: ReactNode
  sub?: ReactNode
  end?: ReactNode
  current?: boolean
  /** Its place in the list, for the rise on first paint. */
  index?: number
  onClick: () => void
}) {
  return (
    <button type="button" className="cks-row" aria-current={current || undefined} style={{ "--i": Math.min(index, 8) } as CSSProperties} onClick={onClick}>
      {lead}
      <span className="cks-row__x">
        <b>{title}</b>
        {sub ? <small>{sub}</small> : null}
      </span>
      {end ? <span className="cks-row__e">{end}</span> : null}
    </button>
  )
}

/** A setting that is on or off, the whole line is the target. */
export function SwitchRow({ on, title, hint, disabled, onToggle }: { on: boolean; title: string; hint?: string; disabled?: boolean; onToggle: () => void }) {
  return (
    <button type="button" role="switch" className="cks-sw" aria-checked={on} disabled={disabled} onClick={onToggle}>
      <span>
        <b>{title}</b>
        {hint ? <small>{hint}</small> : null}
      </span>
      <i aria-hidden />
    </button>
  )
}

export function SearchBox({ value, onChange, placeholder, autoFocus }: { value: string; onChange: (v: string) => void; placeholder: string; autoFocus?: boolean }) {
  return (
    <label className="cks-find">
      <Icon name="find" />
      <input type="search" autoComplete="off" value={value} placeholder={placeholder} aria-label={placeholder} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} />
      {value !== "" && (
        <button type="button" aria-label="Clear search" onClick={() => onChange("")}>
          <Icon name="x" />
        </button>
      )}
    </label>
  )
}

const R = 19
const ROUND = 2 * Math.PI * R

/** How much of a list is done, drawn: it fills to its new value. All done shows a tick. */
export function Ring({ done, total, tone, size = 38 }: { done: number; total: number; tone?: "bad" | "warn"; size?: number }) {
  const full = total > 0 && done >= total
  return (
    <span className={`cks-ring${tone ? ` is-${tone}` : full ? " is-good" : ""}`} style={{ width: size, height: size }} role="img" aria-label={`${done} of ${total} done`}>
      <svg viewBox="0 0 44 44" aria-hidden>
        <circle cx="22" cy="22" r={R} />
        {done > 0 && <circle className="v" cx="22" cy="22" r={R} strokeDasharray={ROUND} strokeDashoffset={ROUND * (1 - Math.min(1, done / Math.max(1, total)))} />}
      </svg>
      <b aria-hidden>{full && !tone ? <Icon name="ok" /> : done}</b>
    </span>
  )
}

/** A person's initials on a steady colour of their own. */
export function Face({ name, size = 36 }: { name: string; size?: number }) {
  const letters = name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join("").toUpperCase()
  let h = 0
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) % 997
  return (
    <span className={`cks-face cks-face--${(h % 4) + 1}`} style={{ width: size, height: size }} aria-hidden>
      {letters}
    </span>
  )
}

type Said = { id: number; text: string; bad?: boolean; undo?: () => void }

/**
 * The bar at the bottom that says what just happened, with Undo when it can
 * be taken back. `say(text, undo?)` shows it; render `bar` once on the page.
 */
export function useSay(): { say: (text: string, undo?: () => void) => void; fail: (text: string) => void; bar: ReactNode } {
  const [said, setSaid] = useState<Said | null>(null)
  const n = useRef(0)
  useEffect(() => {
    if (!said) return
    const t = setTimeout(() => setSaid(null), said.undo || said.bad ? 6000 : 3200)
    return () => clearTimeout(t)
  }, [said])
  const put = (s: Omit<Said, "id">) => setSaid({ ...s, id: ++n.current })
  return {
    say: (text, undo) => put({ text, undo }),
    fail: (text) => put({ text, bad: true }),
    bar: said ? (
      <div key={said.id} className={`cks-say${said.bad ? " is-bad" : ""}`} role={said.bad ? "alert" : "status"}>
        {!said.bad && <Icon name="ok" />}
        <span>{said.text}</span>
        {said.undo && (
          <button
            type="button"
            onClick={() => {
              said.undo?.()
              setSaid(null)
            }}
          >
            Undo
          </button>
        )}
      </div>
    ) : null,
  }
}

const PATHS = {
  ok: "M5 12.5l4.5 4.5L19 7.5",
  x: "M6 6l12 12M18 6L6 18",
  find: "M11 17.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM16 16l4.5 4.5",
  left: "M15 5l-7 7 7 7",
  right: "M9 5l7 7-7 7",
  plus: "M12 5v14M5 12h14",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  play: "M8 5l11 7-11 7z",
  pause: "M8 5v14M16 5v14",
  cam: "M3 8h4l2-3h6l2 3h4v11H3zM12 16.6a3.6 3.6 0 1 0 0-7.2 3.6 3.6 0 0 0 0 7.2z",
  msg: "M12 4c5 0 9 3.2 9 7.3s-4 7.3-9 7.3c-1 0-2-.1-2.9-.4L4.5 20l1-3.6C4 15 3 13.3 3 11.3 3 7.2 7 4 12 4z",
  mail: "M3 6h18v12H3zM3 7l9 7 9-7",
  phone: "M9 3h6a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zM11 18h2",
} as const

export type IconName = keyof typeof PATHS

export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return (
    <svg className="cks-i" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={name === "ok" || name === "more" || name === "pause" ? 3.2 : 2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={PATHS[name]} />
    </svg>
  )
}
