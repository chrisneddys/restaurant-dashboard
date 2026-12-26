"use client"

import { useState } from "react"
import type { PlainRow, PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import { hintAsk, type MoveHint, type PlainMove } from "@/lib/counter/inventory-moves"
import { num } from "@/lib/counter/inventory-plain"
import { weekdayDay } from "@/lib/counter/when"
import { Acts, Btn, Empty, ListHead } from "../kit/bits"
import { Photo } from "../photo"
import { MoveForm } from "./move-form"
import { useMoveAnswer, useMoves } from "./use-moves"

/** Moves before "Show all". */
const CAP = 8

/** A store's moves: what looks like one, what was moved that week, what has moved since, and adding one. */
export function MovesTab({ week }: { week: PlainWeek }) {
  const [adding, setAdding] = useState(false)
  const canAdd = week.others.length > 0 && week.rows.some((r) => r.boxes && r.unit)
  const all = week.rows.flatMap((row) => row.moves.map((m) => ({ row, m })))
  const since = week.rows.flatMap((row) => row.since.map((m) => ({ row, m })))
  return (
    <>
      {week.hints.map((h) => <Question key={h.key} hint={h} />)}
      <ListHead>Moved this week</ListHead>
      <MoveList list={all} />
      {all.length === 0 ? <Empty>Nothing was moved to or from {week.store}.</Empty> : null}
      {since.length > 0 ? (
        <>
          <ListHead>Since the last inventory</ListHead>
          <MoveList list={since} />
          <p className="invw-note">These go in the next week each store finishes.</p>
        </>
      ) : null}
      {adding ? <MoveForm week={week} onClose={() => setAdding(false)} /> : canAdd ? <Acts><Btn icon="plus" onClick={() => setAdding(true)}>Add a move</Btn></Acts> : null}
    </>
  )
}

function Question({ hint: h }: { hint: MoveHint }) {
  const { yes, no, busy } = useMoveAnswer()
  return (
    <section className="invw-q inv-in" aria-label={`Did ${h.name} move?`}>
      <div className="invw-q__go">
        <span>{h.from.name}<small>{num(h.missing)} missing</small></span>
        <span className="invw-q__ln" aria-hidden="true"><Photo rawName={h.rawName} name={h.name} ingredientId={h.ingredientId} hasPhoto={h.hasPhoto} lg /></span>
        <span>{h.to.name}<small>{num(h.extra)} extra</small></span>
      </div>
      <p>{hintAsk(h)}</p>
      <Acts>
        <Btn go disabled={busy} onClick={() => yes(h)}>Yes, {h.suggest.words}</Btn>
        <Btn disabled={busy} onClick={() => no(h)}>No</Btn>
      </Acts>
    </section>
  )
}

function MoveList({ list }: { list: ReadonlyArray<{ row: PlainRow; m: PlainMove }> }) {
  const [all, setAll] = useState(false)
  const { undo, busy } = useMoves()
  const shown = all ? list : list.slice(0, CAP)
  return (
    <>
      {shown.map(({ row, m }) => {
        const said = `${m.words} ${m.dir === "out" ? "to" : "from"} ${m.store.name}`
        return (
          <div key={m.id} className="inv-i inv-in" data-fact="">
            <Photo rawName={row.rawName} name={row.name} ingredientId={row.id} hasPhoto={row.hasPhoto} lg />
            <span className="inv-x"><b>{row.name}</b><small>{said}, added {weekdayDay(new Date(m.saidAt))}{m.by ? ` by ${m.by}` : ""}</small></span>
            <Btn disabled={busy} aria-label={`Undo: ${row.name}, ${said}`} onClick={() => undo(m.id)}>Undo</Btn>
          </div>
        )
      })}
      {shown.length < list.length ? <Acts><Btn onClick={() => setAll(true)}>Show all {list.length}</Btn></Acts> : null}
    </>
  )
}

/** Under an opened item: its moves with Undo, and "Moved to another store". */
export function ItemMoves({ row, week }: { row: PlainRow; week: PlainWeek }) {
  const [adding, setAdding] = useState(false)
  const canMove = row.boxes !== null && row.unit !== null && week.others.length > 0
  const list = [...row.moves, ...row.since]
  if (list.length === 0 && !canMove) return null
  return (
    <>
      {list.length > 0 ? <ListHead>Moved between stores</ListHead> : null}
      <MoveList list={list.map((m) => ({ row, m }))} />
      {row.since.length > 0 ? <p className="invw-note">What moved since the last inventory is not in this sum. The next week each store finishes takes it in.</p> : null}
      {adding ? <MoveForm week={week} row={row} onClose={() => setAdding(false)} /> : canMove ? <Acts><Btn onClick={() => setAdding(true)}>Moved to another store</Btn></Acts> : null}
    </>
  )
}
