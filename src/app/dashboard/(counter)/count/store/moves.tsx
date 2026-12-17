"use client"

import { useState, type CSSProperties } from "react"
import dynamic from "next/dynamic"
import { LoadingBlock } from "@/components/counter"
import { actMarks, useAct } from "@/components/counter/ui/act"
import type { PlainRow, PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import { dismissMoveHint, recordMove, undoMove } from "@/lib/counter/actions/inventory-moves"
import { hintAsk, hintTitle, moveLine, type MoveHint } from "@/lib/counter/inventory-moves"
import { num } from "@/lib/counter/inventory-plain"
import { Photo, Rise } from "../inventory-ui"

/**
 * Moves between stores on one store's screen (owner-approved mock,
 * 2026-12-17): the "Did this move?" questions at the top of How it adds up,
 * and inside an opened item, under its sum, each move with Undo and the
 * "Moved to another store" button. The sheet the button opens is its own
 * chunk, loaded on the first press, so the store screen's first load does not
 * carry it.
 */

const MoveSheet = dynamic(() => import("./move-sheet").then((m) => m.MoveSheet), { ssr: false, loading: () => <LoadingBlock /> })

const failed = (error: string | null) => (error === "network" ? "That didn't save. Try again." : error)

/** The questions, one card each: the two stores' figures in their colours, Yes and No. */
export function MoveHints({ hints }: { hints: ReadonlyArray<MoveHint> }) {
  if (hints.length === 0) return null
  return (
    <div className="ip-hints">
      {hints.map((h, i) => (
        <HintCard key={h.key} hint={h} i={i} />
      ))}
    </div>
  )
}

function HintCard({ hint: h, i }: { hint: MoveHint; i: number }) {
  const { act, stateOf, busy, error } = useAct()
  const noun = h.unit.noun
  return (
    <Rise i={i} className="ip-hint">
      <section aria-label={hintTitle(h)}>
        <p className="ip-hint__k">Did this move?</p>
        <div className="ip-hint__top">
          <Photo rawName={h.rawName} name={h.name} ingredientId={h.ingredientId} hasPhoto={h.hasPhoto} />
          <h3 className="ih-t20">{hintTitle(h)}</h3>
        </div>
        <div className="ip-hint__two">
          <span className="ip-hint__mini" style={{ "--c": h.from.accent } as CSSProperties}>
            {h.from.name}
            <b>{num(h.missing)} missing</b>
            <small>{noun}</small>
          </span>
          <span className="ip-hint__mini" style={{ "--c": h.to.accent } as CSSProperties}>
            {h.to.name}
            <b>{num(h.extra)} extra</b>
            <small>{noun}</small>
          </span>
        </div>
        <p className="ih-t14">{hintAsk(h)}</p>
        {error ? <p className="ih-status" data-tone="bad" role="alert">{failed(error)}</p> : null}
        <div className="ip-hint__btns">
          <button
            type="button"
            className="ih-btn ih-btn--pri ih-btn--grow"
            disabled={busy}
            {...actMarks(stateOf("yes"))}
            onClick={() =>
              act("yes", () =>
                recordMove({
                  fromStoreId: h.from.id,
                  toStoreId: h.to.id,
                  ingredientId: h.ingredientId,
                  countItemId: h.suggest.countItemId,
                  values: h.suggest.values,
                  weekId: null,
                  when: "this",
                  source: "hint",
                  at: h.at,
                }),
              )
            }
          >
            Yes, {h.suggest.words}
          </button>
          <button
            type="button"
            className="ih-btn ih-btn--grow"
            disabled={busy}
            {...actMarks(stateOf("no"))}
            onClick={() =>
              act("no", () => dismissMoveHint({ fromStoreId: h.from.id, toStoreId: h.to.id, ingredientId: h.ingredientId, weekKey: h.weekKey }))
            }
          >
            No
          </button>
        </div>
      </section>
    </Rise>
  )
}

/**
 * Under an opened item's sum: one line per move ("5 cases to Glendale · Tue,
 * by Chris · Undo") and the button that opens the sheet. The button shows
 * only when the item has a box to enter a move in and there is another store.
 */
export function ItemMoves({ row, week }: { row: PlainRow; week: Pick<PlainWeek, "store" | "storeId" | "countId" | "label" | "lastLabel" | "others"> }) {
  const [opened, setOpened] = useState(false)
  const [open, setOpen] = useState(false)
  const { act, stateOf, busy, error } = useAct()
  const canMove = row.boxes !== null && row.unit !== null && week.others.length > 0
  if (row.moves.length === 0 && !canMove) return null
  return (
    <div className="ip-moves">
      {row.moves.length > 0 ? (
        <ul className="ip-moves__list" aria-label="Moved between stores">
          {row.moves.map((m) => (
            <li key={m.id} className="ip-moves__line" style={{ "--c": m.store.accent } as CSSProperties}>
              <span>
                <span aria-hidden="true">⇄ </span>
                {moveLine(m)}
              </span>
              <button
                type="button"
                className="ih-link"
                disabled={busy}
                {...actMarks(stateOf(m.id))}
                onClick={() => act(m.id, () => undoMove({ moveId: m.id }))}
                aria-label={`Undo: ${moveLine(m)}`}
              >
                Undo
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="ih-status" data-tone="bad" role="alert">{failed(error)}</p> : null}
      {canMove ? (
        <button
          type="button"
          className="ih-btn ih-btn--block ip-moves__btn"
          onClick={() => {
            setOpened(true)
            setOpen(true)
          }}
        >
          <span aria-hidden="true">⇄</span> Moved to another store
        </button>
      ) : null}
      {opened ? <MoveSheet open={open} onClose={() => setOpen(false)} row={row} week={week} /> : null}
    </div>
  )
}
