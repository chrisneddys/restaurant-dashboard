"use client"

import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react"
import type { CrewCountView } from "@/lib/checks/count-view"
import type { Place } from "@/lib/inventory/places"
import { sayDay, sayRefusal, type CountText, type Lang } from "@/components/count-flow/text"
import { shownValues, type CrewCountApi } from "./count-sync"
import { ItemScreen } from "./item-screen"
import { useKeys } from "./keypad"
import type { Leave } from "./leave"
import { FindScreen, PlaceRows, PlaceTabs, ReviewScreen, Rows, Scroll, farWords, type ListProps } from "./lists"
import { DoneScreen, HomeScreen, PlaceDoneScreen } from "./moments"
import { buzz, slideAway } from "./motion"
import { Back, Banner, Ico, LangSwitch, Ring } from "./parts"
import { SYRUPS, isDone, nextStop, placeWord, placesOf, stopLine, stopName, stopsOf, type PlaceState, type Stop } from "./stops"
import { SyrupScreen } from "./syrup-screen"
import { useCount, usePictures, useSendAlone } from "./use-count"
import { CREW_TEXT, clock, dayAfter, type CrewText } from "./words"

/**
 * Taking inventory: the start, the places, one item at a time, a last look,
 * sent. Crew open it on their phone with a PIN and the owner inside the
 * dashboard; the screens are the same, and who is asking is only which `api`
 * they are given. Nothing here waits for the network: every tap is answered
 * from this phone, and `CountSync` sends.
 */
type From = "list" | "review" | "pick"
type Screen =
  | { k: "home" }
  | { k: "list" }
  | { k: "item"; id: string; rev: number; from: From; dir: "open" | "next" | "back" }
  | { k: "find"; back: Screen }
  | { k: "place"; id: Place; item: string }
  | { k: "review" }
  | { k: "pick" }

const onSyrups = (s: Screen) => s.k === "item" && s.id === SYRUPS

/** A second tap meant for the screen before is dropped, on the keys that save only: digits, − and + answer at once. */
const SETTLE_MS = 350


/** `endDay` is the week it is for; null once it is sent. */
export type Progress = { places: PlaceState[]; endDay: string | null }

type CrewCountProps = {
  /** What this store's unsent numbers are kept under on this device. */
  code: string
  storeName: string
  lang: Lang
  t: CountText
  firstName: string
  initial: CrewCountView
  api: CrewCountApi
  onLang: (l: Lang) => void
  onSignedOut: () => void
  /** "Change store", for someone who enters several. `busy` while this store still has items to send. */
  storeButton?: (busy: boolean) => ReactNode
  /** A finished inventory left on its last look goes by itself. The crew's; the owner sends with a tap, only. */
  sendsAlone?: boolean
  /** Which screen it opens on. Crew start at home, the owner in the list, "Finish it" at the last look. */
  start?: "home" | "list" | "review"
  /** The way out, for a screen that has a page to go back to. */
  leave?: { label: string; go: () => void }
  /** What is said, and offered, once it is sent. Left out: thanks, and that the manager can see it. */
  after?: { line: string; links: ReactNode }
  /** Under "nothing on the list yet". */
  whenEmpty?: ReactNode
  /** How far along it is, for the page round these screens, and how that page opens a place. */
  onProgress?: (now: Progress) => void
  placeRef?: RefObject<((p: Place) => void) | null>
}

