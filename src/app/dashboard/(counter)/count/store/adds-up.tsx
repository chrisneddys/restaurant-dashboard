"use client"

import { useId, useState, type CSSProperties } from "react"
import Link from "next/link"
import type { PlainRow, PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import { STATUS_TILES, STATUS_WORDS, deltaWords, storeSentence, type PlainStatus } from "@/lib/counter/inventory-plain"
import { Photo, Rise, useInv } from "../inventory-ui"
import { BarKey, Figures, PlainPill, StackBar } from "../plain-ui"
import { ItemOpen } from "./item-open"
import { MoveHints } from "./moves"

/** Rows shown before "Show all": the worst first, so the ones to look at are always in the first screen. */
export const LIST_CAP = 8

/**
 * How it adds up: one plain sentence, four filter tiles, then every item on
 * the list worst first, each with its photo, its bar, its status and the
 * change from the week before. Tapping an item opens it in place. On the
 * latest week, "Did this move?" questions about stock carried between stores
 * stand above the sentence (at most three).
 */
export function AddsUp({ week, storeId }: { week: PlainWeek | null; storeId: string }) {
  const to = useInv()
  const [filter, setFilter] = useState<PlainStatus | null>(null)
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  if (!week) {
    return (
      <div className="ip-empty">
        <p className="ih-t16">Nothing to add up yet</p>
        <p className="ih-t14">A week runs from one finished inventory to the next, so this store needs two before its figures show.</p>
        <Link className="ih-btn ih-btn--pri" href={to("/dashboard/count/walk", { store: storeId })}>Start an inventory</Link>
      </div>
    )
  }
  const list = filter ? week.rows.filter((r) => r.figs.tag === filter) : week.rows
  const shown = all ? list : list.slice(0, LIST_CAP)
  return (
    <div className="ip-adds">
      <MoveHints hints={week.hints} />
      <Rise><p className="ip-say">{storeSentence({ store: week.store, latest: week.latest, tally: week.tally, before: week.before })}</p></Rise>
      <Rise i={1} className="ip-tiles">
        {STATUS_TILES.map((k) => (
          <button
            key={k}
            type="button"
            className="ip-tile"
            data-status={k}
            aria-pressed={filter === k}
            onClick={() => {
              setFilter(filter === k ? null : k)
              setAll(false)
            }}
          >
            <b>{week.tally[k]}</b>
            <span>{STATUS_WORDS[k]}</span>
            <small>{week.before ? `${week.before[k]} the week before` : "\u00a0"}</small>
          </button>
        ))}
      </Rise>
      <BarKey><span>Tap an item for the sum, the other stores and its past weeks.</span></BarKey>
      <ul className="ip-list" aria-label={filter ? STATUS_WORDS[filter] : "Every item on the list"}>
        {shown.map((r, i) => (
          <ItemRow key={r.id} row={r} i={i} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} week={week} />
        ))}
      </ul>
      {list.length === 0 ? <p className="ih-t14">No item is {filter ? STATUS_WORDS[filter].toLowerCase() : "on the list"} this week.</p> : null}
      {list.length > LIST_CAP ? (
        <button type="button" className="ih-link" onClick={() => setAll(!all)}>
          {all ? "Show the first eight" : `Show all ${list.length}`}
        </button>
      ) : null}
    </div>
  )
}

function ItemRow({ row, i, open, onToggle, week }: { row: PlainRow; i: number; open: boolean; onToggle: () => void; week: PlainWeek }) {
  const panel = useId()
  const { figs, unit } = row
  const delta = row.before && figs.tag !== "cant" && row.before.tag !== "cant" ? deltaWords(figs.missing, row.before.missing) : null
  return (
    <li className="ip-item" data-open={open ? "" : undefined} style={{ "--i": Math.min(i, 8) } as CSSProperties}>
      <button type="button" className="ip-item__btn" aria-expanded={open} aria-controls={panel} onClick={onToggle}>
        <Photo rawName={row.rawName} name={row.name} ingredientId={row.id} hasPhoto={row.hasPhoto} lg />
        <span className="ip-item__name">
          <b>{row.name}</b>
          <small>{unit ? unit.noun : "no unit yet"}</small>
        </span>
        {figs.tag === "cant" ? <span className="ip-item__why">{figs.reason}</span> : <StackBar shares={row.bar} figs={figs} unit={unit?.noun ?? ""} />}
        <PlainPill status={figs.tag} />
        {figs.tag === "cant" ? null : (
          <span className="ip-item__nums">
            <Figures figs={figs} />
            {delta ? <span className="ip-delta" data-dir={delta.dir}>{delta.words}</span> : null}
          </span>
        )}
      </button>
      <div id={panel} className="ip-open" hidden={!open}>
        {/* Keyed by its moves: a move or an undo reads the other stores and the weeks again. */}
        {open ? <ItemOpen key={[...row.moves, ...row.since].map((m) => m.id).join(",")} row={row} week={week} /> : null}
      </div>
    </li>
  )
}

/** How it adds up before its figures: the sentence, the four tiles and the first rows, each holding its place. */
export function AddsUpLoading() {
  return (
    <div className="ip-adds">
      <span className="sr-only" role="status">Loading</span>
      <div className="ip-say"><span className="ih-sk ih-sk--sub" /><span className="ih-sk ih-sk--sub" /></div>
      <div className="ip-tiles">
        {STATUS_TILES.map((k) => (
          <div key={k} className="ip-tile" data-status={k}><b>&nbsp;</b><span>{STATUS_WORDS[k]}</span><small>&nbsp;</small></div>
        ))}
      </div>
      <BarKey />
      <ul className="ip-list">
        {[0, 1, 2, 3, 4].map((n) => (
          <li key={n} className="ip-item">
            <span className="ip-item__btn">
              <span className="ih-img ih-img--lg" />
              <span className="ip-item__name"><span className="ih-sk ih-sk--name" /><span className="ih-sk ih-sk--line" /></span>
              <span className="ip-bar ip-bar--none" />
              <span className="ih-sk ih-sk--pill" />
              <span className="ip-item__nums"><span className="ih-sk ih-sk--sub" /></span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
