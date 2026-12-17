"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import type { CrewCountView } from "@/lib/checks/count-view"
import type { CountWeekPick, CountWeekView } from "@/lib/inventory/count-week"
import { pickedWeek, requestIdFor, type CountApi } from "./api"
import { sayDay, sayRefusal, type CountText as Tx } from "./text"
import type { Typed } from "./boxes"
import { nameOf, savedOf, summary } from "./numbers"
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
export { cleanTyped, parseTyped, sayQuarters, splitQuarters, unitWord } from "./numbers"
export type { CountApi } from "./api"

/** How long after a screen changes a tap is ignored: a second tap meant for the old screen's button. */
export const SETTLE_MS = 400

/**
 * Whether a tap is one to ignore: a real one (not a test's or a script's
 * synthetic click), on these screens, within `SETTLE_MS` of the screen
 * changing. A double tap on "Add it" used to land on the next item's Save.
 */
export function tapTooSoon(e: { isTrusted: boolean; target: EventTarget | null }, changedAt: number, now: number): boolean {
  if (!e.isTrusted || now - changedAt >= SETTLE_MS) return false
  return e.target instanceof Element && Boolean(e.target.closest(".ckn"))
}

type Screen =
  | { kind: "list" }
  | { kind: "item"; idx: number; from: "list" | "review"; rev?: number; flash?: string; keep?: Typed }
  | { kind: "find"; back: Screen }
  | { kind: "review"; auto?: boolean }
  | { kind: "done" }
  | { kind: "changed"; idx: number; was: number[] | null; now: number[] }

