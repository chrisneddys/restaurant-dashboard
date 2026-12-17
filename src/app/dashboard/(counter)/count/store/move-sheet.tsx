"use client"

import { useRef, useState, type CSSProperties } from "react"
import { actMarks, useAct } from "@/components/counter/ui/act"
import type { PlainRow, PlainStore, PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import { recordMove } from "@/lib/counter/actions/inventory-moves"
import { moveNote, planMove, type MoveWhen } from "@/lib/counter/inventory-moves"
import { inUnit, qtyWords, typedWords } from "@/lib/counter/inventory-plain"
import { Sheet } from "../inventory-ui"

/**
 * "Moved to another store" (owner-approved mock, 2026-12-17): which store,
 * how many cases and bags, and when: since the last inventory, the week on
 * screen or the week before it (`MoveWhen`). On the store's latest week it
 * starts on "Since the last inventory", since stock carried after an
 * inventory was on that inventory's shelf; on an older week, on that week.
 * The note under the button says where the move will show, by the rule the
 * server saves it by (`planMove`), and says so when the other store's figures
 * will not take it in. The same boxes as the
 * inventory walk (the item's CountItem layers), so nobody types buns or does
 * the sum: "= 360 buns" is worked out as the steps are pressed. A phone gets
 * the shell's bottom sheet, the desk a dialog (`Sheet`). Loaded only when the
 * button is first pressed (`next/dynamic` in `moves.tsx`).
 *
 * The save is one server action (`recordMove`) that re-reads the section
 * once; the sheet closes when it lands and the sum shows the move at both
 * stores. The button is off while it saves, and a second tap before the
 * screen catches up is dropped here; the server saves a repeat once too.
 */

/** Far enough ahead that every open stretch reaches past any week (the note needs no clock). */
const LATER = new Date(8.64e15)
const dates = (iso: ReadonlyArray<string> | undefined) => (iso ?? []).map((d) => new Date(d))

export type SheetWeek = Pick<PlainWeek, "store" | "storeId" | "countId" | "label" | "lastLabel" | "endLabel" | "latest" | "others" | "plan">
export function MoveSheet({
  open,
  onClose,
  row,
  week,
}: {
  open: boolean
  onClose: () => void
  row: PlainRow
  week: SheetWeek
}) {
  const boxes = row.boxes
  const unit = row.unit
  const [to, setTo] = useState<PlainStore | null>(week.others[0] ?? null)
  const [values, setValues] = useState<number[]>(() => Array.from({ length: boxes?.size ?? 0 }, () => 0))
  const [when, setWhen] = useState<MoveWhen>(week.latest ? "since" : "week")
  const { act, stateOf, error } = useAct()
  const sending = useRef(false)
  if (!boxes || !unit) return null
  const placed = to ? planMove({ when, sender: dates(week.plan.own), end: week.plan.end, receiver: dates(week.plan.others[to.id]), now: LATER }) : null
  const note = to && placed ? moveNote({ when, lands: placed.lands, from: week.store, to: to.name, toHasInventory: (week.plan.others[to.id] ?? []).length > 0 }) : null
  const total = boxes.layers.reduce((t, l) => t + (values[l.index] ?? 0) * l.per, 0)
  const parts = boxes.layers.flatMap((l) => ((values[l.index] ?? 0) > 0 ? [{ label: l.label, qty: values[l.index] }] : []))
  const said = parts.length > 0 ? typedWords(parts, unit) : null
  const step = (index: number, by: number) =>
    setValues((v) => v.map((n, i) => (i === index ? Math.max(0, Math.min(999, n + by)) : n)))
  const name = row.name.toLowerCase()
  const save = () => {
    if (sending.current) return
    sending.current = true
    act(
      "move",
      () =>
        recordMove({
          fromStoreId: week.storeId,
          toStoreId: to!.id,
          ingredientId: row.id,
          countItemId: boxes.countItemId,
          values,
          weekId: week.countId,
          when,
          source: "button",
        }),
      {
        onDone: () => {
          sending.current = false
          onClose()
        },
        onFailed: () => {
          sending.current = false
        },
      },
    )
  }
  return (
    <Sheet open={open} onClose={onClose} title={`Move ${name}`} sub={<span className="ih-t14">From {week.store} to another store</span>}>
      <div className="ip-mv">
        <p className="ih-cap">From {week.store} to</p>
        <div className="ip-mv__picks" role="group" aria-label="The store it went to">
          {week.others.map((s) => (
            <button
              key={s.id}
              type="button"
              className="ip-mv__pick"
              style={{ "--c": s.accent } as CSSProperties}
              aria-pressed={to?.id === s.id}
              onClick={() => setTo(s)}
            >
              {s.name}
            </button>
          ))}
        </div>
        {boxes.layers.map((l) => (
          <div key={l.index} className="ip-mv__row">
            <p className="ih-cap">{l.label}</p>
            <div className="ih-step ip-mv__step">
              <button type="button" aria-label={`One less of ${l.label.toLowerCase()}`} onClick={() => step(l.index, -1)}>−</button>
              <output aria-live="polite" aria-label={`${l.label}: ${values[l.index] ?? 0}`}><b>{values[l.index] ?? 0}</b></output>
              <button type="button" aria-label={`One more of ${l.label.toLowerCase()}`} onClick={() => step(l.index, 1)}>+</button>
            </div>
          </div>
        ))}
        <p className="ip-mv__eq" aria-live="polite">= {qtyWords(inUnit(total * unit.per, unit), unit)}</p>
        <p className="ih-cap">When</p>
        <div className="ip-mv__picks" role="group" aria-label="When it was moved">
          <button type="button" className="ip-mv__when" aria-pressed={when === "since"} onClick={() => setWhen("since")}>
            Since the last inventory<small>Goes in the next week</small>
          </button>
          <button type="button" className="ip-mv__when" aria-pressed={when === "week"} onClick={() => setWhen("week")}>
            {`Week ending ${week.endLabel}`}<small>{week.label}</small>
          </button>
          <button type="button" className="ip-mv__when" aria-pressed={when === "before"} disabled={!week.lastLabel} onClick={() => setWhen("before")}>
            The week before<small>{week.lastLabel ?? "No inventory before"}</small>
          </button>
        </div>
        {error ? <p className="ih-status" data-tone="bad" role="alert">{error === "network" ? "That didn't save. Try again." : error}</p> : null}
        <button
          type="button"
          className="ih-btn ih-btn--pri ih-btn--block"
          disabled={!to || !said || stateOf("move") === "busy"}
          onClick={save}
          {...actMarks(stateOf("move"))}
        >
          {said && to ? `Move ${said} to ${to.name}` : to ? `Pick how many went to ${to.name}` : "No other store to move it to"}
        </button>
        {note ? <p className="ih-t14 ip-mv__note">{note}</p> : null}
      </div>
    </Sheet>
  )
}
