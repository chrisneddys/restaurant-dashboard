"use client"

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import type { ChangeWhy } from "@/lib/inventory/count-changes"
import { looseValues, startOf, type Typed } from "@/components/count-flow/boxes"
import { useConfirm } from "@/components/count-flow/confirm"
import { BIG_NUMBER, FRACTIONS, addValues, cleanTyped, fmt, holdsOf, nameOf, parseTyped, sameValues, sayNumber, unitOf } from "@/components/count-flow/numbers"
import type { CountText } from "@/components/count-flow/text"
import type { Kept } from "./count-sync"
import { buzz, glide } from "./motion"
import { Ico } from "./parts"
import { ItemPic, Shelf } from "./unit-art"
import { sayTyped, sayValues, type CrewText } from "./words"

/**
 * One item on the crew phone: its picture, the shelf filling up as it is
 * counted, and a row per box with − and +. Save answers at once and the next
 * item slides in; the sending happens behind (`count-sync.ts`).
 *
 * - `entry`: counting it, or counting it over;
 * - `choice`: it is already entered, so first say what the person means;
 * - `more`: "I found more": only the extra is asked for, and added;
 * - `change`: it is on an inventory that was already sent.
 */
type Mode = "entry" | "choice" | "more" | "change"
export type Leave = "back" | "find" | "skip"

const sameTyped = (a: Typed, b: Typed) => a.typed.join("|") === b.typed.join("|") && a.frac.join("|") === b.frac.join("|")
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** The most a box takes from the pad or +. */
const MOST = 9999