export function CountFlow({
  t,
  firstName,
  initial,
  api,
  doneExtra,
  emptyExtra,
  onSignedOut,
  startAtReview = false,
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
  /** Open on the last step, the review before sending, when an inventory is already open: the owner's "Finish it". */
  startAtReview?: boolean
}) {
  const [items, setItems] = useState(initial.items)
  const [saved, setSaved] = useState<Record<string, number[]>>(() => savedOf(initial))
  const [countId, setCountId] = useState<string | null>(initial.countId)
  const [screen, setScreen] = useState<Screen>(startAtReview && initial.countId ? { kind: "review" } : { kind: "list" })
  const [notice, setNotice] = useState("")
  const [weekDone, setWeekDone] = useState(initial.weekDone ?? null)
  // Which week this count is for, said before the first item. `pick` is the
  // counter's choice while no count is open yet; it travels with the save
  // that opens one. Once a count is open the server's filing is the answer.
  const [pick, setPick] = useState<CountWeekPick | null>(null)
  const [week, setWeek] = useState<CountWeekView | null>(initial.week ?? null)
  const [weekBusy, setWeekBusy] = useState(false)
  const [weekError, setWeekError] = useState("")
  // The room whose tab is open, and the item the person was last on: the
  // list comes back to both.
  const [room, setRoom] = useState(() => (initial.items.find((i) => !i.values) ?? initial.items[0])?.area ?? "")
  const [lastId, setLastId] = useState<string | null>(null)
  const held = useRef(initial.countId)
  const undoAttempt = useRef<{ what: string; id: string } | null>(null)
  // Undo, for this sitting: what each item held before this phone last saved
  // it (null: not counted), and the save the "Saved" bar is about.
  const [before, setBefore] = useState<Record<string, number[] | null>>({})
  const [lastSave, setLastSave] = useState<{ id: string; values: number[] } | null>(null)
  const [undoing, setUndoing] = useState(false)
  const [undoError, setUndoError] = useState("")
  // Changing an item on the week's count after it was sent.
  const [fixing, setFixing] = useState(false)
  const [fixBusy, setFixBusy] = useState(false)
  const [fixError, setFixError] = useState("")
  const [fixed, setFixed] = useState<string[]>([])

  // One place for every screen: a tap that arrives just after the screen
  // changed was aimed at the screen before, and is dropped before any button
  // hears it.
  const screenKey = `${screen.kind}:${"idx" in screen ? screen.idx : ""}:${"rev" in screen ? screen.rev : ""}:${fixing}:${Boolean(weekDone)}`
  const changedAt = useRef(0)
  useEffect(() => {
    changedAt.current = performance.now()
  }, [screenKey])
  useEffect(() => {
    const drop = (e: MouseEvent) => {
      if (!tapTooSoon(e, changedAt.current, performance.now())) return
      e.stopPropagation()
      e.preventDefault()
    }
    document.addEventListener("click", drop, true)
    return () => document.removeEventListener("click", drop, true)
  }, [])

  /** What the server holds becomes what this phone shows. */
  const take = (v: CrewCountView) => {
    // The count this phone was saving into is gone and nothing else is open:
    // it was sent from somewhere else.
    if (held.current && v.countId !== held.current) {
      setNotice(t.closed)
      setBefore({})
      setLastSave(null)
    }
    held.current = v.countId
    setWeekDone(v.weekDone ?? null)
    setWeek(v.countId ? (v.week ?? null) : pickedWeek(v.week, pick))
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
  const open = (idx: number, from: "list" | "review" = "list", flash = "", keep?: Typed) => {
    const item = items[idx]
    if (!item) return
    setRoom(item.area)
    setLastId(item.id)
    // A new `rev` opens the item afresh even when it is the one on screen.
    setScreen((was) => ({ kind: "item", idx, from, flash, ...(keep ? { keep } : {}), rev: (was.kind === "item" ? (was.rev ?? 0) : 0) + 1 }))
  }

  // The save that opens a count carries the week picked on the banner.
  const flowApi: CountApi = { ...api, save: (input) => api.save(input.countId || !pick ? input : { ...input, week: pick }) }

  /** "No, this is for this week", and back. */
  const switchWeek = async (to: CountWeekPick) => {
    setWeekError("")
    if (!countId) {
      setPick(to)
      setWeek((w) => pickedWeek(w, to))
      return
    }
    if (!api.setWeek) return
    setWeekBusy(true)
    try {
      const r = await api.setWeek(countId, to)
      if (r.ok) return setWeek(r.week)
      if (r.signedOut) return onSignedOut()
      setWeekError(sayRefusal(t, r.error))
      if (r.closed || r.weekDone) void refresh()
    } catch {
      setWeekError(t.offline)
    } finally {
      setWeekBusy(false)
    }
  }
  const weekBanner = week && (
    <div className={`ckn__week${week.late ? " ckn__week--late" : ""}`}>
      {/* Only the words are a live region: a button inside one is read out again on every change around it. */}
      <div role="status">
        <p className="ckn__weekfor">{t.weekFor(sayDay(t, week.endDay, week.endDay))}</p>
        {week.late && <p>{t.weekLate}</p>}
      </div>
      {week.switchTo && (countId === null || api.setWeek) && (
        <button type="button" className="ckc__btn ckc__btn--ghost" disabled={weekBusy} onClick={() => void switchWeek(week.switchTo!.week)}>
          {weekBusy ? t.checking : week.switchTo.week === "current" ? t.weekThis : t.weekLast(sayDay(t, week.switchTo.endDay, week.switchTo.endDay))}
        </button>
      )}
      {weekError && <div className="ckc__err" role="alert">{weekError}</div>}
    </div>
  )

  /**
   * Puts an item back to what it held before this phone's last save of it,
   * "not counted" included, then opens it. The save names what it replaces,
   * so it cannot undo over a number someone else has put there since.
   */
  const undo = async (id: string) => {
    const idx = items.findIndex((i) => i.id === id)
    const now = saved[id]
    if (idx < 0 || !now || !(id in before) || !countId || undoing) return
    const back = before[id]
    const from = screen.kind === "item" ? screen.from : "list"
    setUndoing(true)
    setUndoError("")
    try {
      undoAttempt.current = requestIdFor(undoAttempt.current, JSON.stringify([id, back, now]))
      const r = await api.save({ countId, countItemId: id, values: back, was: now, requestId: undoAttempt.current.id })
      // Answered: the next Undo is a new tap, even of the same numbers.
      undoAttempt.current = null
      if (r.ok) {
        setSaved((s) => {
          const { [id]: _gone, ...rest } = s
          return back ? { ...rest, [id]: back } : rest
        })
        setBefore(({ [id]: _gone, ...rest }) => rest)
        setLastSave(null)
        return open(idx, from)
      }
      if (r.signedOut) return onSignedOut()
      if (r.moved) {
        setBefore(({ [id]: _gone, ...rest }) => rest)
        setLastSave(null)
        await refresh()
        return open(idx, from, t.moved)
      }
      if (r.closed || r.weekDone) return toList()
      setUndoError(sayRefusal(t, r.error))
    } catch {
      setUndoError(t.offline)
    } finally {
      setUndoing(false)
    }
  }
  const savedBar = (hideFor?: string) => {
    const item = lastSave && lastSave.id !== hideFor ? items.find((i) => i.id === lastSave.id) : null
    if (!lastSave || !item) return null
    return (
      <div className="ckn__savedbar" role="status">
        <p>
          <b>{t.saved}</b> {nameOf(item, t).main}: {summary(item, lastSave.values, t)}
          {undoError && <span className="ckn__savederr">{undoError}</span>}
        </p>
        <button type="button" disabled={undoing} onClick={() => void undo(item.id)}>{t.undo}</button>
      </div>
    )
  }

  /** "Change an item": what the sent count holds is read fresh, then its list opens. */
  const startFixing = async () => {
    setFixBusy(true)
    setFixError("")
    try {
      const v = await api.refresh()
      if (v === "signed-out") return onSignedOut()
      if (!v) return setFixError(t.offline)
      held.current = null
      take(v)
      // Sent after its week turned over (counted Sunday night, sent Monday
      // morning): it is last week's, and a new week's count is open. Say so.
      if (!v.weekDone?.countId) return setFixError(t.refusals.changeClosed)
      setNotice("")
      // The whole list from its first room: there is no "next to count" here.
      setRoom(v.items[0]?.area ?? "")
      setLastId(null)
      setFixing(true)
      setScreen({ kind: "list" })
    } catch {
      setFixError(t.offline)
    } finally {
      setFixBusy(false)
    }
  }
  const changeButton = api.change && (
    <div className="ckn__after">
      <p className="ckc__dim">{t.changeHelp}</p>
      {fixError && <div className="ckc__err" role="alert">{fixError}</div>}
      <button type="button" className="ckc__btn ckc__btn--ghost" disabled={fixBusy} onClick={() => void startFixing()}>
        {fixBusy ? t.checking : t.changeItem}
      </button>
    </div>
  )
  const sent = fixing && weekDone?.countId ? { countId: weekDone.countId, day: sayDay(t, weekDone.date, weekDone.day) } : null

  const doneCount = items.filter((i) => saved[i.id]).length

  /** The next item not yet counted after this one; the list when there is none. */
  const next = (from: number, justSaved?: string) => {
    for (let i = from + 1; i < items.length; i++) {
      if (!saved[items[i].id] && items[i].id !== justSaved) return open(i)
    }
    // Every item done: send it, no extra tap. Crew who reached the end were
    // left on a list of ticks with "Finish inventory" still to press, and on
    // 2026-12-06 every store stopped there. A refusal stays on the review,
    // with its reason and the Send button.
    if (!sent && items.every((i) => saved[i.id] || i.id === justSaved)) {
      setScreen({ kind: "review", auto: true })
      return
    }
    toList()
  }

  if (sent && screen.kind === "changed" && items[screen.idx]) {
    const item = items[screen.idx]
    return (
      <div className="ckn__done ckn-rise">
        <span className="ckn__tick" aria-hidden="true">✓</span>
        <h1>{t.changed}</h1>
        <div className="ckn__change" role="status">
          <b>{nameOf(item, t).main}</b>
          <s>{screen.was ? summary(item, screen.was, t) : t.notYet}</s>
          <strong>{summary(item, screen.now, t)}</strong>
        </div>
        <div className="ckn__after">
          <button type="button" className="ckc__btn" onClick={() => setFixing(false)}>{t.doneBtn}</button>
          <button type="button" className="ckc__btn ckc__btn--ghost" onClick={() => setScreen({ kind: "list" })}>{t.changeAnother}</button>
        </div>
      </div>
    )
  }
  if (screen.kind === "done" && !sent) {
    return (
      <div className="ckn__done ckn-rise">
        <span className="ckn__tick" aria-hidden="true">✓</span>
        <h1>{t.done}</h1>
        <p className="ckc__dim">{doneExtra ? t.doneOwner : t.doneSub}</p>
        {doneExtra}
        {changeButton}
      </div>
    )
  }
  // One count a week: with this week's in, there is nothing to count.
  if (weekDone && !sent) {
    return (
      <div className="ckn__done ckn-rise">
        <span className="ckn__tick" aria-hidden="true">✓</span>
        <h1>{t.weekDone}</h1>
        <p className="ckc__dim">{weekDone.by ? t.weekDoneBy(weekDone.by, sayDay(t, weekDone.date, weekDone.day)) : t.weekDoneOn(sayDay(t, weekDone.date, weekDone.day))}</p>
        <p className="ckc__dim">{t.weekNext}</p>
        {doneExtra}
        {changeButton}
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
        key={`${item.id}:${screen.rev ?? 0}`}
        t={t}
        api={flowApi}
        countId={countId}
        item={item}
        prevName={idx > 0 ? nameOf(items[idx - 1], t).main : null}
        position={`${idx + 1} / ${items.length}`}
        last={idx === items.length - 1}
        initial={saved[item.id] ?? null}
        banner={sent ? null : savedBar(item.id)}
        flash={screen.flash}
        moved={Boolean(screen.flash) && screen.flash === t.moved}
        keep={screen.keep}
        {...(sent
          ? {
              sent,
              onChanged: (was: number[] | null, now: number[]) => {
                setSaved((s) => ({ ...s, [item.id]: now }))
                setFixed((f) => [...f, item.id])
                setScreen({ kind: "changed", idx, was, now })
              },
            }
          : {})}
        {...(item.id in before && saved[item.id] ? { before: before[item.id], onPutBack: () => void undo(item.id) } : {})}
        onMoved={(typed) => {
          // What is there now is shown, and the number just typed is kept: on
          // a sent inventory in the boxes, beside what was sent and what it
          // has now; before sending, beside the choice (add to theirs, or
          // replace it) and in the boxes once she has chosen.
          void refresh().then(() => open(idx, from, t.moved, typed))
        }}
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
        onSaved={(values, id, then) => {
          setNotice("")
          setUndoError("")
          setBefore((b) => ({ ...b, [item.id]: saved[item.id] ?? null }))
          setLastSave({ id: item.id, values })
          setSaved((s) => ({ ...s, [item.id]: values }))
          held.current = id
          setCountId(id)
          // Saved on the way somewhere: carry on there.
          if (then === "find") return setScreen({ kind: "find", back: screen })
          if (then === "prev") return open(idx - 1, from)
          if (then === "list" || from === "review") return back()
          next(idx, item.id)
        }}
        onSkip={() => (from === "review" ? toReview() : next(idx))}
      />
    )
  }
  if (screen.kind === "review") {
    return (
      <Review
        key={screen.auto ? "auto" : "review"}
        t={t}
        autoSend={screen.auto}
        api={flowApi}
        countId={countId}
        items={items}
        saved={saved}
        onOpen={(idx) => open(idx, "review")}
        onBack={toList}
        onSignedOut={onSignedOut}
        onClosed={() => {
          setNotice(t.closed)
          held.current = null
          toList()
        }}
        onDone={() => {
          held.current = null
          setLastSave(null)
          setBefore({})
          setScreen({ kind: "done" })
        }}
      />
    )
  }
  if (sent) {
    return (
      <List
        t={t}
        intro={
          <>
            <h1>{t.whichItem}</h1>
            <p className="ckc__dim">{t.whichItemSub}</p>
          </>
        }
        notice={notice}
        items={items}
        saved={saved}
        room={room}
        lastId={lastId}
        tagFor={(item) => (item.changed || fixed.includes(item.id) ? t.changedTag : undefined)}
        onRoom={setRoom}
        onOpen={(idx) => open(idx)}
        onFind={() => setScreen({ kind: "find", back: { kind: "list" } })}
        foot={
          <div className="ckc__foot ckn__foot">
            <button type="button" className="ckc__btn" onClick={() => setFixing(false)}>{t.doneBtn}</button>
          </div>
        }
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
          {weekBanner}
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
      banner={savedBar()}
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
