"use client"

import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import type { ChangeWhy } from "@/lib/inventory/count-changes"
import { useConfirm } from "@/components/count-flow/confirm"
import { BIG_NUMBER, addValues, holdsOf, nameOf, sameValues, sayNumber, unitOf } from "@/components/count-flow/numbers"
import type { CountText } from "@/components/count-flow/text"
import type { Kept } from "./count-sync"
import { Hold, Keypad, MOST, Moved, pressKey, useKeys } from "./keypad"
import { useLeave, type Leave, type LeaveRef } from "./leave"
import { buzz, glide, growFrom, shake } from "./motion"
import { Ico } from "./parts"
import { ItemPic, Shelf } from "./unit-art"
import { sayValues, type CrewText } from "./words"

/**
 * One item: its picture, the shelf filling up as it is entered, a row per box
 * with − and +, and the number pad always under it. Save answers at once and
 * the next item slides in; the sending happens behind (`count-sync.ts`).
 *
 * - `entry`: entering it, or entering it over;
 * - `choice`: it is already entered, so first say what the person means;
 * - `more`: "I found more": only the extra is asked for, and added;
 * - `change`: it is on an inventory that was already sent.
 */
type Mode = "entry" | "choice" | "more" | "change"

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function ItemScreen({
  t, x, item, place, saved, kept, before, sent, nextName, leaveRef, photoFrom, onSave, onChange, onNext, onPutBack, onDropKept, onLeave,
}: {
  t: CountText
  x: CrewText
  item: CrewCountItem
  place: string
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
  leaveRef: LeaveRef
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
  const [start, setStart] = useState<number[]>(() => item.boxes.map(() => 0))
  const [typed, setTyped] = useState(start)
  /** The box the pad writes in, and how its next key lands. */
  const [pad, setPad] = useState<{ box: number; fresh: boolean; point: string | null }>({ box: 0, fresh: true, point: null })
  const [error, setError] = useState("")
  const noneAsk = useConfirm()
  const bigAsk = useConfirm()
  const heading = useRef<HTMLHeadingElement>(null)
  const pic = useRef<HTMLSpanElement>(null)
  const steps = useRef<HTMLDivElement>(null)

  useEffect(() => heading.current?.focus({ preventScroll: true }), [])
  useLayoutEffect(() => growFrom(pic.current, photoFrom), [photoFrom])

  // Asked why, or how, first: the boxes open lower down, under the pad on a small phone.
  useLayoutEffect(() => {
    if (mode !== "entry") steps.current?.firstElementChild?.scrollIntoView?.({ block: "nearest" })
  }, [mode, why])

  const adding = mode === "more" || (mode === "change" && why === "more")
  const total = adding ? addValues(saved, typed) : typed
  const something = typed.some((v) => v > 0)
  const entering = mode === "entry" || mode === "more" || (mode === "change" && why !== null)
  const name = nameOf(item, t)
  const unit = (i: number, n = 2) => unitOf(item, item.boxes[i].label, n, t).toLowerCase()
  const lastBox = pad.box >= item.boxes.length - 1

  const quiet = () => {
    setError("")
    noneAsk.off()
    bigAsk.off()
  }
  const begin = (m: Mode, from: number[] | null, reason: ChangeWhy | null = null) => {
    const base = item.boxes.map((_, i) => from?.[i] ?? 0)
    setStart(base)
    // A number the server turned down is still theirs: it opens in the boxes when it is to replace what is there.
    setTyped(kept && (m === "entry" || reason === "wrong") ? kept.values : base)
    setPad({ box: 0, fresh: true, point: null })
    setMode(m)
    setWhy(reason)
    quiet()
  }
  const put = (box: number, n: number) => {
    quiet()
    buzz(6)
    setTyped((w) => w.map((v, i) => (i === box ? n : v)))
  }
  const step = (box: number, d: number) => {
    setPad({ box, fresh: true, point: null })
    const n = Math.min(MOST, Math.max(0, (typed[box] ?? 0) + d))
    if (n !== typed[box]) put(box, n)
  }
  const goBox = (box: number) => {
    setPad({ box, fresh: true, point: null })
    const row = steps.current?.children[box]
    row?.scrollIntoView?.({ block: "nearest" })
    glide(row?.querySelector(".cki-num"), [{ transform: "scale(1.18)" }, { transform: "none" }], 260)
  }
  const press = (key: string) => {
    const next = pressKey({ n: typed[pad.box] ?? 0, fresh: pad.fresh, point: pad.point }, key)
    setPad({ box: pad.box, fresh: next.fresh, point: next.point })
    put(pad.box, next.n)
  }
  const complain = (say: string) => {
    setError(say)
    shake(steps.current)
  }

  const save = (then?: Leave) => {
    // An untouched screen is not zero: that is what "None left" is for.
    if (!something && !(mode === "change" && why === "wrong")) return complain(adding ? t.needMore : t.needNumber)
    if (mode === "change" && sameValues(total, saved)) return complain(t.sameAsSent)
    const big = typed.findIndex((v) => v >= BIG_NUMBER)
    if (big >= 0 && !bigAsk.ok()) return complain(t.bigNumber(`${sayNumber(typed[big])} ${unit(big, typed[big])}`))
    if (mode === "change" && why) return onChange(total, why)
    onSave(total, then)
  }
  /** "None left" over a number that is already there takes a second tap. */
  const none = () => {
    if ((something || (saved ?? []).some((v) => v > 0)) && !noneAsk.ok()) return
    onSave(item.boxes.map(() => 0))
  }
  const { leave, asking, sheet } = useLeave({
    t, leaveRef, onLeave,
    dirty: mode !== "choice" && !sameValues(typed, start),
    typed: something ? sayValues(item, typed, t) : "",
    onSave: (to) => save(to === "skip" ? undefined : to),
  })
  const onOk = () => (lastBox ? save() : goBox(pad.box + 1))

  useKeys(!asking, (key) => {
    if (key === "ok") return entering ? onOk() : mode === "choice" ? onNext() : undefined
    if (!entering) return
    if (key === "up") return goBox(Math.max(0, pad.box - 1))
    if (key === "down") return goBox(Math.min(item.boxes.length - 1, pad.box + 1))
    press(key)
  })

  const asSent = item.changed ? (item.sent ?? null) : saved
  const moved = kept?.why === "moved"
  const shown = mode === "choice" || (mode === "change" && !why) ? (saved ?? []) : total
  const holds = item.boxes.map((b) => holdsOf(item, b, t)).filter(Boolean).join(", ")

  return (
    <>
      <div className="cki-itw">
        <div className="cki-it" data-pad={entering || undefined}>
          <div className="cki-hero">
            <ItemPic item={item} big picRef={pic} />
            <div>
              <h1 ref={heading} tabIndex={-1} className="cki-disp">{name.main}</h1>
              {name.sub && <i lang="en">{name.sub}</i>}
              <p>{adding ? t.howManyMore : holds ? `${place}. ${holds}` : place}</p>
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
          {entering && (
            <div className="cki-steps" key={`${mode}${why}`} ref={steps} onMouseDown={(e) => e.preventDefault()}>
              {item.boxes.map((_, i) => {
                const label = cap(unit(i))
                // While a "." is being typed it is shown as typed: "1." and "1.2", not 1 and 1.2 of a sudden.
                const say = pad.box === i && pad.point !== null ? `${Math.floor(typed[i] ?? 0)}.${pad.point}` : sayNumber(typed[i] ?? 0)
                return (
                  <div key={i} className="cki-st" data-on={pad.box === i || undefined}>
                    <b>{label}</b>
                    <Hold label={`${x.less}, ${unit(i)}`} icon="minus" onStep={() => step(i, -1)} />
                    <button
                      type="button" className="cki-num" data-zero={!typed[i] || undefined} data-long={say.length > 3 || undefined}
                      aria-label={`${label}: ${say}. ${x.tapToType}`} aria-pressed={pad.box === i} onClick={() => goBox(i)}
                    >
                      <Moved n={typed[i] ?? 0} say={say} />
                    </button>
                    <Hold label={`${x.more}, ${unit(i)}`} icon="plus" onStep={() => step(i, 1)} />
                  </div>
                )
              })}
            </div>
          )}
          {entering && adding && something && <p className="cki-say mid" role="status">{x.nowIs}<b>{sayValues(item, total, t)}</b></p>}
        </div>
      </div>
      {error && <p className="cki-err over" role="alert">{error}</p>}
      {entering ? (
        <Keypad
          t={t} x={x}
          ok={!lastBox ? x.next + unit(pad.box + 1) : mode === "change" ? t.saveChange : adding ? x.addIt : t.save}
          half={item.boxes[pad.box]?.quarters ?? false}
          halves={item.boxes.some((b) => b.quarters)}
          {...(bigAsk.state === "off" ? {} : { ask: bigAsk.state })}
          {...(mode === "entry" ? { none: noneAsk.state } : {})}
          onKey={press} onOk={onOk} onNone={none} onSkip={() => leave("skip")}
        />
      ) : (
        <div className="cki-fb">
          {mode === "choice" ? (
            <button type="button" className="n" onClick={onNext}><b>{nextName ? x.next + nextName : x.checkSend}</b></button>
          ) : (
            <button type="button" className="n" disabled>{x.tapWhy}</button>
          )}
        </div>
      )}
      {sheet}
    </>
  )
}
