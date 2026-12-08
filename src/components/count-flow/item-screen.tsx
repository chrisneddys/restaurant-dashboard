"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import { requestIdFor, withUnanswered, type ChangeWhy, type CountApi } from "./api"
import { armedClass, useConfirm } from "./confirm"
import { sayRefusal, type CountText as Tx } from "./text"
import { BIG_NUMBER, addValues, cleanTyped, fmt, nameOf, parseTyped, sameValues, sayNumber, summary, sumInWords, unitOf } from "./numbers"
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
  moved = false,
  keep,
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
  /** The screen reopened because someone else changed the item: what it holds is theirs, and is said as "it has now". */
  moved?: boolean
  /** Numbers typed before the screen was reopened (a save that was refused): they are still in the boxes. */
  keep?: Typed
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
  /** The item no longer holds what this screen showed: someone else saved it. `typed` is what was in the boxes. */
  onMoved: (typed: Typed) => void
  onPutBack?: () => void
  onChanged?: (from: number[] | null, to: number[]) => void
}) {
  const [mode, setMode] = useState<Mode>(sent ? "change" : initial ? "choice" : "entry")
  // Each box is a number typed or stepped. A box judged by how full it is
  // takes a whole number, plus a quarter picked from the chips. `start` is
  // how the boxes opened, so the screen knows when something was typed.
  const [start, setStart] = useState<Typed>(() => startOf(item, initial))
  const [now, setNow] = useState<Typed>(keep ?? start)
  // A box has the keyboard: the bottom bar stops being pinned, or on a short
  // screen it sits on top of the very box being typed in.
  const [typing, setTyping] = useState(false)
  const typingOff = useRef<number | null>(null)
  // Asked once, and answered only by a tap that comes after the question
  // could be read (`useConfirm`): wiping a number that is already there, a
  // very big number, and leaving a typed number unsaved.
  const noneAsk = useConfirm()
  const bigAsk = useConfirm()
  const leaveAsk = useConfirm()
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
  // Requests from this screen that got no answer. One of them may have been
  // saved all the same; the next save names them, so the server knows a
  // number one of them left is this phone's own and not someone else's.
  const lost = useRef<string[]>([])

  // A new screen: start at its top, and tell a screen reader which item it is.
  useEffect(() => {
    heading.current?.focus({ preventScroll: true })
    // The crew page scrolls the window and keeps its red band at the top.
    // Inside the dashboard something else scrolls, so there the item's own
    // top is brought into view.
    if (top.current?.closest(".ckn--owner")) top.current.scrollIntoView?.({ block: "start" })
    else window.scrollTo({ top: 0 })
  }, [])

  // The keyboard coming up shrinks the page: keep the box being typed in on screen.
  useEffect(() => {
    const show = () => {
      const el = document.activeElement
      if (el instanceof HTMLInputElement && el.closest(".ckn__stepper")) el.closest(".ckn__box")?.scrollIntoView?.({ block: "center" })
    }
    window.addEventListener("resize", show)
    window.visualViewport?.addEventListener("resize", show)
    return () => {
      window.removeEventListener("resize", show)
      window.visualViewport?.removeEventListener("resize", show)
    }
  }, [])
  const boxFocused = (input: HTMLInputElement) => {
    if (typingOff.current) window.clearTimeout(typingOff.current)
    setTyping(true)
    // After the bar has left its pinned place, and again once a keyboard has had time to open.
    for (const ms of [60, 350]) {
      window.setTimeout(() => {
        if (document.activeElement === input) input.closest(".ckn__box")?.scrollIntoView?.({ block: "center" })
      }, ms)
    }
  }
  // Not at once: the tap that takes the keyboard away is often a tap on Save,
  // and a bar that jumps back under the finger before the tap ends loses it.
  const boxBlurred = () => {
    if (typingOff.current) window.clearTimeout(typingOff.current)
    typingOff.current = window.setTimeout(() => setTyping(false), 300)
  }

  const begin = (m: Mode) => {
    const opened = startOf(item, m === "more" ? null : initial)
    setStart(opened)
    // A number typed before a refusal is still hers: it opens in the boxes, to add or to replace with.
    setNow(keep && m !== "choice" ? keep : opened)
    setMode(m)
    setError("")
    noneAsk.off()
    bigAsk.off()
    leaveAsk.off()
    setAsk(null)
  }

  const touched = () => {
    setError("")
    noneAsk.off()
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
    bigAsk.off()
    const typed = cleanTyped(raw)
    // The quarter chip stays picked when the whole number is retyped: it says
    // how full the open one is, and 2 with ½ retyped to 3 is 3½, shown under
    // the chips ("That is 3½") before Save. It used to be dropped. Only a
    // number typed with its own part ("1.5") takes the chip off, since the
    // two would add up to something nobody entered.
    setNow((w) => ({ typed: w.typed.map((x, j) => (j === i ? typed : x)), frac: w.frac.map((x, j) => (j === i && typed.includes(".") ? 0 : x)) }))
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
    // A change to a sent inventory after its week turned over: said here, in
    // the page's language, with the number still in the boxes. Leaving the
    // screen without a word lost both.
    if (sent && r.closed) return setError(sayRefusal(t, r.error) || t.refusals.changeClosed)
    if (r.closed || r.weekDone) return onClosed()
    if (r.moved) return onMoved(now)
    setError(sayRefusal(t, r.error))
  }

  /**
   * Every save from this screen names what the phone last saw for the item
   * (`initial`; null for "not entered") and carries the tap's id. So it lands
   * only on that, and only once: a list opened before someone else saved
   * cannot overwrite their number, and "I found more" can never add twice.
   */
  const send = async (values: number[], then?: Nav) => {
    const was = initial
    setBusy(true)
    setError("")
    try {
      attempt.current = requestIdFor(attempt.current, JSON.stringify(["save", values, was]))
      const { id } = attempt.current
      const unanswered = lost.current.filter((x) => x !== id)
      const r = await api.save({ countId, countItemId: item.id, values, was, requestId: id, ...(unanswered.length ? { unanswered } : {}) })
      attempt.current = null
      if (r.ok) return onSaved(values, r.countId, then)
      failed(r)
    } catch {
      if (attempt.current) lost.current = withUnanswered(lost.current, attempt.current.id)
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
      const { id } = attempt.current
      const unanswered = lost.current.filter((x) => x !== id)
      const r = await api.change({ countId: sent.countId, countItemId: item.id, values, was: initial, why: reason, requestId: id, ...(unanswered.length ? { unanswered } : {}) })
      attempt.current = null
      if (r.ok) return onChanged?.(initial, values)
      failed(r)
    } catch {
      if (attempt.current) lost.current = withUnanswered(lost.current, attempt.current.id)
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
    // Asked once; the Save that answers it has to come after the question could be read.
    if (big >= 0 && !bigAsk.ok()) {
      return setError(t.bigNumber(`${sayNumber(values[big])} ${unitOf(item, item.boxes[big].label, values[big], t)}`))
    }
    if (mode === "change" && why) return void sendChange(values, why)
    if (mode === "more") return void send(addValues(initial, values), then)
    void send(values, then)
  }

  /** "None on the shelf" over a number that is already there takes a second tap. */
  const hasNumber = (initial ?? []).some((v) => v > 0) || now.typed.some((x) => x.trim() !== "") || now.frac.some((f) => f > 0)
  const none = () => {
    if (hasNumber && !noneAsk.ok()) return
    void send(item.boxes.map(() => 0))
  }

  // Leaving with a number typed and not saved is asked about, never done quietly.
  const dirty = mode !== "choice" && !sameTyped(now, start)
  const go = (to: Nav | "skip") => (to === "skip" ? onSkip() : onNav(to))
  const leave = (to: Nav | "skip") => {
    if (busy) return
    if (dirty) {
      // The question appears where the finger already is: neither answer is taken until it could be read.
      leaveAsk.ask()
      return setAsk(to)
    }
    go(to)
  }
  const waiting = leaveAsk.state === "wait"
  const keptWords = keep && looseValues(item, keep).some((v) => v > 0) ? summary(item, looseValues(item, keep), t) : ""

  const loose = looseValues(item, now)
  const typedWords = loose.some((v) => v > 0) ? summary(item, loose, t) : ""
  const countedWords = initial ? summary(item, initial, t) : ""
  const message = busy ? t.saving : error
  const name = nameOf(item, t)
  const asSent = item.changed ? (item.sent ?? null) : initial
  // In the flow, not pinned: while a box has the keyboard, and on the choice
  // screen, where three pinned buttons covered what was entered.
  const footClass = `ckc__foot ckn__foot${typing || (mode === "choice" && !ask) ? " ckn__foot--flow" : ""}`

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
            {mode === "more" ? (moved ? t.addingToNow : t.addingTo) : mode === "change" ? t.changing : `${t.areas[item.area] ?? item.areaLabel} · ${position}`}
          </span>
          <h1 ref={heading} tabIndex={-1}>{name.main}</h1>
          {name.sub && <span className="ckn__sub" lang="en">{name.sub}</span>}
        </div>
      </div>
      {sent ? (
        // What was sent stays what was sent, whoever changed it since; what it holds now is said beside it.
        <p className="ckn__was">
          <span>{t.sentWas(sent.day)}</span> <b>{asSent ? summary(item, asSent, t) : t.notYet}</b>
          {item.changed && (
            <>
              <span>{t.nowHas}</span> <b>{initial ? countedWords : t.notYet}</b>
            </>
          )}
        </p>
      ) : (
        initial && (
          <p className="ckn__was">
            {/* After "someone else changed this" the number is theirs: it is what the item has now, not what she entered. */}
            <span>{moved ? t.nowHas : t.youCounted}</span> <b>{countedWords}</b>
            {mode === "choice" && keptWords && (
              <>
                <span>{t.youTyped}</span> <b>{keptWords}</b>
              </>
            )}
          </p>
        )
      )}
      {mode === "more" && <h2 className="ckn__ask">{t.howManyMore}</h2>}
      {mode !== "choice" && <Boxes t={t} item={item} now={now} bump={bump} onStep={step} onType={type} onFrac={pickFrac} onFocus={boxFocused} onBlur={boxBlurred} />}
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
      <div className={footClass}>
        {/* In the bar, above Save: under it the message was off the screen. */}
        {message && <div className="ckc__err ckn__err" role="alert">{message}</div>}
        {ask ? (
          <>
            <p className="ckn__ask" role="alert">{typedWords ? t.unsaved(typedWords) : t.unsavedPlain}</p>
            <button type="button" className={`ckc__btn${waiting ? " ckn__wait" : armedClass(bigAsk.state)}`} aria-disabled={waiting || bigAsk.state === "wait" || undefined} disabled={busy} onClick={() => leaveAsk.ready() && save(ask === "skip" ? undefined : ask)}>{t.saveIt}</button>
            <button type="button" className={`ckc__btn ckc__btn--ghost${waiting ? " ckn__wait" : ""}`} aria-disabled={waiting || undefined} disabled={busy} onClick={() => leaveAsk.ready() && go(ask)}>{t.throwAway}</button>
          </>
        ) : mode === "choice" ? (
          <>
            <button type="button" className="ckc__btn ckn__btn2" disabled={busy} onClick={() => begin("more")}>
              <b>{t.foundMore}</b>
              <small>{moved ? t.foundMoreSubNow : t.foundMoreSub}</small>
            </button>
            <button type="button" className="ckc__btn ckc__btn--ghost ckn__btn2" disabled={busy} onClick={() => begin("entry")}>
              <b>{t.startOver}</b>
              <small>{moved ? t.startOverSubNow : t.startOverSub}</small>
            </button>
            {before !== undefined && onPutBack && (
              <button type="button" className="ckc__btn ckc__btn--ghost ckn__btn2" disabled={busy} onClick={onPutBack}>
                <b>{t.putBack}</b>
                <small>{t.itWas(before ? summary(item, before, t) : t.notEntered)}</small>
              </button>
            )}
          </>
        ) : mode === "more" ? (
          <>
            {typedWords && <p className="ckn__sum" role="status">{sumInWords(item, initial, loose, t)}</p>}
            <button type="button" className={`ckc__btn${armedClass(bigAsk.state)}`} aria-disabled={bigAsk.state === "wait" || undefined} disabled={busy} onClick={() => save()}>{t.addIt}</button>
            <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={() => begin("choice")}>{t.cancel}</button>
          </>
        ) : mode === "change" ? (
          <>
            <button type="button" className={`ckc__btn${armedClass(bigAsk.state)}`} aria-disabled={bigAsk.state === "wait" || undefined} disabled={busy} onClick={() => save()}>{t.saveChange}</button>
            <button type="button" className="ckc__btn ckc__btn--ghost" disabled={busy} onClick={() => onNav("list")}>{t.keepAsWas}</button>
          </>
        ) : (
          <>
            <button type="button" className={`ckc__btn${armedClass(bigAsk.state)}`} aria-disabled={bigAsk.state === "wait" || undefined} disabled={busy} onClick={() => save()}>
              {last ? t.saveLast : t.save}
            </button>
            <div className="ckn__two">
              <button type="button" className={`ckc__btn ckc__btn--ghost${armedClass(noneAsk.state)}`} aria-disabled={noneAsk.state === "wait" || undefined} disabled={busy} onClick={none}>
                {noneAsk.state !== "off" ? t.noneAgain : t.noneBtn}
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