export function CrewCount({ code, storeName, lang, t, firstName, initial, api, onLang, onSignedOut, storeButton, sendsAlone = false, start = "home", leave, after, whenEmpty, onProgress, placeRef }: CrewCountProps) {
  const x: CrewText = CREW_TEXT[lang]
  const { sync, toast, say, far, setFar } = useCount({ code, initial, api, x, onSignedOut })
  const s = useSyncExternalStore(sync.subscribe, sync.get, sync.get)

  const { items, weekDone, week } = s.view
  const done = useMemo(() => shownValues(s), [s])
  const sent = Boolean(weekDone) || Boolean(s.sentAt && s.countId)
  const canChange = Boolean(weekDone?.countId)
  const queued = s.finishing && s.offline
  // A sent item is changed with a reason and a refused one is looked at by itself, so the syrups come apart for both.
  const apart = sent || Object.keys(s.kept).length > 0
  const [screen, setScreen] = useState<Screen>({ k: start })
  // Not under someone's fingers, though: the syrups stay together for as long as their screen is open.
  const stops = useMemo(() => stopsOf(items, apart && !onSyrups(screen)), [items, apart, screen])
  const places = useMemo(() => placesOf(stops, done), [stops, done])
  const total = items.length
  const left = items.filter((i) => !done[i.id]).length

  const [room, setRoom] = useState<Place>(() => (nextStop(stops, done, null) ?? stops[0])?.place ?? "freezer")
  const [skipped, setSkipped] = useState<string[]>([])
  const [mark, setMark] = useState<string | null>(null)
  const [last, setLast] = useState<string | null>(null)
  const [before, setBefore] = useState<Record<string, number[] | null>>({})
  const [asked, setAsked] = useState<string[]>([])
  const [photoFrom, setPhotoFrom] = useState<DOMRect | null>(null)
  const [seenSent, setSeenSent] = useState(0)
  const leaveItem = useRef<((to: Leave) => void) | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const changedAt = useRef(0)

  const upNext = nextStop(stops, done, screen.k === "item" ? screen.id : null, skipped)
  usePictures(items, upNext?.items)

  // ---------------------------------------------------------------- going places

  useLayoutEffect(() => {
    changedAt.current = performance.now()
  }, [screen])
  const openStop = (stop: Stop, dir: "open" | "next" | "back", from: From, pic: DOMRect | null = null) => {
    if (sent && !canChange) return
    if (screen.k === "item") slideAway(stage.current, dir === "back" ? "back" : "next")
    setPhotoFrom(pic)
    setRoom(stop.place)
    if (dir === "open") setLast(null)
    setScreen({ k: "item", id: stop.id, rev: screen.k === "item" ? screen.rev + 1 : 0, from, dir })
  }
  const openId = (from: From) => (id: string, pic: DOMRect | null) => {
    const stop = stops.find((q) => q.id === id)
    if (stop) openStop(stop, "open", from, pic)
  }
  /** Leaves the round: the next one starts from the top, with the server read again. */
  const rest = (k: "list" | "review", at: string | null) => {
    setMark(at)
    setLast(null)
    setSkipped([])
    sync.refresh()
    setScreen({ k })
  }
  const here = screen.k === "item" ? screen.id : null
  const toList = () => rest("list", here)
  /** Arriving with the last item done starts at the top, where the notes are. */
  const toReview = () => rest("review", null)
  const goBack = (from: From) => {
    if (from !== "pick") return rest(from, here)
    setMark(here)
    setScreen({ k: "pick" })
  }
  const onward = (id: string, skip: readonly string[], from: From) => {
    const n = nextStop(stops, done, id, skip)
    if (n) openStop(n, "next", from)
    else toReview()
  }
  const openPlace = (p: Place) => {
    setRoom(p)
    setMark(null)
    if (screen.k === "item") leaveItem.current?.("list")
    else setScreen({ k: "list" })
  }
  useEffect(() => {
    if (!placeRef) return
    placeRef.current = openPlace
    return () => {
      placeRef.current = null
    }
  })
  const tell = useEffectEvent((now: Progress) => onProgress?.(now))
  const endDay = sent ? null : (week?.endDay ?? null)
  useEffect(() => tell({ places, endDay }), [places, endDay])

  /** Puts a stop back to what it held before this phone last saved it, "not done" included, and opens it. */
  const undo = (stop: Stop) => {
    const mine = stop.items.map((i) => i.id).filter((id) => id in before)
    if (!mine.length) return
    for (const id of mine) sync.put(id, before[id])
    const without = <T,>(from: Record<string, T>) => Object.fromEntries(Object.entries(from).filter(([id]) => !mine.includes(id)))
    setBefore(without)
    setFar(without)
    setLast(null)
    openStop(stop, "back", screen.k === "item" ? screen.from : "list")
  }

  const save = (stop: Stop, values: Record<string, number[]>, from: From, then?: Leave) => {
    const wasOpen = !isDone(stop, done)
    setBefore((b) => ({ ...b, ...Object.fromEntries(Object.keys(values).map((id) => [id, done[id] ?? null])) }))
    setFar((f) => Object.fromEntries(Object.entries(f).filter(([id]) => !(id in values))))
    for (const [id, v] of Object.entries(values)) sync.put(id, v)
    buzz(12)
    if (then === "find") return setScreen({ k: "find", back: { k: "list" } })
    // Sent by someone else while this was open: what became of these numbers is said on the list.
    if (then === "list" || sent) return toList()
    if (then === "back" || (from === "review" && !wasOpen)) return goBack(from)
    const open = stops.filter((q) => q.id !== stop.id && !isDone(q, done))
    if (open.length && wasOpen && !open.some((q) => q.place === stop.place)) {
      buzz([20, 60, 20])
      setLast(null)
      return setScreen({ k: "place", id: stop.place, item: stop.id })
    }
    onward(stop.id, skipped, from)
    if (open.some((q) => !skipped.includes(q.id))) setLast(stop.id)
  }

  const askMore = async (stop: Stop) => {
    const [item] = stop.items
    if (!api.ask || asked.includes(item.id)) return
    setAsked((a) => [...a, item.id])
    const ok = await api.ask(item.id).catch(() => false)
    say(ok ? x.askedSay : x.askFailed)
    if (!ok) setAsked((a) => a.filter((id) => id !== item.id))
  }

  /** Only for one item, just saved as none left. */
  const askButton = (stop: Stop) => {
    const [item, more] = stop.items
    if (!api.ask || more || !done[item.id] || done[item.id].some(Boolean)) return null
    const did = asked.includes(item.id)
    return <button type="button" disabled={did} onClick={() => void askMore(stop)}>{did ? x.asked : x.askMore}</button>
  }

  // Enter on a computer presses the screen's own yellow button. Never Send.
  useKeys(screen.k === "home" || screen.k === "place" || screen.k === "review", (key) => {
    if (key === "ok") root.current?.querySelector<HTMLButtonElement>("[data-main]")?.click()
  })

  useSendAlone(sync, sendsAlone && screen.k === "review" && !sent && !s.finishing && !s.finishError && left === 0 && total > 0 && !Object.keys(s.kept).length)

  const langSwitch = <LangSwitch lang={lang} label={t.language} onPick={onLang} />
  const out = leave && <Back onClick={leave.go}>{leave.label}</Back>
  if (total === 0) {
    return (
      <div className="cki-fit">
        <div className="cki-scr">
          <div className="cki-top">{out ?? <span className="cki-disp sm">{t.title}</span>}{langSwitch}</div>
          <div className="cki-body"><p className="cki-lead">{after ? t.emptyOwner : t.empty}</p>{whenEmpty}{storeButton?.(false)}</div>
        </div>
      </div>
    )
  }

  // ---------------------------------------------------------------- what more than one screen says

  const keptAll = Object.values(s.kept)
  const keptMoved = keptAll.filter((k) => k.why !== "closed").length
  const keptClosed = keptAll.length - keptMoved
  const okay = <button type="button" onClick={() => sync.dismiss()}>{x.ok}</button>
  const notes = (
    <>
      {s.offline && <Banner tone="warn" icon="off">{queued ? x.noSignalSend : x.noSignal}</Banner>}
      {s.closedByOther && <Banner tone="warn" icon="alert" action={okay}>{keptClosed ? x.closedKept(keptClosed) : x.closedByOther}</Banner>}
      {keptMoved > 0 && <Banner tone="bad" icon="alert">{x.movedKept(keptMoved)}</Banner>}
      {s.oldWeek && <Banner tone="warn" icon="alert" action={okay}>{x.oldWeek(sayDay(t, s.oldWeek, s.oldWeek))}</Banner>}
      {weekDone && !s.closedByOther && screen.k !== "pick" && <Banner tone="good" icon="tick">{x.weekIn(weekDone.by, sayDay(t, weekDone.date, weekDone.day))}</Banner>}
    </>
  )
  const forWeek = week && !sent ? sayDay(t, week.endDay, week.endDay) : ""
  const weekMore = (
    <>
      {forWeek && week?.late && <p className="cki-week">{t.weekLate}</p>}
      {week?.switchTo && !sent && (
        <button type="button" className="cki-chip" onClick={() => sync.pickWeek(week.switchTo!.week)}>
          {week.switchTo.week === "current" ? t.weekThis : t.weekLast(sayDay(t, week.switchTo.endDay, week.switchTo.endDay))}
        </button>
      )}
      {s.weekError && <p className="cki-err" role="alert">{sayRefusal(t, s.weekError)}</p>}
      {storeButton?.(Object.keys(s.pending).length > 0)}
    </>
  )
  const lists = (from: From): ListProps => ({ t, x, s, done, sent, far, mark, onOpen: openId(from) })
  const oddOf = (stop: Stop | undefined) => stop?.items.map((i) => far[i.id]).find(Boolean)

  // ---------------------------------------------------------------- screens

  let body: ReactNode
  let enter: "l" | "r" | "u" = "l"
  const stop = screen.k === "item" ? stops.find((q) => q.id === screen.id) : undefined

  if (screen.k === "item" && stop) {
    const { from } = screen
    const before1 = last && last !== stop.id && !sent ? stops.find((q) => q.id === last) : undefined
    const odd = oddOf(before1)
    const following = nextStop(stops, done, stop.id, skipped)
    const [item] = stop.items
    const shared = { t, x, leaveRef: leaveItem, photoFrom }
    const onLeave = (to: Leave) => {
      if (to === "back") return goBack(from)
      if (to === "find") return setScreen({ k: "find", back: screen })
      if (to === "list") return rest("list", null)
      const skip = [...skipped, stop.id]
      setSkipped(skip)
      setLast(null)
      onward(stop.id, skip, from)
    }
    enter = "r"
    body = (
      <>
        <div className="cki-ith">
          <Back onClick={() => leaveItem.current?.("back")}>{sent ? t.close : from === "review" ? x.check : t.back}</Back>
          <span>{sent ? x.changing : x.left(left)}</span>
          {sent ? <span /> : <button type="button" className="cki-icb" onClick={() => leaveItem.current?.("find")}><Ico name="find" />{t.find}</button>}
        </div>
        <div className="cki-pbar" role="progressbar" aria-label={t.progress(total - left, total)} aria-valuemin={0} aria-valuemax={total} aria-valuenow={total - left}>
          <i style={{ transform: `scaleX(${(total - left) / total})` }} />
        </div>
        {before1 && isDone(before1, done) && (
          <div className="cki-last" data-off={s.offline || odd ? "" : undefined} key={before1.id}>
            <Ico name={odd ? "alert" : s.offline ? "phone" : "tick"} />
            <span role="status">{stopName(before1, t, x).main}: {stopLine(before1, done, t, x)}{odd && <small>{farWords(odd, x)} {x.farAsk}</small>}</span>
            {askButton(before1)}
            <button type="button" onClick={() => undo(before1)}>{t.undo}</button>
          </div>
        )}
        <div
          className="cki-stage"
          data-dir={screen.dir}
          ref={stage}
          onClickCapture={(e) => {
            if (!e.isTrusted || performance.now() - changedAt.current > SETTLE_MS) return
            if (e.target instanceof Element && e.target.closest(".cki-fb, .cki-kp .ok, .cki-kp .s")) {
              e.stopPropagation()
              e.preventDefault()
            }
          }}
        >
          {stop.items.length > 1 ? (
            <SyrupScreen key={`${stop.id}:${screen.rev}`} {...shared} stop={stop} done={done} onSave={(v, then) => save(stop, v, from, then)} onLeave={onLeave} />
          ) : (
            <ItemScreen
              key={`${stop.id}:${screen.rev}`}
              {...shared}
              item={item}
              place={placeWord(stop.place, t)}
              saved={done[item.id] ?? null}
              kept={s.kept[item.id] && { ...s.kept[item.id], error: s.kept[item.id].error && sayRefusal(t, s.kept[item.id].error ?? "") }}
              {...(item.id in before && done[item.id] ? { before: before[item.id] } : {})}
              sent={sent}
              nextName={following ? stopName(following, t, x).main : null}
              onSave={(v, then) => save(stop, { [item.id]: v }, from, then)}
              onChange={(v, why) => {
                sync.put(item.id, v, why)
                buzz(12)
                say(x.changeSaved)
                goBack(from)
              }}
              onNext={() => onward(stop.id, skipped, from)}
              onPutBack={() => undo(stop)}
              onDropKept={() => {
                sync.dropKept(item.id)
                goBack(from)
              }}
              onLeave={onLeave}
            />
          )}
        </div>
      </>
    )
  } else if (screen.k === "find") {
    enter = "u"
    body = <FindScreen {...lists("list")} stops={stops} onBack={() => setScreen(apart && onSyrups(screen.back) ? { k: "list" } : screen.back)} />
  } else if (screen.k === "place" && left > 0 && !sent) {
    enter = "u"
    const just = stops.find((q) => q.id === screen.item)
    const odd = oddOf(just)
    const ask = just && askButton(just)
    body = (
      <PlaceDoneScreen
        t={t} x={x} places={places} place={places.find((p) => p.id === screen.id) ?? places[0]} stops={stops} done={done} total={total} count={total - left} top={langSwitch}
        note={just && (odd || ask) && (
          <Banner tone={odd ? "warn" : "good"} icon={odd ? "alert" : "tick"} action={ask ?? <button type="button" onClick={() => undo(just)}>{t.undo}</button>}>
            {stopName(just, t, x).main}: {stopLine(just, done, t, x)}.{odd && ` ${farWords(odd, x)} ${x.farAsk}`}
          </Banner>
        )}
        onList={() => rest("list", null)}
        onNext={(n) => openStop(n, "open", "list")}
      />
    )
  } else if (screen.k === "review" && ((s.sentAt && s.sentAt.at !== seenSent) || queued)) {
    enter = "u"
    const ended = s.sentAt?.endDay ?? week?.endDay
    const opens = ended ? dayAfter(ended) : null
    const at = s.sentAt?.at
    const go = (to: "list" | "pick") => {
      if (at) setSeenSent(at)
      setMark(null)
      setRoom(stops[0].place)
      setScreen({ k: to })
    }
    body = (
      <DoneScreen
        queued={queued}
        title={queued ? x.queuedTitle : t.done}
        line={queued ? x.queuedSub : (after?.line ?? x.thanks(firstName))}
        facts={[
          [x.store, storeName],
          ...(at && !queued ? [[x.sent, clock(at)] as [string, string]] : []),
          [x.items, x.of(queued ? total - left : (s.sentAt?.items ?? 0), total)],
          ...(opens ? [[x.nextInv, sent || queued ? sayDay(t, opens, opens) : x.openNow] as [string, string]] : []),
        ]}
      >
        {!queued && after?.links}
        {(!after || leave || queued) && <button type="button" className={after && !queued ? "cki-big q" : "cki-big"} onClick={() => (leave && !queued ? leave.go() : go("list"))}>{t.doneBtn}</button>}
        {canChange && !queued && <button type="button" className="cki-big q" onClick={() => go("pick")}>{t.changeItem}</button>}
      </DoneScreen>
    )
  } else if (screen.k === "review" && !sent) {
    enter = "r"
    body = (
      <ReviewScreen
        {...lists("review")}
        stops={stops} notes={notes} lang={langSwitch} sendsAlone={sendsAlone}
        onBack={toList}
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
        <div className="cki-top"><Back onClick={toList}>{t.close}</Back>{langSwitch}</div>
        <Scroll mark={mark}>
          <h1 className="cki-disp">{t.whichItem}</h1>
          <p className="cki-lead">{x.whichHelp}</p>
          {notes}
          <Rows {...lists("pick")} stops={stops} />
        </Scroll>
      </>
    )
  } else if (screen.k === "home") {
    body = (
      <HomeScreen
        t={t} x={x} store={storeName} firstName={sent ? "" : firstName} total={total} done={total - left} places={places} stops={stops} top={langSwitch} notes={notes}
        week={{ line: forWeek && x.forWeek(forWeek), more: weekMore }}
        action={sent && canChange ? { label: t.changeItem, go: () => setScreen({ k: "pick" }) } : { label: sent ? x.seeList : left < total ? t.resume : t.start, go: () => setScreen({ k: "list" }) }}
        onPick={openPlace}
      />
    )
  } else {
    const at = places.some((p) => p.id === room) ? room : places[0].id
    const n = nextStop(stops.filter((q) => q.place === at), done, null) ?? nextStop(stops, done, null)
    body = (
      <>
        <div className="cki-lh">
          {out && <div className="cki-out">{out}</div>}
          <div className="cki-lh1">
            <h1 className="cki-disp sm">{t.title}</h1>
            {langSwitch}
            <Ring n={total - left} of={total} size={54}><span aria-label={t.progress(total - left, total)}>{total - left}<i>/{total}</i></span></Ring>
          </div>
          <p className="cki-week"><b>{storeName}</b>. {forWeek && <>{x.weekFor}{forWeek}.</>}</p>
          {weekMore}
          {places.length > 1 && <PlaceTabs t={t} x={x} places={places} here={at} onPick={(p) => { setMark(null); setRoom(p) }} />}
        </div>
        <Scroll mark={mark} at={at}>
          {notes}
          <PlaceRows order={places.findIndex((p) => p.id === at)}><Rows key={at} {...lists("list")} stops={stops.filter((q) => q.place === at)} /></PlaceRows>
          {!sent && left > 0 && <button type="button" className="cki-big q" onClick={toReview}>{x.checkSend}</button>}
        </Scroll>
        <div className="cki-fb">
          <button type="button" className="ms" onClick={() => setScreen({ k: "find", back: { k: "list" } })}><Ico name="find" />{t.find}</button>
          {sent ? (
            <button type="button" className="n" disabled={!canChange} onClick={() => setScreen({ k: "pick" })}>{t.changeItem}</button>
          ) : n ? (
            <button type="button" className="n" onClick={() => openStop(n, "open", "list")}><b>{x.next}{stopName(n, t, x).main}</b><small>{x.leftInAll(left)}</small></button>
          ) : (
            <button type="button" className="n" onClick={toReview}><b>{x.checkSend}</b><small>{x.everyDone}</small></button>
          )}
        </div>
      </>
    )
  }

  return (
    <div className="cki-fit" ref={root}>
      <div className="cki-scr" key={screen.k === "review" && queued ? "queued" : screen.k} data-in={enter}>{body}</div>
      <div className="cki-toast" data-on={toast ? "" : undefined} role="status" aria-live="polite">{toast?.text}</div>
    </div>
  )
}
