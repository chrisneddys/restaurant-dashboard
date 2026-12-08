"use client"

import type { CrewCountItem } from "@/lib/checks/count-view"
import type { CountText as Tx } from "./text"
import { FRACTIONS, fmt, holdsOf, parseTyped, sayQuarters, splitQuarters, unitOf } from "./numbers"

/** What is in the boxes of an item's screen: the number typed in each, and the quarter picked for each. */
export type Typed = { typed: string[]; frac: number[] }

/**
 * The boxes as they open: empty, or showing saved numbers. A part-full box
 * shows its whole number in the box and its quarter on the chips.
 */
export function startOf(item: CrewCountItem, values: number[] | null): Typed {
  const split = item.boxes.map((b, i) => {
    const v = values?.[i] ?? 0
    const q = splitQuarters(v)
    return { v, q, quarters: b.quarters && Math.abs(q.whole + q.frac - v) < 0.001 }
  })
  return {
    typed: split.map(({ v, q, quarters }) => (!v ? "" : quarters ? (q.whole ? fmt(q.whole) : "") : fmt(v))),
    frac: split.map(({ q, quarters }) => (quarters ? q.frac : 0)),
  }
}

/** The boxes as numbers, each empty or unreadable box as 0: for saying what is typed, not for saving it. */
export function looseValues(item: CrewCountItem, now: Typed): number[] {
  return item.boxes.map((_, i) => {
    const n = parseTyped(now.typed[i])
    return (n == null || Number.isNaN(n) ? 0 : n) + (now.frac[i] ?? 0)
  })
}

/** Each box of an item: its label, − and +, the number, and the quarter chips for one counted by how full it is. */
export function Boxes({
  t,
  item,
  now,
  bump,
  onStep,
  onType,
  onFrac,
  onFocus,
  onBlur,
}: {
  t: Tx
  item: CrewCountItem
  now: Typed
  /** The box whose number just stepped. */
  bump: number | null
  onStep: (i: number, d: number) => void
  onType: (i: number, raw: string) => void
  onFrac: (i: number, v: number) => void
  /** A box's number took, or lost, the keyboard. */
  onFocus?: (input: HTMLInputElement) => void
  onBlur?: () => void
}) {
  return (
    <>
      {item.boxes.map((b, i) => {
        // The box in the page's language, with the owner's English under it when they differ.
        const label = unitOf(item, b.label, 2, t)
        const holds = holdsOf(item, b, t)
        return (
        <div key={i} className="ckn__box ckn-rise" style={{ animationDelay: `${(i + 1) * 36}ms` }}>
          <div className="ckn__boxhead">
            <b>
              {label}
              {label !== b.label && <span className="ckn__sub" lang="en">{b.label}</span>}
            </b>
            {holds && <small>{holds}</small>}
          </div>
          <div className="ckn__stepper">
            <button type="button" aria-label={`− ${label}`} onClick={() => onStep(i, -1)}>−</button>
            <input
              className={bump === i ? "bump" : ""}
              inputMode="decimal"
              enterKeyHint="done"
              aria-label={label}
              value={now.typed[i] ?? ""}
              // Tapping the number picks all of it, so typing replaces it:
              // a cursor landing mid-number turned a fix of 12 into 22. On
              // every tap, not only the one that brings the keyboard up: a
              // tap on the box already being typed in used to drop a cursor
              // after the 15, and the 2 typed next made it 152.
              onFocus={(e) => {
                e.currentTarget.select()
                onFocus?.(e.currentTarget)
              }}
              onClick={(e) => e.currentTarget.select()}
              onBlur={onBlur}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur()
              }}
              onChange={(e) => onType(i, e.target.value)}
            />
            <button type="button" aria-label={`+ ${label}`} onClick={() => onStep(i, 1)}>+</button>
          </div>
          {b.quarters && (
            <div className="ckn__chips">
              <span>{t.howFull}</span>
              <div role="group" aria-label={`${label}: ${t.howFull}`}>
                {FRACTIONS.map((f) => (
                  <button key={f.v} type="button" aria-pressed={now.frac[i] === f.v} onClick={() => onFrac(i, f.v)}>
                    {f.label}
                  </button>
                ))}
              </div>
              {(now.frac[i] ?? 0) > 0 && (
                <b className="ckn__total">
                  {t.total} {sayQuarters((parseTyped(now.typed[i]) || 0) + now.frac[i])} {unitOf(item, b.label, (parseTyped(now.typed[i]) || 0) + now.frac[i], t)}
                </b>
              )}
            </div>
          )}
        </div>
        )
      })}
    </>
  )
}
