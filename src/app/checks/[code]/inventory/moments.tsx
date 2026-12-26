"use client"

import type { CSSProperties, ReactNode } from "react"
import type { CountText } from "@/components/count-flow/text"
import type { Place } from "@/lib/inventory/places"
import { Back, Ico, Ring } from "./parts"
import { isDone, placeName, type Done, type PlaceState, type Stop } from "./stops"
import { ItemPic } from "./unit-art"
import type { CrewText } from "./words"

/** The screens between the lists: the start, a place finished, sent. */

/** A ring per place. With `onPick` each is a way in. */
function PlaceRings({ t, x, places, onPick }: { t: CountText; x: CrewText; places: PlaceState[]; onPick?: (p: Place) => void }) {
  return (
    <div className="cki-rings" style={{ gridTemplateColumns: `repeat(${places.length}, 1fr)` }}>
      {places.map((p) => {
        const left = p.total - p.done
        const ring = (
          <>
            <Ring n={p.done} of={p.total} size={46}>{left ? p.done || "" : <Ico name="tick" />}</Ring>
            <small>{placeName(p, t)}</small>
          </>
        )
        return onPick ? (
          <button key={p.id} type="button" data-full={left ? undefined : ""} aria-label={`${placeName(p, t)}: ${left ? x.left(left) : x.done}`} onClick={() => onPick(p.id)}>{ring}</button>
        ) : (
          <div key={p.id} data-full={left ? undefined : ""}>{ring}</div>
        )
      })}
    </div>
  )
}

function Pictures({ stops }: { stops: Stop[] }) {
  return (
    <div className="cki-pics" aria-hidden="true">
      {stops.slice(0, 6).map((s, n) => (
        <span key={s.id} className="cki-rise" style={{ animationDelay: `calc(var(--ct-dur-step) * ${n + 3})` }}><ItemPic item={s.items.find((i) => i.photo) ?? s.items[0]} /></span>
      ))}
    </div>
  )
}

/** Before the first item: whose turn it is, which store, how far along each place is, and one button. */
export function HomeScreen({ t, x, store, firstName, total, done, places, stops, week, notes, top, action, onPick }: {
  t: CountText
  x: CrewText
  store: string
  firstName: string
  total: number
  done: number
  places: PlaceState[]
  stops: Stop[]
  /** "for the week ending Sunday, Dec 27", with what can be changed about it. */
  week: { line: string; more: ReactNode }
  notes: ReactNode
  top: ReactNode
  action: { label: string; go: () => void }
  onPick: (p: Place) => void
}) {
  const pictured = stops.filter((s) => s.items.some((i) => i.photo))
  return (
    <>
      <div className="cki-top"><img className="cki-logo" src="/checks-logo.png" alt="Chris N Eddy's" />{top}</div>
      <div className="cki-body home">
        <h1 className="cki-disp big">{store}</h1>
        <p className="cki-lead">{x.turn(firstName)}</p>
        {notes}
        <div className="cki-card cki-rise">
          <Ring n={done} of={total} size={54}>{done}</Ring>
          <span><b>{t.title}</b><small>{done ? t.progress(done, total) : x.nItems(total)}{week.line && `, ${week.line}`}</small></span>
        </div>
        {week.more}
        <PlaceRings t={t} x={x} places={places} onPick={onPick} />
        <Pictures stops={pictured} />
      </div>
      <div className="cki-ft"><button type="button" className="cki-big" data-main onClick={action.go}>{action.label}</button></div>
    </>
  )
}

/** A place is finished: how far along the whole list is, and where to walk next. */
export function PlaceDoneScreen({ t, x, place, places, stops, done, total, count, top, note, onList, onNext }: {
  t: CountText
  x: CrewText
  place: PlaceState
  places: PlaceState[]
  stops: Stop[]
  done: Done
  total: number
  count: number
  top: ReactNode
  /** About the item just saved: far from last time, or none left. */
  note: ReactNode
  onList: () => void
  onNext: (s: Stop) => void
}) {
  const next = stops.find((s) => !isDone(s, done))
  const to = next && places.find((p) => p.id === next.place)
  return (
    <>
      <div className="cki-top"><Back onClick={onList}>{t.back}</Back>{top}</div>
      <div className="cki-done room">
        <Ring n={1} of={1} size={132}><Ico name="tick" /></Ring>
        <h1 className="cki-disp">{x.placeDone(placeName(place, t))}</h1>
        <p className="cki-lead">{t.progress(count, total)}</p>
        <PlaceRings t={t} x={x} places={places} />
        {note}
      </div>
      {next && to && (
        <div className="cki-foot">
          <Pictures stops={stops.filter((s) => s.place === to.id && !isDone(s, done))} />
          <button type="button" className="cki-big" data-main onClick={() => onNext(next)}>{x.next}{placeName(to, t)}, {x.nItems(to.total - to.done)}</button>
        </div>
      )}
    </>
  )
}

/** Sent, or saved on this phone until there is signal. */
export function DoneScreen({ queued, title, line, facts, children }: {
  queued: boolean
  title: string
  line: string
  facts: Array<[label: string, value: string]>
  children: ReactNode
}) {
  return (
    <>
      <div className="cki-done">
        <i className="cki-burst" aria-hidden="true">{Array.from({ length: 14 }, (_, j) => <u key={j} data-c={j % 3} style={{ "--a": `${j * 25.7}deg` } as CSSProperties} />)}</i>
        <Ring n={1} of={1} size={132}><Ico name={queued ? "phone" : "tick"} /></Ring>
        <h1 className="cki-disp">{title}</h1>
        <p className="cki-lead">{line}</p>
        <dl>{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </div>
      <div className="cki-foot">{children}</div>
    </>
  )
}
