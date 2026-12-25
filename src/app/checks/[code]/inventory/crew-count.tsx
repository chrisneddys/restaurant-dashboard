"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import type { CrewCountItem, CrewCountView } from "@/lib/checks/count-view"
import { useConfirm } from "@/components/count-flow/confirm"
import { findItems } from "@/components/count-flow/find"
import { roomsOf } from "@/components/count-flow/list"
import { nameOf } from "@/components/count-flow/numbers"
import { sayDay, sayRefusal, type CountText, type Lang } from "@/components/count-flow/text"
import { CountSync, shownValues, type CrewCountApi, type SyncState } from "./count-sync"
import { ItemScreen, type Leave } from "./item-screen"
import { buzz, glide, slideAway } from "./motion"
import { Back, Banner, Ico, ItemRow, LangSwitch, Ring, type RowState } from "./parts"
import { CREW_TEXT, clock, dayAfter, sayValues, type CrewText } from "./words"

/**
 * The crew phone's inventory after the PIN: the rooms, one item at a time, a
 * last look, sent. The same count and the same rules as the owner's
 * (`CountFlow`), in the crew's own look. Nothing on these screens waits for
 * the network: every tap is answered from this phone, and `CountSync` sends.
 */
type From = "list" | "review" | "pick"
type Screen =
  | { k: "list" }
  | { k: "item"; id: string; rev: number; from: From; dir: "open" | "next" | "back" }
  | { k: "find"; back: Screen }
  | { k: "review" }
  | { k: "pick" }

/** Done items listed on the last look before "Show all". */
const SHORT = 5
/** A second tap meant for the screen before is dropped, on the big buttons only: − and + answer at once. */
const SETTLE_MS = 350

const pictures = new Map<string, HTMLImageElement>()
/** Fetched and held, so the next item's picture is there with it, signal or not. */
function preload(src: string | null | undefined) {
  if (!src || pictures.has(src) || typeof Image === "undefined") return
  const img = new Image()
  img.src = src
  pictures.set(src, img)
}

/** The next item to do after this one: down the list, then from its top; items skipped this round wait for the last look. Pure. */
export function nextItem(items: CrewCountItem[], done: Record<string, number[]>, after: string | null, skipped: readonly string[] = []): CrewCountItem | null {
  const at = items.findIndex((i) => i.id === after)
  const open = (i: CrewCountItem) => i.id !== after && !done[i.id] && !skipped.includes(i.id)
  return items.slice(at + 1).find(open) ?? items.find(open) ?? null
}

