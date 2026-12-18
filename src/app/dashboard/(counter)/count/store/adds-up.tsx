"use client"

import { useId, useState, type CSSProperties } from "react"
import dynamic from "next/dynamic"
import { LoadingBlock } from "@/components/counter"
import { Answer, BigNumber, BigNumbers, Button, ButtonLink, ButtonRow, Freshness, type Vs } from "@/components/counter/ui"
import type { PlainRow, PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import { STATUS_TILES, STATUS_WORDS, storeSentence, usdWords, whoWords, type PlainStatus, type Tally } from "@/lib/counter/inventory-plain"
import { Photo, Rise, useInv } from "../inventory-ui"
import { BarKey, Figures, PlainPill, StackBar, hadWords } from "../plain-ui"
import { missingDollars } from "../home-words"
import { MoveHints } from "./moves"

// An opened item is its own chunk, fetched the first time any item is opened.
const ItemOpen = dynamic(() => import("./item-open").then((m) => m.ItemOpen), { loading: () => <LoadingBlock /> })

/** Rows shown before "Show all": the worst first, so the ones to look at are always in the first screen. */
export const LIST_CAP = 8

const listed = (t: Tally) => t.ok + t.missing + t.over + t.cant
const AGAINST = "than the week before"

/** What went missing in dollars against the week before: more missing is the bad direction. */
function dollarsVs(now: number | null, before: Tally | null): Vs | undefined {
  const was = before ? missingDollars(before) : null
  if (now === null || was === null) return undefined
  const d = Math.round(now) - Math.round(was)
  if (d === 0) return { change: "", tone: "flat", against: "Same as the week before" }
  return d > 0 ? { change: `${usdWords(d)} more`, tone: "down", against: AGAINST } : { change: `${usdWords(d)} less`, tone: "up", against: AGAINST }
}

/** Items that add up against the week before: more is the good direction. */
function okVs(now: Tally, before: Tally | null): Vs | undefined {
  if (!before) return undefined
  const d = now.ok - before.ok
  if (d === 0) return { change: "", tone: "flat", against: "Same as the week before" }
  return d > 0 ? { change: `${d} more`, tone: "up", against: AGAINST } : { change: `${-d} fewer`, tone: "down", against: AGAINST }
}

/**
 * The Made Plain head of a store's week (DESIGN.md "Page layout" 1): the one
 * sentence, what went missing in dollars and how many items add up, each
 * against the week before when there is one, then who took the inventory and
 * Refresh. With no week yet it says why and offers to start one.
 */
export function PlainHead({ week, storeId }: { week: PlainWeek | null; storeId: string }) {
  const to = useInv()
  if (!week) {
    return (
      <div className="ip-plain">
        <Answer>
          Nothing to add up yet.
          <small>A week runs from one finished inventory to the next, so this store needs two before its figures show.</small>
        </Answer>
        <ButtonRow>
          <ButtonLink variant="primary" href={to("/dashboard/count/walk", { store: storeId })}>Start an inventory</ButtonLink>
        </ButtonRow>
      </div>
    )
  }
  const t = week.tally
  const dollars = missingDollars(t)
  return (
    <div className="ip-plain">
      <Answer>{storeSentence({ store: week.store, latest: week.latest, tally: t, before: week.before })}</Answer>
      <BigNumbers>
        <BigNumber
          label={week.latest ? "Missing last week" : "Missing that week"}
          value={dollars === null ? null : usdWords(dollars)}
          missing={dollars === null ? "The missing items have no price yet" : undefined}
          vs={dollarsVs(dollars, week.before)}
        />
        <BigNumber label="Items that add up" value={`${t.ok} of ${listed(t)}`} vs={okVs(t, week.before)} />
      </BigNumbers>
      <div className="ip-fresh">
        <span className="ip-who">{whoWords(week.who)}</span>
        <Freshness />
      </div>
    </div>
  )
}

/** The Made Plain head before its figures: the same blocks, each holding the height it will have. */
export function PlainHeadLoading() {
  return (
    <div className="ip-plain">
      <p className="cu-answer"><span className="ih-sk ih-sk--say" /><span className="ih-sk ih-sk--say ih-sk--half" /></p>
      <div className="cu-bigs">
        <div className="cu-bigs__in">
          {["Missing last week", "Items that add up"].map((label) => (
            <div key={label} className="cu-big">
              <span className="cu-big__label">{label}</span>
              <span className="cu-big__value"><span className="ih-sk ih-sk--big" /></span>
              <span className="cu-big__vs">&nbsp;</span>
            </div>
          ))}
        </div>
      </div>
      <div className="ip-fresh"><span className="ip-who">&nbsp;</span></div>
    </div>
  )
}

/**
 * How it adds up: the "Did this move?" questions (at most three, on the
 * latest week), four filter tiles, the bar's key, then every item on the
 * list worst first, each with its photo, its bar, its figures and its
 * status. Tapping an item opens it in place.
 */
export function AddsUp({ week }: { week: PlainWeek | null }) {
  const [filter, setFilter] = useState<PlainStatus | null>(null)
  const [all, setAll] = useState(false)
  const [open, setOpen] = useState<string | null>(null)
  if (!week) return <p className="ih-body">Every item shows here once this store has two finished inventories.</p>
  const list = filter ? week.rows.filter((r) => r.figs.tag === filter) : week.rows
  const shown = all ? list : list.slice(0, LIST_CAP)
  return (
    <div className="ip-adds">
      <MoveHints hints={week.hints} />
      <Rise className="ip-tiles">
        {STATUS_TILES.map((k) => (
          <button
            key={k}
            type="button"
            className="cu-tile ip-tile"
            data-status={k}
            aria-pressed={filter === k}
            onClick={() => {
              setFilter(filter === k ? null : k)
              setAll(false)
            }}
          >
            <span className="cu-tile__label">{STATUS_WORDS[k]}</span>
            <span className="cu-tile__value">{week.tally[k]}</span>
            <span className="cu-tile__sub">{week.before ? `${week.before[k]} the week before` : "\u00a0"}</span>
          </button>
        ))}
      </Rise>
      <BarKey><span className="ip-key__tip">Tap an item for the sum, the other stores and its past weeks.</span></BarKey>
      <ul className="ip-list" aria-label={filter ? STATUS_WORDS[filter] : "Every item on the list"}>
        {shown.map((r, i) => (
          <ItemRow key={r.id} row={r} i={i} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} week={week} />
        ))}
      </ul>
      {list.length === 0 ? <p className="ih-body">No item is {filter ? STATUS_WORDS[filter].toLowerCase() : "on the list"} this week.</p> : null}
      {list.length > LIST_CAP ? (
        <ButtonRow>
          <Button variant="quiet" onClick={() => setAll(!all)}>{all ? "Show the first eight" : `Show all ${list.length}`}</Button>
        </ButtonRow>
      ) : null}
    </div>
  )
}