export function ItemScreen({
  t, x, item, room, saved, kept, before, sent, nextName, last, leaveRef, photoFrom, onSave, onChange, onNext, onPutBack, onDropKept, onLeave,
}: {
  t: CountText
  x: CrewText
  item: CrewCountItem
  room: string
  /** What it holds now, waiting numbers included; null when not done. */
  saved: number[] | null
  /** Numbers typed here that the server turned down. */
  kept?: Kept
  /** What it held before this phone last saved it; left out when there is nothing to put back. */
  before?: number[] | null
  /** The inventory was already sent: the item is being changed on it. */
  sent: boolean
  /** The next item to do, for the bar of an item that is already done; null when that was the last. */
  nextName: string | null
  /** Saving this finishes the list. */
  last: boolean
  /** How the header leaves this screen: it asks first when a number was typed and not saved. */
  leaveRef: RefObject<((to: Leave) => void) | null>
  /** Where the row's picture was, for it to grow out of. */
  photoFrom: DOMRect | null
  onSave: (values: number[], then?: Leave) => void
  onChange: (values: number[], why: ChangeWhy) => void
  onNext: () => void
  onPutBack: () => void
  onDropKept: () => void
  onLeave: (to: Leave) => void
}) {
  const [mode, setMode] = useState<Mode>(sent ? "change" : saved || kept ? "choice" : "entry")
  const [why, setWhy] = useState<ChangeWhy | null>(null)
  const [start, setStart] = useState<Typed>(() => startOf(item, null))
  const [now, setNow] = useState<Typed>(start)
  const [error, setError] = useState("")
  /** The box the number pad is open for, and whether the next digit replaces what is there. */
  const [pad, setPad] = useState<{ box: number; fresh: boolean } | null>(null)
  const [ask, setAsk] = useState<Leave | null>(null)
  // Asked once, and answered only by a tap that comes after the question could be read.
  const noneAsk = useConfirm()
  const bigAsk = useConfirm()
  const leaveAsk = useConfirm()
  const heading = useRef<HTMLHeadingElement>(null)
  const pic = useRef<HTMLSpanElement>(null)
  const stepsBox = useRef<HTMLDivElement>(null)
  const nums = useRef<Array<HTMLElement | null>>([])

  useEffect(() => heading.current?.focus({ preventScroll: true }), [])
  // The row's picture grows into this one.
  useLayoutEffect(() => {
    if (!photoFrom || !pic.current) return
    const to = pic.current.getBoundingClientRect()
    glide(pic.current, [{ transform: `translate(${photoFrom.left - to.left}px, ${photoFrom.top - to.top}px) scale(${photoFrom.width / to.width})` }, { transform: "none" }], 320)
  }, [photoFrom])

  const typed = looseValues(item, now)
  const adding = mode === "more" || (mode === "change" && why === "more")
  const total = adding ? addValues(saved, typed) : typed
  const something = typed.some((v) => v > 0)
  const dirty = mode !== "choice" && !sameTyped(now, start)
  const steps = mode === "entry" || mode === "more" || (mode === "change" && why !== null)
  const name = nameOf(item, t)
  const unit = (i: number, n = 2) => unitOf(item, item.boxes[i].label, n, t).toLowerCase()

  const begin = (m: Mode, from: number[] | null, reason: ChangeWhy | null = null) => {
    setStart(startOf(item, from))
    // A number the server turned down is still theirs: it opens in the boxes when it is to replace what is there.
    setNow(startOf(item, kept && (m === "entry" || reason === "wrong") ? kept.values : from))
    setMode(m)
    setWhy(reason)
    setError("")
    noneAsk.off()
    bigAsk.off()
  }

  /** The number moves the way it went: up from below, down from above. */
  const bump = (box: number, d: number) =>
    glide(nums.current[box]?.firstElementChild, [{ transform: `translateY(${d > 0 ? 12 : -12}px)`, opacity: 0.3 }, { transform: "none", opacity: 1 }], 180)
  const touch = (box: number, d: number, change: (n: Typed) => Typed) => {
    setError("")
    noneAsk.off()
    bigAsk.off()
    setNow(change)
    buzz(6)
    bump(box, d)
  }
  const setBox = (w: Typed, box: number, value: string): Typed => ({ ...w, typed: w.typed.map((v, j) => (j === box ? value : v)) })
  const step = (box: number, d: number) =>
    touch(box, d, (w) => {
      const cur = parseTyped(w.typed[box])
      const base = cur == null || Number.isNaN(cur) ? 0 : cur
      // − from 2.5 is 2, + from 2.5 is 3: a step lands on a whole number.
      const n = Math.min(MOST, Math.max(0, d > 0 ? Math.floor(base) + 1 : Math.ceil(base) - 1))
      return setBox(w, box, n ? fmt(n) : "")
    })
  const pickFrac = (box: number, v: number) =>
    touch(box, 1, (w) => {
      // The quarter is the open one, on top of whole ones: a typed "1.5" becomes 1 first.
      const n = parseTyped(w.typed[box])
      const whole = n != null && !Number.isNaN(n) ? Math.floor(n) : 0
      return { typed: w.typed.map((s, j) => (j === box ? (whole ? fmt(whole) : "") : s)), frac: w.frac.map((f, j) => (j === box ? (f === v ? 0 : v) : f)) }
    })
  const press = (key: string) => {
    if (!pad) return
    const { box, fresh } = pad
    if (fresh) setPad({ box, fresh: false })
    touch(box, key === "del" ? -1 : 1, (w) => {
      const cur = fresh && key !== "del" ? "" : w.typed[box]
      const next = key === "del" ? cur.slice(0, -1) : cleanTyped(cur + key)
      if (Number(next) > MOST || (next.split(".")[1]?.length ?? 0) > 2) return w
      const to = setBox(w, box, next === "0" ? "" : next.replace(/^0+(?=\d)/, ""))
      // A number typed with its own part ("1.5") and a quarter would add up to something nobody entered.
      return next.includes(".") ? { ...to, frac: to.frac.map((f, j) => (j === box ? 0 : f)) } : to
    })
  }
  const pressRef = useRef(press)
  useEffect(() => {
    pressRef.current = press
  })
  const padOpen = pad !== null
  useEffect(() => {
    if (!padOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (/^[\d.]$/.test(e.key)) pressRef.current(e.key)
      else if (e.key === "Backspace") pressRef.current("del")
      else if (e.key === "Escape" || (e.key === "Enter" && !(e.target instanceof HTMLButtonElement))) setPad(null)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [padOpen])
  const openPad = (box: number) => {
    setPad({ box, fresh: true })
    window.setTimeout(() => nums.current[box]?.closest(".cki-st")?.scrollIntoView?.({ block: "nearest" }), 30)
  }

  const complain = (say: string) => {
    setPad(null)
    setError(say)
    glide(stepsBox.current, [0, -8, 8, -8, 8, 0].map((x) => ({ transform: `translateX(${x}px)` })), 320)
    buzz([20, 40, 20])
  }

  const save = (then?: Leave) => {
    const said = now.typed.map(parseTyped)
    if (said.some((n) => Number.isNaN(n))) return complain(t.badNumber)
    // An untouched screen is not a count of zero: that is what "None on the shelf" is for.
    if (!something && !(mode === "change" && why === "wrong")) return complain(adding ? t.needMore : t.needNumber)
    if (mode === "change" && sameValues(total, saved)) return complain(t.sameAsSent)
    const big = typed.findIndex((v) => v >= BIG_NUMBER)
    if (big >= 0 && !bigAsk.ok()) return complain(t.bigNumber(`${sayNumber(typed[big])} ${unit(big, typed[big])}`))
    setPad(null)
    if (mode === "change" && why) return onChange(total, why)
    onSave(total, then)
  }
  /** "None on the shelf" over a number that is already there takes a second tap. */
  const none = () => {
    if ((something || (saved ?? []).some((v) => v > 0)) && !noneAsk.ok()) return
    onSave(item.boxes.map(() => 0))
  }

  const leave = (to: Leave) => {
    if (!dirty) return onLeave(to)
    setPad(null)
    leaveAsk.ask()
    setAsk(to)
  }
  useEffect(() => {
    leaveRef.current = leave
    return () => {
      leaveRef.current = null
    }
  })
  const answer = (go: () => void) => {
    if (!leaveAsk.ready()) return
    leaveAsk.off()
    setAsk(null)
    go()
  }

  const asSent = item.changed ? (item.sent ?? null) : saved
  const moved = kept?.why === "moved"
  const shown = mode === "choice" || (mode === "change" && !why) ? (saved ?? []) : total

  return (
    <>
      <div className="cki-it" data-pad={padOpen || undefined}>
        <div className="cki-hero">
          <ItemPic item={item} big picRef={pic} />
          <div>
            <h1 ref={heading} tabIndex={-1} className="cki-disp">{name.main}</h1>
            {name.sub && <i lang="en">{name.sub}</i>}
            <p>{adding ? t.howManyMore : room}</p>
          </div>
        </div>
        {sent ? (
          <p className="cki-say">
            {x.sentLine}<b>{asSent ? sayValues(item, asSent, t) : t.notEntered}</b>
            {item.changed && <><br />{t.nowHas} <b>{saved ? sayValues(item, saved, t) : t.notEntered}</b></>}
          </p>
        ) : (
          mode !== "entry" && saved && <p className="cki-say">{moved ? t.nowHas : t.youCounted} <b>{sayValues(item, saved, t)}</b></p>
        )}
        {kept && (
          <p className="cki-say bad">
            {kept.error && kept.why === "refused" ? <>{kept.error}<br /></> : moved ? <>{t.moved}<br /></> : null}
            {x.typedLine}<b>{sayValues(item, kept.values, t)}</b>
          </p>
        )}
        <Shelf item={item} values={shown} was={adding ? saved : null} hint={x.shelfHint} says={sayValues(item, shown, t)} />
        {mode === "change" && (
          <div className="cki-why">
            <p>{t.why}</p>
            <div className="cki-chips" role="group" aria-label={t.why}>
              <button type="button" aria-pressed={why === "more"} onClick={() => begin("change", null, "more")}>{t.whyMore}</button>
              <button type="button" aria-pressed={why === "wrong"} onClick={() => begin("change", saved, "wrong")}>{t.whyWrong}</button>
            </div>
          </div>
        )}
        {mode === "choice" && (
          <>
            {saved && (
              <button type="button" className="cki-opt cki-rise" onClick={() => begin("more", null)}>
                <Ico name="plus" /><span>{t.foundMore}<small>{moved ? x.addToNow : x.addTo}</small></span>
              </button>
            )}
            <button type="button" className="cki-opt cki-rise" style={{ animationDelay: "var(--ct-dur-step)" }} onClick={() => begin("entry", null)}>
              <Ico name="redo" /><span>{x.startOver}<small>{moved ? x.replaceNow : x.replace}</small></span>
            </button>
            {before !== undefined && !kept && (
              <button type="button" className="cki-opt cki-rise" style={{ animationDelay: "calc(var(--ct-dur-step) * 2)" }} onClick={onPutBack}>
                <Ico name="undo" /><span>{t.putBack}<small>{x.wasLine}{before ? sayValues(item, before, t) : t.notEntered}</small></span>
              </button>
            )}
            {kept && (
              <button type="button" className="cki-opt cki-rise" style={{ animationDelay: "calc(var(--ct-dur-step) * 2)" }} onClick={onDropKept}>
                <Ico name="tick" /><span>{x.leave}<small>{saved ? sayValues(item, saved, t) : t.notYet}</small></span>
              </button>
            )}
          </>
        )}
        {steps && (
          <div className="cki-steps" key={`${mode}${why}`} ref={stepsBox}>
            {item.boxes.map((b, i) => {
              const label = cap(unit(i))
              const english = b.label.toLowerCase() === label.toLowerCase() ? null : b.label
              const holds = holdsOf(item, b, t)
              return (
                <div key={i}>
                  <div className="cki-st" data-on={pad?.box === i || undefined}>
                    <b>{label}{(english || holds) && <small>{[english, holds].filter(Boolean).join(" · ")}</small>}</b>
                    <Hold label={`${x.less}, ${unit(i)}`} icon="minus" onStep={() => step(i, -1)} />
                    <button
                      type="button"
                      className="cki-num"
                      data-zero={!typed[i] || undefined}
                      data-long={sayTyped(now.typed[i], now.frac[i]).length > 3 || undefined}
                      ref={(el) => {
                        nums.current[i] = el
                      }}
                      aria-label={`${label}: ${sayTyped(now.typed[i], now.frac[i])}. ${x.tapToType}`}
                      onClick={() => openPad(i)}
                    >
                      <span>{sayTyped(now.typed[i], now.frac[i])}</span>
                    </button>
                    <Hold label={`${x.more}, ${unit(i)}`} icon="plus" onStep={() => step(i, 1)} />
                  </div>
                  {b.quarters && (
                    <div className="cki-fr" role="group" aria-label={`${label}: ${x.openOne}`}>
                      <span>{x.openOne}</span>
                      {FRACTIONS.map((f) => (
                        <button key={f.v} type="button" aria-pressed={now.frac[i] === f.v} onClick={() => pickFrac(i, f.v)}>{f.label}</button>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
        {error && <p className="cki-err" role="alert">{error}</p>}
        {steps && adding && something && <p className="cki-say mid" role="status">{x.nowIs}<b>{sayValues(item, total, t)}</b></p>}
        {mode === "entry" && (
          <div className="cki-two">
            <button type="button" data-arm={noneAsk.state === "off" ? undefined : noneAsk.state} onClick={none}>{noneAsk.state === "off" ? t.noneBtn : t.noneAgain}</button>
            <button type="button" onClick={() => leave("skip")}>{t.skip}</button>
          </div>
        )}
      </div>
      <div className="cki-fb">
        {mode === "choice" ? (
          <button type="button" className="n" onClick={onNext}><b>{nextName ? x.next + nextName : x.checkSend}</b></button>
        ) : mode === "change" && !why ? (
          <button type="button" className="n" disabled>{x.tapWhy}</button>
        ) : (
          <button type="button" className="n" data-arm={bigAsk.state === "off" ? undefined : bigAsk.state} onClick={() => save()}>
            {mode === "change" ? t.saveChange : adding ? x.addNext : last ? t.saveLast : t.save}
          </button>
        )}
      </div>
      {pad && (
        <Pad
          t={t}
          x={x}
          label={cap(unit(pad.box))}
          value={sayTyped(now.typed[pad.box], now.frac[pad.box])}
          next={pad.box + 1 < item.boxes.length ? unit(pad.box + 1) : null}
          onKey={press}
          onNext={() => openPad(pad.box + 1)}
          onClose={() => setPad(null)}
        />
      )}
      {ask && (
        <>
          <div className="cki-dim" />
          <div className="cki-sheet" role="alertdialog" aria-label={something ? t.unsaved(sayValues(item, typed, t)) : t.unsavedPlain}>
            <p>{something ? t.unsaved(sayValues(item, typed, t)) : t.unsavedPlain}</p>
            <button type="button" className="cki-big" data-wait={leaveAsk.state === "wait" || undefined} onClick={() => answer(() => save(ask === "skip" ? undefined : ask))}>{t.saveIt}</button>
            <button type="button" className="cki-big q" data-wait={leaveAsk.state === "wait" || undefined} onClick={() => answer(() => onLeave(ask))}>{t.throwAway}</button>
          </div>
        </>
      )}
    </>
  )
}

/** − or +: a tap is one, holding it runs. */
function Hold({ icon, label, onStep }: { icon: "plus" | "minus"; label: string; onStep: () => void }) {
  const timer = useRef<number | null>(null)
  const ran = useRef(false)
  const latest = useRef(onStep)
  useEffect(() => {
    latest.current = onStep
  })
  const stop = () => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
  }
  useEffect(() => stop, [])
  return (
    <button
      type="button"
      className="cki-rb"
      aria-label={label}
      onPointerDown={() => {
        ran.current = false
        stop()
        const run = () => {
          ran.current = true
          latest.current()
          timer.current = window.setTimeout(run, 95)
        }
        timer.current = window.setTimeout(run, 420)
      }}
      onPointerUp={stop}
      onPointerLeave={stop}
      onPointerCancel={stop}
      onContextMenu={(e) => e.preventDefault()}
      onClick={() => {
        stop()
        // The tap that ends a hold is not one more.
        if (!ran.current) onStep()
        ran.current = false
      }}
    >
      <Ico name={icon} />
    </button>
  )
}

/** The number pad: the app's own, so no keyboard slides up over the boxes. */
function Pad({ t, x, label, value, next, onKey, onNext, onClose }: {
  t: CountText
  x: CrewText
  label: string
  value: string
  /** The next box of the item, for "Next: heads". */
  next: string | null
  onKey: (k: string) => void
  onNext: () => void
  onClose: () => void
}) {
  return (
    <>
      <button type="button" className="cki-tapout" aria-label={x.closePad} onClick={onClose} />
      <div className="cki-pads" role="dialog" aria-label={label}>
        <div className="cki-padh">
          <b key={label}>{label}</b>
          <output aria-live="polite">{value}</output>
          <button type="button" aria-label={t.del} onClick={() => onKey("del")}><Ico name="del" /></button>
        </div>
        <div className="cki-keys">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((k) => (
            <button key={k} type="button" onClick={() => onKey(k)}>{k}</button>
          ))}
          <button type="button" className="t" aria-label={x.point} onClick={() => onKey(".")}>.</button>
          <button type="button" onClick={() => onKey("0")}>0</button>
          <button type="button" className="ok" onClick={next ? onNext : onClose}>{next ? x.next + next : t.doneBtn}</button>
        </div>
      </div>
    </>
  )
}
