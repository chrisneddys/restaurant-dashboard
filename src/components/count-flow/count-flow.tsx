"use client"

import { useRef, useState, type ReactNode } from "react"
import type { CrewCountView } from "@/lib/checks/count-view"
import type { CountApi } from "./api"
import type { CountText as Tx } from "./text"
import { savedOf } from "./numbers"
import { ItemScreen } from "./item-screen"
import { Find } from "./find"
import { List } from "./list"
import { Review } from "./review"


/**
 * The inventory count, one item per screen: the list with a picture per item,
 * the item with a box per way it is counted (cases, then what is inside, then
 * loose), a review, and "sent". An open tub or tray steps by quarters.
 *
 * It does not know who is counting. The crew page (`/checks/<code>/count`,
 * a PIN pass and fetch) and the owner's Inventory page (a signed-in owner and
 * server actions) each hand it an `api` of three calls, so both count on the
 * same screen and a number means the same thing on both.
 *
 * Every item saves the moment it is entered. Coming back to the list asks the
 * server what is saved, so two people counting one store see each other's
 * work, and a count that was sent from another phone is noticed here.
 */

export { COUNT_TEXT, type CountText, type Lang } from "./text"
export { BIG_NUMBER, cleanTyped, parseTyped, sayQuarters, splitQuarters, unitWord } from "./numbers"
export type { CountApi, CountFinishResult, CountSaveResult } from "./api"

type Screen =
  | { kind: "list" }
  | { kind: "item"; idx: number; from: "list" | "review" }
  | { kind: "find"; back: Screen }
  | { kind: "review" }
  | { kind: "done" }