export function CrewCount({
  code, storeName, lang, t, firstName, initial, api, onLang, onSignedOut, storeButton,
}: {
  code: string
  storeName: string
  lang: Lang
  t: CountText
  firstName: string
  initial: CrewCountView
  api: CrewCountApi
  onLang: (l: Lang) => void
  onSignedOut: () => void
  /** "Change store", for someone who counts at several. `busy` while this store still has items to send. */
  storeButton?: (busy: boolean) => ReactNode
}) {
  const x: CrewText = CREW_TEXT[lang]
  const [toast, setToast] = useState<{ text: string; n: number } | null>(null)
  const say = (text: string) => setToast((was) => ({ text, n: (was?.n ?? 0) + 1 }))
  useEffect(() => {
    if (!toast) return
    const id = window.setTimeout(() => setToast(null), 2600)
    return () => window.clearTimeout(id)
  }, [toast])

  // The worker lives as long as this screen; what it says goes through the newest words and handlers.
  const [sync] = useState(() => new CountSync(code, initial, api, phoneStore()))
  useEffect(() => sync.listen({ onBack: (n, sent) => say(sent ? x.backSent : x.backItems(n)), onSignedOut }))
  useEffect(() => {
    const on = () => sync.signal(true)
    const off = () => sync.signal(false)
    const seen = () => document.visibilityState === "visible" && sync.refresh()
    window.addEventListener("online", on)
    window.addEventListener("offline", off)
    document.addEventListener("visibilitychange", seen)
    sync.start()
    return () => {
      sync.stop()
      window.removeEventListener("online", on)
      window.removeEventListener("offline", off)
      document.removeEventListener("visibilitychange", seen)
    }
  }, [sync])
  const s = useSyncExternalStore(sync.subscribe, sync.get, sync.get)

  const { items, weekDone, week } = s.view
  const done = useMemo(() => shownValues(s), [s])
  const [screen, setScreen] = useState<Screen>({ k: "list" })
  const [room, setRoom] = useState(() => (items.find((i) => !done[i.id]) ?? items[0])?.area ?? "")
  const [skipped, setSkipped] = useState<string[]>([])
  const [mark, setMark] = useState<string | null>(null)
  const [last, setLast] = useState<string | null>(null)
  const [before, setBefore] = useState<Record<string, number[] | null>>({})
  const [photoFrom, setPhotoFrom] = useState<DOMRect | null>(null)
  const [seenSent, setSeenSent] = useState(0)
  const leaveItem = useRef<((to: Leave) => void) | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const changedAt = useRef(0)

  const sent = Boolean(weekDone) || Boolean(s.sentAt && s.countId)
  const canChange = Boolean(weekDone?.countId)
  const queued = s.finishing && s.offline
  const left = items.filter((i) => !done[i.id])
  const upNext = nextItem(items, done, screen.k === "item" ? screen.id : null, skipped)

  useEffect(() => preload(upNext?.photo), [upNext])
  // Every picture, once the first screen is up: the walk-in has no signal.
  useEffect(() => {
    const id = window.setTimeout(() => items.forEach((i) => preload(i.photo)), 1200)
    return () => window.clearTimeout(id)
  }, [items])

  const rowOf = (i: CrewCountItem): RowState => ({
    values: done[i.id],
    waiting: Boolean(s.pending[i.id]) && s.offline,
    kept: s.kept[i.id],
    ...(sent && i.changed ? { was: i.sent ?? null } : {}),
  })

  // ---------------------------------------------------------------- going places

  useLayoutEffect(() => {
    changedAt.current = performance.now()
  }, [screen])
  const go = setScreen
  const openItem = (id: string, dir: "open" | "next" | "back", from: From, pic: DOMRect | null = null) => {
    const item = items.find((i) => i.id === id)
    if (!item || (sent && !canChange)) return
    if (screen.k === "item") slideAway(stage.current, dir === "back" ? "back" : "next")
    setPhotoFrom(pic)
    setRoom(item.area)
    if (dir === "open") setLast(null)
    go({ k: "item", id, rev: screen.k === "item" ? screen.rev + 1 : 0, from, dir })
  }
  const toList = () => {
    setMark(screen.k === "item" ? screen.id : null)
    setLast(null)
    setSkipped([])
    sync.refresh()
    go({ k: "list" })
  }
  /** `back` lands on the row just left; arriving with the last item done starts at the top, where the notes are. */
  const toReview = (back = false) => {
    setMark(back && screen.k === "item" ? screen.id : null)
    setLast(null)
    setSkipped([])
    sync.refresh()
    go({ k: "review" })
  }
  const goBack = (from: From) => {
    if (from === "review") return toReview(true)
    if (from === "pick") {
      setMark(screen.k === "item" ? screen.id : null)
      return go({ k: "pick" })
    }
    toList()
  }
  const onward = (id: string, skip: readonly string[], from: From) => {
    const n = nextItem(items, done, id, skip)
    if (n) openItem(n.id, "next", from)
    else toReview()
  }

  /** Puts an item back to what it held before this phone last saved it, "not done" included, and opens it. */
  const undo = (id: string) => {
    if (!(id in before)) return
    sync.put(id, before[id])
    setBefore(({ [id]: _gone, ...rest }) => rest)
    setLast(null)
    openItem(id, "back", screen.k === "item" ? screen.from : "list")
  }

  if (items.length === 0) {
    return (
      <div className="cki-scr">
        <div className="cki-top"><span className="cki-disp sm">{t.title}</span><LangSwitch lang={lang} label={t.language} onPick={onLang} /></div>
        <div className="cki-body"><p className="cki-lead">{t.empty}</p>{storeButton?.(false)}</div>
      </div>
    )
  }

  // ---------------------------------------------------------------- banners

  const keptAll = Object.values(s.kept)
  const keptMoved = keptAll.filter((k) => k.why !== "closed").length
  const keptClosed = keptAll.length - keptMoved
  const notes = (
    <>
      {s.offline && !queued && <Banner tone="warn" icon="off">{x.noSignal}</Banner>}
      {queued && <Banner tone="warn" icon="off">{x.noSignalSend}</Banner>}
      {s.closedByOther && <Banner tone="warn" icon="alert" action={<button type="button" onClick={() => sync.dismiss()}>{x.ok}</button>}>{keptClosed ? x.closedKept(keptClosed) : x.closedByOther}</Banner>}
      {keptMoved > 0 && <Banner tone="bad" icon="alert">{x.movedKept(keptMoved)}</Banner>}
      {s.oldWeek && <Banner tone="warn" icon="alert" action={<button type="button" onClick={() => sync.dismiss()}>{x.ok}</button>}>{x.oldWeek(sayDay(t, s.oldWeek, s.oldWeek))}</Banner>}
    </>
  )

  // ---------------------------------------------------------------- screens

  let body: ReactNode
  let enter: "l" | "r" | "u" = "l"

  if (screen.k === "item" && items.some((i) => i.id === screen.id)) {
    const item = items.find((i) => i.id === screen.id)!
    const { from } = screen
    const lastItem = last && last !== item.id ? items.find((i) => i.id === last) : null
    const following = nextItem(items, done, item.id, skipped)
    enter = "r"
    body = (
      <>
        <div className="cki-ith">
          <Back onClick={() => leaveItem.current?.("back")}>{sent ? t.close : from === "review" ? x.check : t.back}</Back>
          <span>{sent ? x.changing : x.of(items.indexOf(item) + 1, items.length)}</span>
          {sent ? <span /> : <button type="button" className="cki-icb" onClick={() => leaveItem.current?.("find")}><Ico name="find" />{t.find}</button>}
        </div>
        <div className="cki-pbar" role="progressbar" aria-label={t.progress(items.length - left.length, items.length)} aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={items.length - left.length}>
          <i style={{ transform: `scaleX(${(items.length - left.length) / items.length})` }} />
        </div>
        {lastItem && done[lastItem.id] && !sent && (
          <div className="cki-last" data-off={s.offline || undefined}>
            <Ico name={s.offline ? "phone" : "tick"} />
            <span role="status">{nameOf(lastItem, t).main}: {sayValues(lastItem, done[lastItem.id], t)}</span>
            <button type="button" onClick={() => undo(lastItem.id)}>{t.undo}</button>
          </div>
        )}
        <div
          className="cki-itw"
          data-dir={screen.dir}
          ref={stage}
          onClickCapture={(e) => {
            if (!e.isTrusted || performance.now() - changedAt.current > SETTLE_MS) return
            if (e.target instanceof Element && e.target.closest(".cki-fb, .cki-two")) {
              e.stopPropagation()
              e.preventDefault()
            }
          }}
        >
          <ItemScreen
            key={`${item.id}:${screen.rev}`}
            t={t}
            x={x}
            item={item}
            room={t.rooms[item.area] ?? item.areaLabel}
            saved={done[item.id] ?? null}
            kept={s.kept[item.id] && { ...s.kept[item.id], error: s.kept[item.id].error && sayRefusal(t, s.kept[item.id].error ?? "") }}
            {...(item.id in before && done[item.id] ? { before: before[item.id] } : {})}
            sent={sent}
            nextName={following ? nameOf(following, t).main : null}
            last={left.length <= 1 && !done[item.id]}
            leaveRef={leaveItem}
            photoFrom={photoFrom}
            onSave={(values, then) => {
              const was = done[item.id] ?? null
              setBefore((b) => ({ ...b, [item.id]: was }))
              sync.put(item.id, values)
              buzz(12)
              if (then === "find") return go({ k: "find", back: { k: "list" } })
              if (then === "back" || (from === "review" && was)) return goBack(from)
              const rest = left.filter((i) => i.id !== item.id)
              // Every item done: it goes by itself. Crew who reached the end were once left with a
              // button still to press, and every store stopped there (2026-12-06).
              if (!rest.length && !was && !Object.keys(s.kept).some((id) => id !== item.id)) sync.finish()
              onward(item.id, skipped, from)
              if (rest.some((i) => !skipped.includes(i.id))) setLast(item.id)
            }}
            onChange={(values, why) => {
              sync.put(item.id, values, why)
              buzz(12)
              say(x.changeSaved)
              goBack(from)
            }}
            onNext={() => onward(item.id, skipped, from)}
            onPutBack={() => undo(item.id)}
            onDropKept={() => {
              sync.dropKept(item.id)
              goBack(from)
            }}
            onLeave={(to) => {
              if (to === "back") return goBack(from)
              if (to === "find") return go({ k: "find", back: screen })
              const skip = [...skipped, item.id]
              setSkipped(skip)
              setLast(null)
              onward(item.id, skip, from)
            }}
          />
        </div>
      </>
    )
  } else if (screen.k === "find") {
    enter = "u"
    body = <FindScreen t={t} x={x} items={items} rowOf={rowOf} onBack={() => go(screen.back)} onOpen={(id, pic) => openItem(id, "open", "list", pic)} />
  } else if (screen.k === "review" && ((s.sentAt && s.sentAt.at !== seenSent) || queued)) {
    enter = "u"
    const endDay = s.sentAt?.endDay ?? week?.endDay
    const opens = endDay ? dayAfter(endDay) : null
    const at = s.sentAt?.at
    const leaveDone = (to: Screen) => {
      if (at) setSeenSent(at)
      setMark(null)
      setRoom(items[0].area)
      go(to)
    }
    body = (
      <>
        <div className="cki-done">
          <Ring n={1} of={1} size={132}><Ico name={queued ? "phone" : "tick"} /></Ring>
          <h1 className="cki-disp">{queued ? x.queuedTitle : t.done}</h1>
          <p className="cki-lead">{queued ? x.queuedSub : x.thanks(firstName)}</p>
          <dl>
            <div><dt>{x.store}</dt><dd>{storeName}</dd></div>
            {at && !queued ? <div><dt>{x.sent}</dt><dd>{clock(at)}</dd></div> : null}
            <div><dt>{x.items}</dt><dd>{x.of(queued ? items.length - left.length : (s.sentAt?.items ?? 0), items.length)}</dd></div>
            {opens && <div><dt>{x.nextInv}</dt><dd>{sent || queued ? sayDay(t, opens, opens) : x.openNow}</dd></div>}
          </dl>
        </div>
        <div className="cki-foot">
          <button type="button" className="cki-big" onClick={() => leaveDone({ k: "list" })}>{t.doneBtn}</button>
          {canChange && !queued && <button type="button" className="cki-big q" onClick={() => leaveDone({ k: "pick" })}>{t.changeItem}</button>}
        </div>
      </>
    )
  } else if (screen.k === "review" && !sent) {
    enter = "r"
    body = (
      <ReviewScreen
        t={t} x={x} lang={lang} onLang={onLang} s={s} notes={notes} items={items} left={left} mark={mark} rowOf={rowOf}
        onBack={toList}
        onOpen={(id, pic) => openItem(id, "open", "review", pic)}
        onSend={() => {
          buzz(20)
          sync.finish()
        }}
      />
    )
  } else if (screen.k === "pick" && sent) {
    enter = "r"
    body = (
      <>
        <div className="cki-top"><Back onClick={toList}>{t.close}</Back><LangSwitch lang={lang} label={t.language} onPick={onLang} /></div>
        <Scroll mark={mark}>
          <h1 className="cki-disp">{t.whichItem}</h1>
          <p className="cki-lead">{x.whichHelp}</p>
          {notes}
          <ul>{items.map((i, n) => <ItemRow key={i.id} t={t} x={x} item={i} row={rowOf(i)} n={n} mark={mark === i.id} onOpen={(pic) => openItem(i.id, "open", "pick", pic)} />)}</ul>
        </Scroll>
      </>
    )
  } else {
    const rooms = roomsOf(items, done)
    const here = rooms.some((r) => r.area === room) ? room : (rooms[0]?.area ?? "")
    const n = left.find((i) => i.area === here) ?? left[0]
    body = (
      <>
        <div className="cki-lh">
          <div className="cki-lh1">
            <h1 className="cki-disp sm">{t.title}</h1>
            <LangSwitch lang={lang} label={t.language} onPick={onLang} />
            <Ring n={items.length - left.length} of={items.length} size={54}><span aria-label={t.progress(items.length - left.length, items.length)}>{items.length - left.length}<i>/{items.length}</i></span></Ring>
          </div>
          <p className="cki-week"><b>{storeName}</b>. {week && !sent && <>{x.weekFor}{sayDay(t, week.endDay, week.endDay)}.{week.late && <> {t.weekLate}</>}</>}</p>
          {week?.switchTo && !sent && (
            <button type="button" className="cki-chip" onClick={() => sync.pickWeek(week.switchTo!.week)}>
              {week.switchTo.week === "current" ? t.weekThis : t.weekLast(sayDay(t, week.switchTo.endDay, week.switchTo.endDay))}
            </button>
          )}
          {s.weekError && <p className="cki-err" role="alert">{sayRefusal(t, s.weekError)}</p>}
          {storeButton?.(Object.keys(s.pending).length > 0)}
          {rooms.length > 1 && <Rooms t={t} x={x} rooms={rooms} here={here} onPick={(area) => { setMark(null); setRoom(area) }} />}
        </div>
        <Scroll mark={mark} at={here}>
          {notes}
          {weekDone && !s.closedByOther && <Banner tone="good" icon="tick">{x.weekIn(weekDone.by, sayDay(t, weekDone.date, weekDone.day))}</Banner>}
          <RoomRows key={here} order={rooms.findIndex((r) => r.area === here)}>
            {items.filter((i) => i.area === here).map((i, k) => (
              <ItemRow key={i.id} t={t} x={x} item={i} row={rowOf(i)} n={k} mark={mark === i.id} onOpen={(pic) => openItem(i.id, "open", "list", pic)} />
            ))}
          </RoomRows>
          {!sent && left.length > 0 && left.length < items.length && <button type="button" className="cki-big q" onClick={() => toReview()}>{x.checkSend}</button>}
        </Scroll>
        <div className="cki-fb">
          <button type="button" className="ms" onClick={() => go({ k: "find", back: { k: "list" } })}><Ico name="find" />{t.find}</button>
          {sent ? (
            <button type="button" className="n" disabled={!canChange} onClick={() => go({ k: "pick" })}>{t.changeItem}</button>
          ) : n ? (
            <button type="button" className="n" onClick={() => openItem(n.id, "open", "list")}><b>{x.next}{nameOf(n, t).main}</b><small>{x.leftInAll(left.length)}</small></button>
          ) : (
            <button type="button" className="n" onClick={() => toReview()}><b>{x.checkSend}</b><small>{x.everyDone}</small></button>
          )}
        </div>
      </>
    )
  }

  return (
    <>
      <div className="cki-scr" key={screen.k === "review" && queued ? "queued" : screen.k} data-in={enter}>{body}</div>
      <div className="cki-toast" data-on={toast ? "" : undefined} role="status" aria-live="polite">{toast?.text}</div>
    </>
  )
}

