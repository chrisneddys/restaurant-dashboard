"use client"

import type { CSSProperties, ReactNode } from "react"
import { STATUS_WORDS, num, type PlainFigures, type PlainStatus } from "@/lib/counter/inventory-plain"

/**
 * The pieces Inventory made plain draws on the home cards, a store's screen
 * and an item opened in place (owner-picked layout C, 2026-12-17): the status
 * pill, the three-part bar and the little "Had · Sold · Left · Missing" line.
 * Colours are Counter tokens in `counter-inventory-plain.css`; a status is
 * always its words too, never colour alone.
 */

const MARK: Record<PlainStatus, ReactNode> = {
  missing: <><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17v.5" /></>,
  over: <><path d="M4 15h16M4 10h16M4 5h16" /></>,
  ok: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  cant: <><circle cx="12" cy="12" r="8.5" /><path d="M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.7.3-1 .8-1 1.5M12 16.5v.5" /></>,
}

/** Missing a lot, Over-ordered, Adds up or Can't tell yet: words, a mark and a tone. */
export function PlainPill({ status }: { status: PlainStatus }) {
  return (
    <span className="ip-pill" data-status={status}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{MARK[status]}</svg>
      {STATUS_WORDS[status]}
    </span>
  )
}

type Shares = { sold: number; logged: number; moved: number; left: number; missing: number }

/**
 * One bar split in the order of the sum (DESIGN.md "Pictures and motion that
 * explain" 2): sold, then anything moved to another store, then left on the shelf, then missing. The parts grow in
 * one after another the first time a screen's figures arrive.
 */
export function StackBar({ shares, figs, unit, small = false }: { shares: Shares | null; figs: PlainFigures; unit: string; small?: boolean }) {
  if (!shares) return <span className={small ? "ip-bar ip-bar--sm ip-bar--none" : "ip-bar ip-bar--none"} aria-hidden="true" />
  const moved = figs.movedOut ? `, moved to another store ${num(figs.movedOut)}` : ""
  const said = `Sold ${num(figs.sold ?? 0)}${moved}, left ${num(figs.left ?? 0)}, missing ${num(figs.missing ?? 0)} ${unit}`
  const part = (k: keyof Shares, i: number) =>
    shares[k] > 0 ? <i key={k} data-part={k} style={{ width: `${(shares[k] * 100).toFixed(2)}%`, "--i": i } as CSSProperties} /> : null
  return (
    <span className={small ? "ip-bar ip-bar--sm" : "ip-bar"} role="img" aria-label={said}>
      {part("sold", 0)}
      {part("logged", 1)}
      {part("moved", 2)}
      {part("left", 3)}
      {part("missing", 4)}
    </span>
  )
}

/** The bar's key, once above a list. */
export function BarKey({ children }: { children?: ReactNode }) {
  return (
    <p className="ip-key">
      <span><i data-part="sold" />Sold</span>
      <span><i data-part="moved" />Moved to another store</span>
      <span><i data-part="left" />Left on the shelf</span>
      <span><i data-part="missing" />Missing</span>
      {children}
    </p>
  )
}

const show = (n: number | null) => (n === null ? "—" : num(n))

/** "Had 1,800 · Sold 1,500 · Left 25 · Missing 275", and "Moved out 360" when stock went to another store. */
export function Figures({ figs }: { figs: PlainFigures }) {
  return (
    <span className="ip-nums">
      <span>Had <b>{show(figs.had)}</b></span>
      <span>Sold <b>{show(figs.sold)}</b></span>
      <span>Left <b>{show(figs.left)}</b></span>
      <span data-k="missing">Missing <b>{show(figs.missing)}</b></span>
      {figs.movedOut ? <span data-k="move">Moved out <b>{num(figs.movedOut)}</b></span> : null}
      {figs.movedIn ? <span data-k="move">Moved in <b>+{num(figs.movedIn)}</b></span> : null}
    </span>
  )
}