function ItemRow({ row, i, open, onToggle, week }: { row: PlainRow; i: number; open: boolean; onToggle: () => void; week: PlainWeek }) {
  const panel = useId()
  const { figs, unit } = row
  return (
    <li className="ip-item" data-open={open ? "" : undefined} data-status={figs.tag} style={{ "--i": Math.min(i, 8) } as CSSProperties}>
      <button type="button" className="ip-item__btn" aria-expanded={open} aria-controls={panel} onClick={onToggle}>
        <Photo rawName={row.rawName} name={row.name} ingredientId={row.id} hasPhoto={row.hasPhoto} />
        <span className="ip-item__name">
          <b>{row.name}</b>
          <small>{hadWords(figs, unit)}</small>
        </span>
        {figs.tag === "cant" ? <span className="ip-item__why">{figs.reason}</span> : <StackBar shares={row.bar} figs={figs} unit={unit?.noun ?? ""} />}
        <span className="ip-item__nums">{figs.tag === "cant" ? null : <Figures figs={figs} />}</span>
        <span className="ip-item__status"><PlainPill status={figs.tag} /></span>
      </button>
      <div id={panel} className="ip-open" hidden={!open}>
        {/* Keyed by its moves: a move or an undo reads the other stores and the weeks again. */}
        {open ? <ItemOpen key={[...row.moves, ...row.since].map((m) => m.id).join(",")} row={row} week={week} /> : null}
      </div>
    </li>
  )
}

/** How it adds up before its figures: the four tiles, the key and the first rows, each holding its place. */
export function AddsUpLoading() {
  return (
    <div className="ip-adds">
      <span className="sr-only" role="status">Loading</span>
      <div className="ip-tiles">
        {STATUS_TILES.map((k) => (
          <div key={k} className="cu-tile ip-tile" data-status={k}>
            <span className="cu-tile__label">{STATUS_WORDS[k]}</span>
            <span className="cu-tile__value">&nbsp;</span>
            <span className="cu-tile__sub">&nbsp;</span>
          </div>
        ))}
      </div>
      <BarKey><span className="ip-key__tip">Tap an item for the sum, the other stores and its past weeks.</span></BarKey>
      <ul className="ip-list">
        {[0, 1, 2, 3, 4].map((n) => (
          <li key={n} className="ip-item">
            <span className="ip-item__btn">
              <span className="ih-img" />
              <span className="ip-item__name"><span className="ih-sk ih-sk--name" /><span className="ih-sk ih-sk--line" /></span>
              <span className="ip-bar ip-bar--none" />
              <span className="ip-item__nums"><span className="ih-sk ih-sk--sub" /></span>
              <span className="ip-item__status"><span className="ih-sk ih-sk--pill" /></span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  )
}
