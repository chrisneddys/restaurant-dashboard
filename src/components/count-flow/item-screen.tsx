"use client"

import { useEffect, useRef, useState } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import type { CountApi } from "./api"
import type { CountText as Tx } from "./text"
import { BIG_NUMBER, FRACTIONS, cleanTyped, fmt, parseTyped, sayQuarters, splitQuarters } from "./numbers"
import { Photo } from "./photo"

/** The ways off an item: the one before it, the whole list, or Find. */
export type Nav = "prev" | "list" | "find"

/** One item: a box per way it is counted, saved the moment Save is pressed. */
export function ItemScreen({
  t,
  api,
  countId,
  item,
  prevName,
  position,
  last,
  initial,
  onNav,
  onSaved,
  onSkip,
  onSignedOut,
  onClosed,
}: {
  t: Tx
  api: CountApi
  countId: string | null
  item: CrewCountItem
  /** The item before this one on the list, to step back to; null on the first. */
  prevName: string | null
  position: string
  last: boolean
  initial: number[] | null
  onNav: (to: Nav) => void
  onSaved: (values: number[], countId: string) => void
  onSkip: () => void
  onSignedOut: () => void
  onClosed: () => void
}) {
  // Each box is a number typed or stepped. A box judged by how full it is
  // takes a whole number, plus a quarter picked from the chips.
  const [typed, setTyped] = useState<string[]>(() =>
    item.boxes.map((b, i) => {
      const v = initial?.[i] ?? 0
      if (!v) return ""
      // A part-full box shows its whole number here and its quarter on the chips.
      const q = splitQuarters(v)
      return b.quarters && Math.abs(q.whole + q.frac - v) < 0.001 ? (q.whole ? fmt(q.whole) : "") : fmt(v)
    }),
  )
  const [frac, setFrac] = useState<number[]>(() =>
    item.boxes.map((b, i) => {
      const v = initial?.[i] ?? 0
      const q = splitQuarters(v)
      return b.quarters && Math.abs(q.whole + q.frac - v) < 0.001 ? q.frac : 0
    }),
  )
  // Asked once: wiping a number that is already there, and a very big number.
  const [noneArmed, setNoneArmed] = useState(false)
  const [bigOk, setBigOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [bump, setBump] = useState<number | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const top = useRef<HTMLDivElement>(null)

  // A new screen: start at its top, and tell a screen reader which item it is.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    // The crew page scrolls the window and keeps its red band at the top.
    // Inside the dashboard something else scrolls, so there the item's own
    // top is brought into view.
    if (top.current?.closest(".ckn--owner")) top.current.scrollIntoView?.({ block: "start" })
    else window.scrollTo({ top: 0 })
  }, [])

  const step = (i: number, d: number) => {
    setError("")
    setTyped((w) => {
      const cur = parseTyped(w[i])
      const base = cur == null || Number.isNaN(cur) ? 0 : cur
      // − from 2.5 is 2, + from 2.5 is 3: a step lands on a whole number.
      const stepped = d > 0 ? Math.floor(base) + 1 : Math.ceil(base) - 1
      return w.map((x, j) => (j === i ? String(Math.max(0, stepped)) : x))
    })
    setBump(i)
    window.setTimeout(() => setBump((b) => (b === i ? null : b)), 160)
  }

  const send = async (values: number[]) => {
    setBusy(true)
    setError("")
    try {
      const r = await api.save({ countId, countItemId: item.id, values })
      if (r.ok) return onSaved(values, r.countId)
      if (r.signedOut) return onSignedOut()
      if (r.closed || r.weekDone) return onClosed()
      setError(r.error)
    } catch {
      setError(t.offline)
    } finally {
      setBusy(false)
    }
  }

  const save = () => {
    const parsed = typed.map(parseTyped)
    if (parsed.some((n) => Number.isNaN(n))) return setError(t.badNumber)
    // An untouched screen is not a count of zero: that is what "None on the
    // shelf" is for, and it has to be a choice.
    if (parsed.every((n) => n == null) && frac.every((f) => !f)) return setError(t.needNumber)
    const values = item.boxes.map((_, i) => (parsed[i] ?? 0) + (frac[i] ?? 0))
    const big = values.findIndex((v) => v >= BIG_NUMBER)
    if (big >= 0 && !bigOk) {
      setBigOk(true)
      return setError(t.bigNumber(`${fmt(values[big])} ${item.boxes[big].label}`))
    }
    void send(values)
  }

  /** "None on the shelf" over a number that is already there takes a second tap. */
  const hasNumber = (initial ?? []).some((v) => v > 0) || typed.some((x) => x.trim() !== "") || frac.some((f) => f > 0)
  const none = () => {
    if (hasNumber && !noneArmed) return setNoneArmed(true)
    void send(item.boxes.map(() => 0))
  }

  return (
    <>
      <div ref={top} className="ckn__nav">
        {prevName && (
          <button type="button" className="ckc__btn ckc__btn--ghost ckn__navbtn ckn__navprev" aria-label={t.prevItem(prevName)} onClick={() => onNav("prev")}>
            <span aria-hidden="true">‹</span>
            <span className="ckn__clip">{prevName}</span>
          </button>
        )}
        <button type="button" className={`ckc__btn ckc__btn--ghost ckn__navbtn${prevName ? "" : " ckn__navprev"}`} onClick={() => onNav("list")}>{t.back}</button>
        <button type="button" className="ckc__btn ckc__btn--ghost ckn__navbtn" onClick={() => onNav("find")}>{t.find}</button>
      </div>
      <div className="ckn__hero ckn-rise">
        <Photo item={item} big />
        <div>
          <span className="ckn__mono">{t.areas[item.area] ?? item.areaLabel} · {position}</span>
          <h1 ref={heading} tabIndex={-1}>{item.name}</h1>
        </div>
      </div>
      {item.boxes.map((b, i) => (
        <div key={i} className="ckn__box ckn-rise" style={{ animationDelay: `${(i + 1) * 36}ms` }}>
          <div className="ckn__boxhead">
            <b>{b.label}</b>
            {b.holds && <small>{t.holds(b.holds)}</small>}
          </div>
          <div className="ckn__stepper">
            <button type="button" aria-label={`− ${b.label}`} onClick={() => step(i, -1)}>−</button>
            <input
              className={bump === i ? "bump" : ""}
              inputMode="decimal"
              enterKeyHint="done"
              aria-label={b.label}
              value={typed[i] ?? ""}
              // Tapping the number picks all of it, so typing replaces it:
              // a cursor landing mid-number turned a fix of 12 into 22.
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur()
              }}
              onChange={(e) => {
                const raw = cleanTyped(e.target.value)
                setError("")
                setBigOk(false)
                setNoneArmed(false)
                setTyped((w) => w.map((x, j) => (j === i ? raw : x)))
                // A new number starts clean: the quarter picked for the old one goes.
                setFrac((fr) => fr.map((x, j) => (j === i ? 0 : x)))
              }}
            />
            <button type="button" aria-label={`+ ${b.label}`} onClick={() => step(i, 1)}>+</button>
          </div>
          {b.quarters && (
            <div className="ckn__chips">
              <span>{t.howFull}</span>
              <div role="group" aria-label={`${b.label}: ${t.howFull}`}>
                {FRACTIONS.map((f) => (
                  <button
                    key={f.v}
                    type="button"
                    aria-pressed={frac[i] === f.v}
                    onClick={() => {
                      setError("")
                      setNoneArmed(false)
                      // The quarter is the part-full one, on top of whole ones:
                      // a typed "1.5" becomes 1 before the chip adds its part.
                      setTyped((w) => w.map((x, j) => {
                        if (j !== i) return x
                        const n = parseTyped(x)
                        return n != null && !Number.isNaN(n) && n !== Math.floor(n) ? fmt(Math.floor(n)) : x
                      }))
                      setFrac((fr) => fr.map((x, j) => (j === i ? (x === f.v ? 0 : f.v) : x)))
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              {(frac[i] ?? 0) > 0 && (
                <b className="ckn__total">
                  {t.total} {sayQuarters((parseTyped(typed[i]) || 0) + frac[i])} {b.label}
                </b>
              )}
            </div>
          )}
        </div>
      ))}
      <div className="ckc__foot ckn__foot">
        {/* In the bar, above Save: under it the message was off the screen. */}
        {(busy || error) && <div className="ckc__err ckn__err" role="alert">{busy ? t.saving : error}</div>}
        <button type="button" className="ckc__btn" disabled={busy} onClick={save}>
          {last ? t.saveLast : t.save}
        </button>
        <div className="ckn__two">
          <button type="button" className={`ckc__btn ckc__btn--ghost${noneArmed ? " ckn__armed" : ""}`} disabled={busy} onClick={none}>
            {noneArmed ? t.noneAgain : t.noneBtn}
          </button>
          <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={onSkip}>
            {t.skip}
          </button>
        </div>
      </div>
    </>
  )
}
