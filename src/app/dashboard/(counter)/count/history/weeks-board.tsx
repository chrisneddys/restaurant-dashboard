"use client"

import { Fragment, type CSSProperties } from "react"
import type { PlainStore } from "@/lib/counter/adapters/inventory-plain"
import type { BoardCell, BoardWeek, InventoryBoard } from "@/lib/counter/inventory-board"
import { judgedAny, mostMissing, tintOf } from "@/lib/counter/inventory-history"
import { missingDollars, usdWords } from "@/lib/counter/inventory-plain"
import { Btn } from "../kit/bits"

/** What a cell says, how it is tinted, and the same in a sentence. `quiet`: words, not a figure. */
function cellSays(c: BoardCell | undefined, most: number): { text: string; say: string; tone: string; quiet?: boolean } {
  if (!c || c.kind === "none") return { text: "Not counted", say: "not counted", tone: "none", quiet: true }
  if (c.kind === "open") {
    return c.countId
      ? { text: `${c.done} of ${c.total}`, say: `${c.done} of ${c.total} items entered so far`, tone: "now" }
      : { text: "Not started", say: "not started", tone: "now", quiet: true }
  }
  if (c.kind === "first") return { text: "First one", say: "the first inventory, nothing to compare it with", tone: "now", quiet: true }
  if (!judgedAny(c)) return { text: "Can\u2019t tell yet", say: "can\u2019t tell yet", tone: "now", quiet: true }
  const d = missingDollars(c.tally)
  if (d === null) return { text: "No prices", say: "no prices yet", tone: "now", quiet: true }
  return { text: usdWords(d), say: `${usdWords(d)} missing`, tone: tintOf(d, most) }
}

/** Every inventory: a row a week, newest first, a column a store. The outline slides to the picked one. */
export function WeeksBoard({ board, others, older, picked, onPick, onOlder }: {
  board: InventoryBoard
  /** How many inventories are not on the board. */
  others: number
  older: boolean
  picked: { week: BoardWeek; store: PlainStore } | null
  onPick: (week: string, store: string) => void
  onOlder: () => void
}) {
  const weeks = [...board.weeks].reverse()
  const most = mostMissing(board)
  const row = picked ? weeks.findIndex((w) => w.key === picked.week.key) : -1
  const col = picked ? board.stores.findIndex((s) => s.id === picked.store.id) : -1
  return (
    <div className="invh-w">
      <div className="invh-g" role="group" aria-label="Every inventory by week and store" style={{ "--n": board.stores.length, "--w": weeks.length, "--c": Math.max(0, col), "--r": Math.max(0, row) } as CSSProperties}>
        <span />
        {board.stores.map((s) => <span key={s.id} className="invh-g__s">{s.name}</span>)}
        {weeks.map((w, r) => (
          <Fragment key={w.key}>
            <span>{w.end}</span>
            {board.stores.map((s, c) => {
              const x = cellSays(w.cells[s.id], most)
              return (
                <button key={s.id} type="button" className="inv-in" data-cell={x.tone} style={{ "--d": r + c } as CSSProperties} aria-pressed={r === row && c === col} aria-label={`${s.name}, week ending ${w.end}: ${x.say}`} onClick={() => onPick(w.key, s.id)}>
                  {x.quiet ? <small>{x.text}</small> : <b>{x.text}</b>}
                </button>
              )
            })}
          </Fragment>
        ))}
        {row >= 0 && col >= 0 ? <i className="invh-g__at" aria-hidden="true" /> : null}
      </div>
      {others > 0 ? (
        <Btn quiet aria-pressed={older} onClick={onOlder}>{others} older or unfinished {others === 1 ? "inventory" : "inventories"}</Btn>
      ) : null}
    </div>
  )
}
