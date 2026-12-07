"use client"

import { useEffect, useMemo, useRef, type ReactNode } from "react"
import type { CrewCountItem } from "@/lib/checks/count-view"
import type { CountText as Tx } from "./text"
import { nameOf, summary } from "./numbers"
import { Photo } from "./photo"

/** One item on a list: its picture, its name and what is saved for it. */
export function ItemRow({
  t,
  item,
  values,
  n = 0,
  tag,
  rowRef,
  onOpen,
}: {
  t: Tx
  item: CrewCountItem
  values: number[] | undefined
  /** Its place on the screen, for the rise. */
  n?: number
  /** A word after the numbers, such as "changed". */
  tag?: string
  rowRef?: React.Ref<HTMLButtonElement>
  onOpen: () => void
}) {
  const name = nameOf(item, t)
  return (
    <button
      ref={rowRef}
      type="button"
      className={`ckn__row ckn-rise${values ? " done" : ""}`}
      style={{ animationDelay: `${Math.min(n, 8) * 36}ms` }}
      onClick={onOpen}
    >
      <Photo item={item} />
      <span className="ckn__rowtext">
        <b>{name.main}</b>
        {name.sub && <i className="ckn__sub" lang="en">{name.sub}</i>}
        <small>{values ? summary(item, values, t) : t.notYet}{tag ? ` · ${tag}` : ""}</small>
      </span>
      <span className="ckn__state" aria-hidden="true">{values ? "✓" : "›"}</span>
    </button>
  )
}

export type Room = { area: string; label: string; total: number; done: number }

/** The rooms on the list, in list order, with how much of each is counted. */
export function roomsOf(items: CrewCountItem[], saved: Record<string, number[]>): Room[] {
  const out: Room[] = []
  for (const item of items) {
    let room = out.find((r) => r.area === item.area)
    if (!room) out.push((room = { area: item.area, label: item.areaLabel, total: 0, done: 0 }))
    room.total += 1
    if (saved[item.id]) room.done += 1
  }
  return out
}

/**
 * The next item to count from the list: the first one not counted in the
 * room the person is standing in, then the first one anywhere. -1 when
 * everything is counted.
 */
export function nextToCount(items: CrewCountItem[], saved: Record<string, number[]>, room: string): number {
  const here = items.findIndex((i) => i.area === room && !saved[i.id])
  return here >= 0 ? here : items.findIndex((i) => !saved[i.id])
}

/**
 * The count list, a room at a time: people count where they are standing,
 * so each room is a tab that says how far along it is. Coming back from an
 * item lands on that item's row, not at the top.
 */
export function List({
  t,
  intro,
  under,
  notice,
  banner,
  items,
  saved,
  room,
  lastId,
  tagFor,
  onRoom,
  onOpen,
  onFind,
  foot,
  keepCounting,
}: {
  t: Tx
  /** The heading and what sits under it. */
  intro: ReactNode
  /** Under the heading, full width: the progress bar. */
  under?: ReactNode
  notice: string
  /** "Saved … Undo", when something was just saved. */
  banner?: ReactNode
  items: CrewCountItem[]
  saved: Record<string, number[]>
  room: string
  /** The item the person was last on: its row is brought back into view. */
  lastId: string | null
  tagFor?: (item: CrewCountItem) => string | undefined
  onRoom: (area: string) => void
  onOpen: (idx: number) => void
  onFind: () => void
  foot: ReactNode
  /** "Start counting" or "Keep counting"; left out when there is nothing to go to. */
  keepCounting?: string
}) {
  const rooms = useMemo(() => roomsOf(items, saved), [items, saved])
  const here = rooms.some((r) => r.area === room) ? room : (rooms[0]?.area ?? "")
  const rows = items.map((item, idx) => ({ item, idx })).filter((r) => r.item.area === here)
  const goTo = nextToCount(items, saved, here)
  const lastRow = useRef<HTMLButtonElement>(null)

  const openTab = useRef<HTMLButtonElement>(null)

  // Back from an item: the list is where it was left, on that item's row.
  useEffect(() => {
    lastRow.current?.scrollIntoView?.({ block: "center" })
  }, [])
  // The open room's tab is never the one cut off at the edge.
  useEffect(() => {
    openTab.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  }, [here])

  return (
    <>
      <div className="ckn__intro">
        <div className="ckn__titlerow">
          <div className="ckn__titletext">{intro}</div>
          <button type="button" className="ckc__btn ckc__btn--ghost ckn__navbtn" onClick={onFind}>{t.find}</button>
        </div>
        {under}
      </div>
      {banner}
      {notice && <p className="ckb__alldone ckb__alldone--warn" role="status">{notice}</p>}
      {keepCounting && goTo >= 0 && (
        <button type="button" className="ckc__btn" onClick={() => onOpen(goTo)}>{keepCounting}</button>
      )}
      {rooms.length > 1 && (
        <div className="ckn__tabs" role="tablist" aria-label={t.roomsLabel}>
          {rooms.map((r) => {
            const name = t.rooms[r.area] ?? r.label
            const full = r.done === r.total
            return (
              <button
                key={r.area}
                ref={r.area === here ? openTab : undefined}
                type="button"
                role="tab"
                aria-selected={r.area === here}
                aria-label={t.roomOf(name, r.done, r.total)}
                className={`ckn__tab${full ? " done" : ""}`}
                onClick={() => onRoom(r.area)}
              >
                <b>{name}</b>
                <span>{full ? "✓ " : ""}{r.done}/{r.total}</span>
              </button>
            )
          })}
        </div>
      )}
      <section className="ckn__sec" role={rooms.length > 1 ? "tabpanel" : undefined} aria-label={t.areas[here]}>
        {rooms.length <= 1 && <h2 className="ckn__sechead">{t.areas[here] ?? rooms[0]?.label}</h2>}
        {rows.map(({ item, idx }, n) => (
          <ItemRow
            key={item.id}
            t={t}
            item={item}
            values={saved[item.id]}
            n={n}
            tag={tagFor?.(item)}
            rowRef={item.id === lastId ? lastRow : undefined}
            onOpen={() => onOpen(idx)}
          />
        ))}
      </section>
      {foot}
    </>
  )
}