export function CountFlow({
  t,
  firstName,
  initial,
  api,
  doneExtra,
  emptyExtra,
  onSignedOut,
}: {
  t: Tx
  firstName: string
  initial: CrewCountView
  api: CountApi
  /** Shown under "Count sent": where an owner goes next. */
  doneExtra?: ReactNode
  /** Shown when the count list is empty: an owner's way to set it up. */
  emptyExtra?: ReactNode
  /** The pass or session no longer works; the caller shows its own sign-in. */
  onSignedOut: () => void
}) {
  const [items, setItems] = useState(initial.items)
  const [saved, setSaved] = useState<Record<string, number[]>>(() => savedOf(initial))
  const [countId, setCountId] = useState<string | null>(initial.countId)
  const [screen, setScreen] = useState<Screen>({ kind: "list" })
  const [notice, setNotice] = useState("")
  const [weekDone, setWeekDone] = useState(initial.weekDone ?? null)
  // The room whose tab is open, and the item the person was last on: the
  // list comes back to both.
  const [room, setRoom] = useState(() => (initial.items.find((i) => !i.values) ?? initial.items[0])?.area ?? "")
  const [lastId, setLastId] = useState<string | null>(null)
  const held = useRef(initial.countId)

  /** What the server holds becomes what this phone shows. */
  const take = (v: CrewCountView) => {
    // The count this phone was saving into is gone and nothing else is open:
    // it was sent from somewhere else.
    if (held.current && v.countId !== held.current) setNotice(t.closed)
    held.current = v.countId
    setWeekDone(v.weekDone ?? null)
    setItems(v.items)
    setSaved(savedOf(v))
    setCountId(v.countId)
  }
  const refresh = async () => {
    const v = await api.refresh().catch(() => null)
    if (v === "signed-out") return onSignedOut()
    if (v) take(v)
  }
  const toList = () => {
    setScreen({ kind: "list" })
    void refresh()
  }
  const toReview = () => {
    setScreen({ kind: "review" })
    void refresh()
  }
  const open = (idx: number, from: "list" | "review" = "list") => {
    const item = items[idx]
    if (!item) return
    setRoom(item.area)
    setLastId(item.id)
    setScreen({ kind: "item", idx, from })
  }

  const doneCount = items.filter((i) => saved[i.id]).length

  /** The next item not yet counted after this one; the list when there is none. */
  const next = (from: number, justSaved?: string) => {
    for (let i = from + 1; i < items.length; i++) {
      if (!saved[items[i].id] && items[i].id !== justSaved) return open(i)
    }
    toList()
  }

  if (screen.kind === "done") {
    return (
      <div className="ckn__done ckn-rise">
        <span className="ckn__tick" aria-hidden="true">✓</span>
        <h1>{t.done}</h1>
        <p className="ckc__dim">{doneExtra ? t.doneOwner : t.doneSub}</p>
        {doneExtra}
      </div>
    )
  }
  // One count a week: with this week's in, there is nothing to count.
  if (weekDone) {
    return (
      <div className="ckn__done ckn-rise">
        <span className="ckn__tick" aria-hidden="true">✓</span>
        <h1>{t.weekDone}</h1>
        <p className="ckc__dim">{weekDone.by ? t.weekDoneBy(weekDone.by, weekDone.day) : t.weekDoneOn(weekDone.day)}</p>
        <p className="ckc__dim">{t.weekNext}</p>
        {doneExtra}
      </div>
    )
  }
  if (items.length === 0) {
    return (
      <div className="ckn__done">
        <p className="ckc__dim">{emptyExtra ? t.emptyOwner : t.empty}</p>
        {emptyExtra}
      </div>
    )
  }
  if (screen.kind === "find") {
    return <Find t={t} items={items} saved={saved} onOpen={(idx) => open(idx)} onBack={() => setScreen(screen.back)} />
  }
  if (screen.kind === "item" && items[screen.idx]) {
    const item = items[screen.idx]
    const { idx, from } = screen
    const back = from === "review" ? toReview : toList
    return (
      <ItemScreen
        key={item.id}
        t={t}
        api={api}
        countId={countId}
        item={item}
        prevName={idx > 0 ? items[idx - 1].name : null}
        position={`${idx + 1} / ${items.length}`}
        last={idx === items.length - 1}
        initial={saved[item.id] ?? null}
        onNav={(to) => {
          if (to === "find") return setScreen({ kind: "find", back: screen })
          if (to === "prev") return open(idx - 1, from)
          back()
        }}
        onSignedOut={onSignedOut}
        onClosed={() => {
          setNotice(t.closed)
          held.current = null
          setCountId(null)
          setSaved({})
          toList()
        }}
        onSaved={(values, id) => {
          setNotice("")
          setSaved((s) => ({ ...s, [item.id]: values }))
          held.current = id
          setCountId(id)
          if (from === "review") return toReview()
          next(idx, item.id)
        }}
        onSkip={() => (from === "review" ? toReview() : next(idx))}
      />
    )
  }
  if (screen.kind === "review") {
    return (
      <Review
        t={t}
        api={api}
        countId={countId}
        left={items.length - doneCount}
        missing={items.filter((i) => !saved[i.id]).map((i) => i.name)}
        onBack={toList}
        onSignedOut={onSignedOut}
        onClosed={() => {
          setNotice(t.closed)
          held.current = null
          toList()
        }}
        onDone={() => setScreen({ kind: "done" })}
      />
    )
  }
  return (
    <List
      t={t}
      intro={
        <>
          <h1>{t.title}</h1>
          <p className="ckc__dim">{firstName ? t.hi(firstName) : t.hiOwner}</p>
        </>
      }
      under={
        <>
          <div
            className="ckn__bar"
            role="progressbar"
            aria-label={t.progress(doneCount, items.length)}
            aria-valuemin={0}
            aria-valuemax={items.length}
            aria-valuenow={doneCount}
          >
            <i style={{ transform: `scaleX(${items.length ? doneCount / items.length : 0})` }} />
          </div>
          <span className="ckn__mono">{t.progress(doneCount, items.length)}</span>
        </>
      }
      notice={notice}
      items={items}
      saved={saved}
      room={room}
      lastId={lastId}
      onRoom={setRoom}
      onOpen={(idx) => open(idx)}
      onFind={() => setScreen({ kind: "find", back: { kind: "list" } })}
      keepCounting={doneCount === 0 ? t.start : t.resume}
      foot={
        <div className="ckc__foot ckn__foot">
          <button type="button" className="ckc__btn" disabled={doneCount === 0} onClick={toReview}>
            {t.review}
          </button>
        </div>
      }
    />
  )
}