function phoneStore(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage
  } catch {
    return null
  }
}

/** The part of a screen that scrolls. Coming back from an item lands on its row; `at` changing starts at the top. */
function Scroll({ mark, at, className = "", children }: { mark: string | null; at?: string; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = mark ? box.current?.querySelector("[data-mark]") : null
    if (row) row.scrollIntoView?.({ block: "center" })
    else if (box.current) box.current.scrollTop = 0
    // Only when the screen or the room changes, never as rows update under a finger.
    // `mark` is set in the same tap that changes the screen.
  }, [mark, at])
  return <div className={`cki-body ${className}`} ref={box}>{children}</div>
}

/** A room's rows, coming in from the side its tab is on. */
let lastOrder = 0
function RoomRows({ order, children }: { order: number; children: ReactNode }) {
  const box = useRef<HTMLUListElement>(null)
  useLayoutEffect(() => {
    if (order !== lastOrder) glide(box.current, [{ transform: `translateX(${order > lastOrder ? 44 : -44}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], 220)
    lastOrder = order
  }, [order])
  return <ul ref={box}>{children}</ul>
}

/** A tab per room, with how many are left in it. The white thumb glides to the open one. */
function Rooms({ t, x, rooms, here, onPick }: { t: CountText; x: CrewText; rooms: ReturnType<typeof roomsOf>; here: string; onPick: (area: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const place = () => {
      const on = box.current?.querySelector<HTMLElement>("[aria-pressed=true]")
      const thumb = box.current?.querySelector<HTMLElement>(".th")
      if (!on || !thumb) return
      thumb.style.width = `${on.offsetWidth}px`
      thumb.style.height = `${on.offsetHeight}px`
      thumb.style.transform = `translate(${on.offsetLeft}px, ${on.offsetTop}px)`
    }
    place()
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place)
    if (box.current) watch?.observe(box.current)
    return () => watch?.disconnect()
  })
  return (
    <div className="cki-tabs" data-many={rooms.length > 4 || undefined} role="group" aria-label={t.roomsLabel} ref={box}>
      <span className="th" />
      {rooms.map((r) => {
        const n = r.total - r.done
        return (
          <button key={r.area} type="button" aria-pressed={r.area === here} data-done={n ? undefined : ""} onClick={() => onPick(r.area)}>
            {t.rooms[r.area] ?? r.label}
            <small>{n ? x.left(n) : x.done}</small>
          </button>
        )
      })}
    </div>
  )
}

function FindScreen({ t, x, items, rowOf, onBack, onOpen }: {
  t: CountText
  x: CrewText
  items: CrewCountItem[]
  rowOf: (i: CrewCountItem) => RowState
  onBack: () => void
  onOpen: (id: string, pic: DOMRect | null) => void
}) {
  const [typed, setTyped] = useState("")
  const hits = findItems(items, typed)
  return (
    <>
      <div className="cki-ith"><Back onClick={onBack}>{t.close}</Back><span>{t.findTitle}</span><span /></div>
      <div className="cki-find">
        <input
          type="search" autoFocus autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search"
          aria-label={t.findTitle} placeholder={t.findBox} value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && onBack()}
        />
      </div>
      <div className="cki-body" aria-live="polite">
        {!typed.trim() ? <p className="cki-lead">{x.findHint}</p> : hits.length === 0 ? <p className="cki-lead">{t.findNone}</p> : (
          <ul>{hits.map(({ item }, n) => <ItemRow key={item.id} t={t} x={x} item={item} row={rowOf(item)} n={n} onOpen={(pic) => onOpen(item.id, pic)} />)}</ul>
        )}
      </div>
    </>
  )
}

/** The last look: what is missing, then what is done, and Send always in reach. Sending with items missing takes a second tap. */
function ReviewScreen({ t, x, lang, onLang, s, notes, items, left, mark, rowOf, onBack, onOpen, onSend }: {
  t: CountText
  x: CrewText
  lang: Lang
  onLang: (l: Lang) => void
  s: SyncState
  notes: ReactNode
  items: CrewCountItem[]
  left: CrewCountItem[]
  mark: string | null
  rowOf: (i: CrewCountItem) => RowState
  onBack: () => void
  onOpen: (id: string, pic: DOMRect | null) => void
  onSend: () => void
}) {
  const anyway = useConfirm()
  const missing = left.map((i) => i.id)
  const done = items.filter((i) => !missing.includes(i.id))
  const [all, setAll] = useState(() => done.findIndex((i) => i.id === mark) >= SHORT)
  const shown = all ? done : done.slice(0, SHORT)
  const row = (i: CrewCountItem, n: number) => <ItemRow key={i.id} t={t} x={x} item={i} row={rowOf(i)} n={n} mark={mark === i.id} onOpen={(pic) => onOpen(i.id, pic)} />
  return (
    <>
      <div className="cki-ith"><Back onClick={onBack}>{t.back}</Back><span /><LangSwitch lang={lang} label={t.language} onPick={onLang} /></div>
      <Scroll mark={mark} className={left.length ? "two" : "one"}>
        <h1 className="cki-disp">{t.checkTitle}</h1>
        {notes}
        {s.finishError && <Banner tone="bad" icon="alert">{sayRefusal(t, s.finishError)}</Banner>}
        {left.length > 0 ? (
          <>
            <h2>{t.notCountedTap(left.length)}</h2>
            <ul>{left.map(row)}</ul>
          </>
        ) : (
          <Banner tone="good" icon="tick">{t.allIn}</Banner>
        )}
        {done.length > 0 && (
          <>
            <h2>{t.countedTap(done.length)}</h2>
            <ul>{shown.map(row)}</ul>
            {shown.length < done.length && <button type="button" className="cki-big q" onClick={() => setAll(true)}>{x.showAll(done.length)}</button>}
          </>
        )}
        <p className="cki-note">{t.lockNote}</p>
      </Scroll>
      <div className="cki-ft">
        {s.finishing ? (
          <button type="button" className="cki-big" disabled aria-live="polite">{t.sending}</button>
        ) : left.length > 0 ? (
          <>
            <button type="button" className="cki-big" onClick={() => onOpen(left[0].id, null)}>{t.goBack}</button>
            {done.length > 0 && (
              <button type="button" className="cki-big q" data-arm={anyway.state === "off" ? undefined : anyway.state} onClick={() => anyway.ok() && onSend()}>
                {anyway.state === "off" ? t.finishAnyway : t.finishAgain(left.length)}
              </button>
            )}
          </>
        ) : (
          <button type="button" className="cki-big" onClick={onSend}>{t.finish}</button>
        )}
      </div>
    </>
  )
}
