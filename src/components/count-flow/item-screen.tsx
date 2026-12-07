"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import { requestIdFor, type ChangeWhy, type CountApi } from "./api"
import type { CountText as Tx } from "./text"
import { BIG_NUMBER, addValues, cleanTyped, fmt, nameOf, parseTyped, sameValues, summary, sumInWords, unitOf } from "./numbers"
import { Boxes, looseValues, startOf, type Typed } from "./boxes"
import { Photo } from "./photo"

/** The ways off an item: the one before it, the whole list, or Find. */
export type Nav = "prev" | "list" | "find"

/**
 * What the screen is doing with the item:
 * - `entry`: counting it, or counting it over;
 * - `choice`: it is already counted, so first say what the person means;
 * - `more`: "I found more": only the extra is asked for, and added;
 * - `change`: it is on a count that was already sent.
 */
type Mode = "entry" | "choice" | "more" | "change"

const sameTyped = (a: Typed, b: Typed) => a.typed.join("|") === b.typed.join("|") && a.frac.join("|") === b.frac.join("|")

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
  banner,
  flash = "",
  before,
  sent,
  onNav,
  onSaved,
  onSkip,
  onSignedOut,
  onClosed,
  onMoved,
  onPutBack,
  onChanged,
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
  /** "Saved … Undo" for the item saved just before this one. */
  banner?: ReactNode
  /** Something to say as the screen opens, such as "someone else changed this". */
  flash?: string
  /** What this item held before its last save on this phone (null: not counted). Left out when there is nothing to put back. */
  before?: number[] | null
  /** Set when the count was already sent: the item is being changed on it. */
  sent?: { countId: string; day: string }
  onNav: (to: Nav) => void
  /** `then` is where the person was heading when they were asked to save first. */
  onSaved: (values: number[], countId: string, then?: Nav) => void
  onSkip: () => void
  onSignedOut: () => void
  onClosed: () => void
  /** The item no longer holds what this screen showed: someone else counted it. */
  onMoved: () => void
  onPutBack?: () => void
  onChanged?: (from: number[] | null, to: number[]) => void
}) {
  const [mode, setMode] = useState<Mode>(sent ? "change" : initial ? "choice" : "entry")
  // Each box is a number typed or stepped. A box judged by how full it is
  // takes a whole number, plus a quarter picked from the chips. `start` is
  // how the boxes opened, so the screen knows when something was typed.
  const [start, setStart] = useState<Typed>(() => startOf(item, initial))
  const [now, setNow] = useState<Typed>(start)
  // Asked once: wiping a number that is already there, and a very big number.
  const [noneArmed, setNoneArmed] = useState(false)
  const [bigOk, setBigOk] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(flash)
  const [bump, setBump] = useState<number | null>(null)
  const [why, setWhy] = useState<ChangeWhy | null>(null)
  // Where the person was going when they left a typed number unsaved.
  const [ask, setAsk] = useState<Nav | "skip" | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const top = useRef<HTMLDivElement>(null)
  // A tap that got no answer: tapping again on exactly that is a retry and keeps its id.
  // Any answer forgets it (`requestIdFor`).
  const attempt = useRef<{ what: string; id: string } | null>(null)

  // A new screen: start at its top, and tell a screen reader which item it is.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    // The crew page scrolls the window and keeps its red band at the top.
    // Inside the dashboard something else scrolls, so there the item's own
    // top is brought into view.
    if (top.current?.closest(".ckn--owner")) top.current.scrollIntoView?.({ block: "start" })
    else window.scrollTo({ top: 0 })
  }, [])

  const begin = (m: Mode) => {
    const opened = startOf(item, m === "more" ? null : initial)
    setStart(opened)
    setNow(opened)
    setMode(m)
    setError("")
    setNoneArmed(false)
    setBigOk(false)
    setAsk(null)
  }

  const touched = () => {
    setError("")
    setNoneArmed(false)
  }
  const step = (i: number, d: number) => {
    setError("")
    setNow((w) => {
      const cur = parseTyped(w.typed[i])
      const base = cur == null || Number.isNaN(cur) ? 0 : cur
      // − from 2.5 is 2, + from 2.5 is 3: a step lands on a whole number.
      const stepped = d > 0 ? Math.floor(base) + 1 : Math.ceil(base) - 1
      return { ...w, typed: w.typed.map((x, j) => (j === i ? String(Math.max(0, stepped)) : x)) }
    })
    setBump(i)
    window.setTimeout(() => setBump((b) => (b === i ? null : b)), 160)
  }
  const type = (i: number, raw: string) => {
    touched()
    setBigOk(false)
    // A new number starts clean: the quarter picked for the old one goes.
    setNow((w) => ({ typed: w.typed.map((x, j) => (j === i ? cleanTyped(raw) : x)), frac: w.frac.map((x, j) => (j === i ? 0 : x)) }))
  }
  const pickFrac = (i: number, v: number) => {
    touched()
    // The quarter is the part-full one, on top of whole ones: a typed "1.5"
    // becomes 1 before the chip adds its part.
    setNow((w) => ({
      typed: w.typed.map((x, j) => {
        if (j !== i) return x
        const n = parseTyped(x)
        return n != null && !Number.isNaN(n) && n !== Math.floor(n) ? fmt(Math.floor(n)) : x
      }),
      frac: w.frac.map((x, j) => (j === i ? (x === v ? 0 : v) : x)),
    }))
  }

  const failed = (r: { error: string; signedOut?: boolean; closed?: boolean; weekDone?: boolean; moved?: boolean }) => {
    if (r.signedOut) return onSignedOut()
    if (r.closed || r.weekDone) return onClosed()
    if (r.moved) return onMoved()
    setError(r.error)
  }

  /** `was` makes the save land only on what this screen showed, and only once: "I found more" can never add twice. */
  const send = async (values: number[], was: number[] | null | undefined, then?: Nav) => {
    setBusy(true)
    setError("")
    try {
      attempt.current = requestIdFor(attempt.current, JSON.stringify(["save", values, was]))
      const r = await api.save({ countId, countItemId: item.id, values, ...(was !== undefined ? { was, requestId: attempt.current.id } : {}) })
      attempt.current = null
      if (r.ok) return onSaved(values, r.countId, then)
      failed(r)
    } catch {
      setError(t.offline)
    } finally {
      setBusy(false)
    }
  }

  const sendChange = async (values: number[], reason: ChangeWhy) => {
    if (!sent || !api.change) return
    setBusy(true)
    setError("")
    try {
      attempt.current = requestIdFor(attempt.current, JSON.stringify(["change", values, initial, reason]))
      const r = await api.change({ countId: sent.countId, countItemId: item.id, values, was: initial, why: reason, requestId: attempt.current.id })
      attempt.current = null
      if (r.ok) return onChanged?.(initial, values)
      failed(r)
    } catch {
      setError(t.offline)
    } finally {
      setBusy(false)
    }
  }

  const save = (then?: Nav) => {
    const parsed = now.typed.map(parseTyped)
    if (parsed.some((n) => Number.isNaN(n))) return setError(t.badNumber)
    // An untouched screen is not a count of zero: that is what "None on the
    // shelf" is for, and it has to be a choice.
    if (parsed.every((n) => n == null) && now.frac.every((f) => !f)) return setError(mode === "more" ? t.needMore : t.needNumber)
    const values = item.boxes.map((_, i) => (parsed[i] ?? 0) + (now.frac[i] ?? 0))
    if (mode === "more" && values.every((v) => v === 0)) return setError(t.needMore)
    if (mode === "change") {
      if (sameValues(values, initial)) return setError(t.sameAsSent)
      if (!why) return setError(t.needWhy)
    }
    const big = values.findIndex((v) => v >= BIG_NUMBER)
    if (big >= 0 && !bigOk) {
      setBigOk(true)
      return setError(t.bigNumber(`${fmt(values[big])} ${unitOf(item, item.boxes[big].label, values[big], t)}`))
    }
    if (mode === "change" && why) return void sendChange(values, why)
    if (mode === "more") return void send(addValues(initial, values), initial, then)
    void send(values, undefined, then)
  }

  /** "None on the shelf" over a number that is already there takes a second tap. */
  const hasNumber = (initial ?? []).some((v) => v > 0) || now.typed.some((x) => x.trim() !== "") || now.frac.some((f) => f > 0)
  const none = () => {
    if (hasNumber && !noneArmed) return setNoneArmed(true)
    void send(item.boxes.map(() => 0), undefined)
  }

  // Leaving with a number typed and not saved is asked about, never done quietly.
  const dirty = mode !== "choice" && !sameTyped(now, start)
  const go = (to: Nav | "skip") => (to === "skip" ? onSkip() : onNav(to))
  const leave = (to: Nav | "skip") => {
    if (busy) return
    if (dirty) return setAsk(to)
    go(to)
  }

  const loose = looseValues(item, now)
  const typedWords = loose.some((v) => v > 0) ? summary(item, loose, t) : ""
  const countedWords = initial ? summary(item, initial, t) : ""
  const message = busy ? t.saving : error
  const name = nameOf(item, t)

  return (
    <>
      <div ref={top} className="ckn__nav">
        {prevName && (
          <button type="button" className="ckc__btn ckc__btn--ghost ckn__navbtn ckn__navprev" aria-label={t.prevItem(prevName)} onClick={() => leave("prev")}>
            <span aria-hidden="true">‹</span>
            <span className="ckn__clip">{prevName}</span>
          </button>
        )}
        <button type="button" className={`ckc__btn ckc__btn--ghost ckn__navbtn${prevName ? "" : " ckn__navprev"}`} onClick={() => leave("list")}>{t.back}</button>
        <button type="button" className="ckc__btn ckc__btn--ghost ckn__navbtn" onClick={() => leave("find")}>{t.find}</button>
      </div>
      {banner}
      <div className="ckn__hero ckn-rise">
        <Photo item={item} big />
        <div>
          <span className="ckn__mono">
            {mode === "more" ? t.addingTo : mode === "change" ? t.changing : `${t.areas[item.area] ?? item.areaLabel} · ${position}`}
          </span>
          <h1 ref={heading} tabIndex={-1}>{name.main}</h1>
          {name.sub && <span className="ckn__sub" lang="en">{name.sub}</span>}
        </div>
      </div>
      {(initial || mode === "change") && (
        <p className="ckn__was">
          <span>{sent ? t.sentWas(sent.day) : t.youCounted}</span> <b>{initial ? countedWords : t.notYet}</b>
        </p>
      )}
      {mode === "more" && <h2 className="ckn__ask">{t.howManyMore}</h2>}
      {mode !== "choice" && <Boxes t={t} item={item} now={now} bump={bump} onStep={step} onType={type} onFrac={pickFrac} />}
      {mode === "change" && (
        <div className="ckn__why">
          <span>{t.why}</span>
          <div role="group" aria-label={t.why}>
            {(["more", "wrong"] as const).map((w) => (
              <button
                key={w}
                type="button"
                aria-pressed={why === w}
                onClick={() => {
                  setError("")
                  setWhy(w)
                }}
              >
                {w === "more" ? t.whyMore : t.whyWrong}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="ckc__foot ckn__foot">
        {/* In the bar, above Save: under it the message was off the screen. */}
        {message && <div className="ckc__err ckn__err" role="alert">{message}</div>}
        {ask ? (
          <>
            <p className="ckn__ask" role="alert">{typedWords ? t.unsaved(typedWords) : t.unsavedPlain}</p>
            <button type="button" className="ckc__btn" disabled={busy} onClick={() => save(ask === "skip" ? undefined : ask)}>{t.saveIt}</button>
            <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={() => go(ask)}>{t.throwAway}</button>
          </>
        ) : mode === "choice" ? (
          <>
            <button type="button" className="ckc__btn ckn__btn2" disabled={busy} onClick={() => begin("more")}>
              <b>{t.foundMore}</b>
              <small>{t.foundMoreSub}</small>
            </button>
            <button type="button" className="ckc__btn ckc__btn--ghost ckn__btn2" disabled={busy} onClick={() => begin("entry")}>
              <b>{t.startOver}</b>
              <small>{t.startOverSub}</small>
            </button>
            {before !== undefined && onPutBack && (
              <button type="button" className="ckc__btn ckc__btn--ghost ckn__btn2" disabled={busy} onClick={onPutBack}>
                <b>{t.putBack}</b>
                <small>{t.itWas(before ? summary(item, before, t) : t.notYet)}</small>
              </button>
            )}
          </>
        ) : mode === "more" ? (
          <>
            {typedWords && <p className="ckn__sum" role="status">{sumInWords(item, initial, loose, t)}</p>}
            <button type="button" className="ckc__btn" disabled={busy} onClick={() => save()}>{t.addIt}</button>
            <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={() => begin("choice")}>{t.cancel}</button>
          </>
        ) : mode === "change" ? (
          <>
            <button type="button" className="ckc__btn" disabled={busy} onClick={() => save()}>{t.saveChange}</button>
            <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={() => onNav("list")}>{t.keepAsWas}</button>
          </>
        ) : (
          <>
            <button type="button" className="ckc__btn" disabled={busy} onClick={() => save()}>
              {last ? t.saveLast : t.save}
            </button>
            <div className="ckn__two">
              <button type="button" className={`ckc__btn ckc__btn--ghost${noneArmed ? " ckn__armed" : ""}`} disabled={busy} onClick={none}>
                {noneArmed ? t.noneAgain : t.noneBtn}
              </button>
              <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={() => leave("skip")}>
                {t.skip}
              </button>
            </div>
          </>
        )}
      </div>
    </>
  )
}
