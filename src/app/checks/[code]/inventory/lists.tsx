"use client"

import { useLayoutEffect, useRef, useState, type ReactNode } from "react"
import type { Far } from "@/lib/checks/count-far"
import type { Place } from "@/lib/inventory/places"
import { useConfirm } from "@/components/count-flow/confirm"
import { sayRefusal, type CountText } from "@/components/count-flow/text"
import type { SyncState } from "./count-sync"
import { glide } from "./motion"
import { Back, Banner, Ico } from "./parts"
import { findStops, isDone, placeName, stopLine, stopName, type Done, type PlaceState, type Stop } from "./stops"
import { ItemPic } from "./unit-art"
import { sayValues, type CrewText } from "./words"

/** What every list of items is drawn from. */
export type ListProps = {
  t: CountText
  x: CrewText
  s: SyncState
  done: Done
  sent: boolean
  /** Entered here and far from last time. Never by how much, or what last time was. */
  far: Record<string, Far>
  /** The stop just worked on: it is pointed out once. */
  mark: string | null
  onOpen: (id: string, pic: DOMRect | null) => void
}

export const farWords = (far: Far, x: CrewText) => (far === "less" ? x.farLess : x.farMore)

/** One stop on a list: its picture, its name, what is entered for it. */
function Row({ stop, n, ...l }: ListProps & { stop: Stop; n: number }) {
  const { t, x, s, done, sent, far } = l
  const full = isDone(stop, done)
  const mark = l.mark === stop.id
  const waiting = s.offline && stop.items.some((i) => s.pending[i.id])
  const [only] = stop.items
  const kept = stop.items.length === 1 ? s.kept[only.id] : undefined
  const odd = sent ? undefined : stop.items.map((i) => far[i.id]).find(Boolean)
  return (
    <li className="cki-row cki-rise" data-done={full ? "" : undefined} data-mark={mark || undefined} style={{ animationDelay: `calc(var(--ct-dur-step) * ${Math.min(n, 7)})` }}>
      <button type="button" onClick={(e) => l.onOpen(stop.id, e.currentTarget.querySelector(".cki-pic")?.getBoundingClientRect() ?? null)}>
        <ItemPic item={stop.items.find((i) => i.photo) ?? only} />
        <span className="cki-rowt">
          <b>{stopName(stop, t, x).main}</b>
          <span className={waiting ? "warn" : full ? "good" : ""}>{stopLine(stop, done, t, x)}</span>
          {waiting && <span className="warn">{x.onPhone}</span>}
          {odd && <span className="warn">{farWords(odd, x)}</span>}
          {kept && <span className="bad">{x.notSent(sayValues(only, kept.values, t))}</span>}
          {sent && only.changed && <span>{x.changedWas}{only.sent ? sayValues(only, only.sent, t) : t.notEntered}</span>}
        </span>
        <span className="cki-box"><Ico name={full ? "tick" : "go"} /></span>
      </button>
    </li>
  )
}

export function Rows({ stops, ...l }: ListProps & { stops: Stop[] }) {
  return <ul>{stops.map((stop, n) => <Row key={stop.id} stop={stop} n={n} {...l} />)}</ul>
}

/** The part of a screen that scrolls. Coming back from an item lands on its row; `at` changing starts at the top. */
export function Scroll({ mark, at, className = "", children }: { mark: string | null; at?: string; className?: string; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const row = mark ? box.current?.querySelector<HTMLElement>("[data-mark]") : null
    // By hand: scrollIntoView would move the dashboard round this too.
    if (row && box.current) box.current.scrollTop = row.offsetTop - (box.current.clientHeight - row.offsetHeight) / 2
    else if (box.current) box.current.scrollTop = 0
    // Only when the screen or the place changes, never as rows update under a finger.
    // `mark` is set in the same tap that changes the screen.
  }, [mark, at])
  return <div className={`cki-body ${className}`} ref={box}>{children}</div>
}

/** A place's rows, coming in from the side its tab is on. */
export function PlaceRows({ order, children }: { order: number; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null)
  const was = useRef(order)
  useLayoutEffect(() => {
    if (order !== was.current) glide(box.current, [{ transform: `translateX(${order > was.current ? 44 : -44}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], 220)
    was.current = order
  }, [order])
  return <div ref={box}>{children}</div>
}

/** A tab per place, with how many are left in it. The white thumb glides to the open one. */
export function PlaceTabs({ t, x, places, here, onPick }: { t: CountText; x: CrewText; places: PlaceState[]; here: Place; onPick: (p: Place) => void }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const place = () => {
      const on = box.current?.querySelector<HTMLElement>("[aria-pressed=true]")
      const thumb = box.current?.querySelector<HTMLElement>(".th")
      if (!on || !thumb) return
      thumb.style.width = `${on.offsetWidth}px`
      thumb.style.transform = `translateX(${on.offsetLeft}px)`
    }
    place()
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place)
    if (box.current) watch?.observe(box.current)
    return () => watch?.disconnect()
  })
  return (
    <div className="cki-tabs" role="group" aria-label={t.roomsLabel} ref={box}>
      <span className="th" />
      {places.map((p) => {
        const left = p.total - p.done
        return (
          <button key={p.id} type="button" aria-pressed={p.id === here} data-done={left ? undefined : ""} onClick={() => onPick(p.id)}>
            {placeName(p, t)}
            <small>{left ? x.left(left) : x.done}</small>
          </button>
        )
      })}
    </div>
  )
}

export function FindScreen({ stops, onBack, ...l }: ListProps & { stops: Stop[]; onBack: () => void }) {
  const { t, x } = l
  const [typed, setTyped] = useState("")
  const hits = findStops(stops, typed)
  return (
    <>
      <div className="cki-ith"><Back onClick={onBack}>{t.close}</Back><span>{t.findTitle}</span><span /></div>
      <div className="cki-find">
        <input
          type="search" autoFocus autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} enterKeyHint="search"
          aria-label={t.findTitle} placeholder={t.findBox} value={typed}
          onChange={(e) => setTyped(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") onBack()
            else if (e.key === "Enter" && hits.length === 1) l.onOpen(hits[0].id, null)
          }}
        />
      </div>
      <div className="cki-body" aria-live="polite">
        {!typed.trim() ? <p className="cki-lead">{x.findHint}</p> : hits.length === 0 ? <p className="cki-lead">{t.findNone}</p> : <Rows {...l} stops={hits} />}
      </div>
    </>
  )
}

/** Done items listed on the last look before "Show all". */
const SHORT = 5

/** The last look: what is missing, then what is done, and Send always in reach. Sending with items missing takes a second tap. */
export function ReviewScreen({ stops, notes, lang, sendsAlone, onBack, onSend, ...l }: ListProps & {
  stops: Stop[]
  notes: ReactNode
  /** The language switch, where there is one. */
  lang: ReactNode
  /** Left here with everything done, it goes by itself: said under the list. */
  sendsAlone: boolean
  onBack: () => void
  onSend: () => void
}) {
  const { t, x, s, mark } = l
  const anyway = useConfirm()
  const count = (of: Stop[]) => of.reduce((n, stop) => n + stop.items.length, 0)
  const left = stops.filter((stop) => !isDone(stop, l.done))
  const full = stops.filter((stop) => isDone(stop, l.done))
  const missing = left.reduce((n, stop) => n + stop.items.filter((i) => !l.done[i.id]).length, 0)
  const [all, setAll] = useState(() => full.findIndex((stop) => stop.id === mark) >= SHORT)
  // One that reads far from last time is never folded away.
  const shown = all ? full : full.filter((stop, n) => n < SHORT || stop.items.some((i) => l.far[i.id]))
  return (
    <>
      <div className="cki-ith"><Back onClick={onBack}>{t.back}</Back><span />{lang}</div>
      <Scroll mark={mark} className={left.length ? "two" : "one"}>
        <h1 className="cki-disp">{t.checkTitle}</h1>
        {notes}
        {s.finishError && <Banner tone="bad" icon="alert">{sayRefusal(t, s.finishError)}</Banner>}
        {left.length > 0 ? (
          <>
            <h2>{t.notCountedTap(missing)}</h2>
            <Rows {...l} stops={left} />
          </>
        ) : (
          <Banner tone="good" icon="tick">{t.allIn}</Banner>
        )}
        {full.length > 0 && (
          <>
            <h2>{t.countedTap(count(full))}</h2>
            <Rows {...l} stops={shown} />
            {shown.length < full.length && <button type="button" className="cki-big q" onClick={() => setAll(true)}>{x.showAll(count(full))}</button>}
          </>
        )}
        <p className="cki-note">{t.lockNote}{sendsAlone && !left.length && !s.finishing && !Object.keys(s.kept).length ? ` ${x.sendsAlone}` : ""}</p>
      </Scroll>
      <div className="cki-ft">
        {s.finishing ? (
          <button type="button" className="cki-big" disabled aria-live="polite">{t.sending}</button>
        ) : left.length > 0 ? (
          <>
            <button type="button" className="cki-big" data-main onClick={() => l.onOpen(left[0].id, null)}>{t.goBack}</button>
            {count(stops) > missing && (
              <button type="button" className="cki-big q" data-arm={anyway.state === "off" ? undefined : anyway.state} onClick={() => anyway.ok() && onSend()}>
                {anyway.state === "off" ? t.finishAnyway : t.finishAgain(missing)}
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
