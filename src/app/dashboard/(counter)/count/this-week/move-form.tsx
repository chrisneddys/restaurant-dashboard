"use client"

import { useEffect, useRef, useState } from "react"
import type { PlainRow, PlainStore, PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import { moveNote, planMove, type MoveWhen } from "@/lib/counter/inventory-moves"
import { inUnit, qtyWords, typedWords } from "@/lib/counter/inventory-plain"
import { Acts, Btn, ListHead, Stepper } from "../kit/bits"
import { useMoves } from "./use-moves"

/** Far enough ahead that every open stretch reaches past any week (the note needs no clock). */
const LATER = new Date(8.64e15)
const dates = (iso: ReadonlyArray<string> | undefined) => (iso ?? []).map((d) => new Date(d))

/**
 * "Moved to another store": which item (when not opened from one), which
 * store, how many of each box, and when. The boxes are the ones the inventory
 * is entered in, so nobody does the sum. The note under the button says where
 * the move will show, by the rule the server saves it by (`planMove`). On the
 * store's latest week it starts on "Since the last inventory", since what was
 * carried after an inventory was on that inventory's shelf.
 */
export function MoveForm({ week, row: given, onClose }: { week: PlainWeek; row?: PlainRow; onClose: () => void }) {
  const choices = given ? [] : week.rows.filter((r) => r.boxes && r.unit).sort((a, b) => a.name.localeCompare(b.name))
  const [id, setId] = useState(given?.id ?? "")
  const [to, setTo] = useState<PlainStore | null>(week.others[0] ?? null)
  const [values, setValues] = useState<Record<number, number>>({})
  const [when, setWhen] = useState<MoveWhen>(week.latest ? "since" : "week")
  const { move, busy } = useMoves()
  const box = useRef<HTMLElement>(null)
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" })
    box.current?.focus({ preventScroll: true })
  }, [])

  const row = given ?? choices.find((r) => r.id === id) ?? null
  const boxes = row?.boxes ?? null
  const unit = row?.unit ?? null
  const layers = boxes?.layers ?? []
  const parts = layers.flatMap((l) => ((values[l.index] ?? 0) > 0 ? [{ label: l.label, qty: values[l.index] }] : []))
  const said = unit && parts.length > 0 ? typedWords(parts, unit) : null
  const total = layers.reduce((n, l) => n + (values[l.index] ?? 0) * l.per, 0)
  const placed = to ? planMove({ when, sender: dates(week.plan.own), end: week.plan.end, receiver: dates(week.plan.others[to.id]), now: LATER }) : null
  const note = to && placed ? moveNote({ when, lands: placed.lands, from: week.store, to: to.name, toHasInventory: (week.plan.others[to.id] ?? []).length > 0 }) : null
  const step = (i: number, by: number) => setValues((v) => ({ ...v, [i]: Math.max(0, Math.min(999, (v[i] ?? 0) + by)) }))
  const save = () => {
    if (!row || !boxes || !to || !said) return
    move({
      fromStoreId: week.storeId, toStoreId: to.id, ingredientId: row.id, countItemId: boxes.countItemId,
      values: Array.from({ length: boxes.size }, (_, i) => values[i] ?? 0), weekId: week.countId, when, source: "button",
    }, `${said} moved to ${to.name}`, onClose)
  }
  const pick = (w: MoveWhen, label: string, off = false) => <Btn aria-pressed={when === w} disabled={off} onClick={() => setWhen(w)}>{label}</Btn>

  return (
    <section className="invw-form inv-in" ref={box} tabIndex={-1} aria-label="Add a move">
      <ListHead>{given ? `Move ${given.name.toLowerCase()}` : "Add a move"}</ListHead>
      {given ? null : (
        <label className="invw-pick">
          What moved
          <select value={id} onChange={(e) => { setId(e.target.value); setValues({}) }}>
            <option value="">Pick an item</option>
            {choices.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </label>
      )}
      <div role="group" aria-label="The store it went to">
        <p>From {week.store} to</p>
        <div className="invw-picks">{week.others.map((s) => <Btn key={s.id} aria-pressed={to?.id === s.id} onClick={() => setTo(s)}>{s.name}</Btn>)}</div>
      </div>
      {unit ? layers.map((l) => (
        <div key={l.index} className="invw-form__n">
          <b>{l.label}</b>
          <Stepper label={l.label.toLowerCase()} value={values[l.index] ?? 0} unit={qtyWords(inUnit((values[l.index] ?? 0) * l.per * unit.per, unit), unit)} min={!values[l.index]} onLess={() => step(l.index, -1)} onMore={() => step(l.index, 1)} />
        </div>
      )) : null}
      <div role="group" aria-label="When it was moved">
        <p>When</p>
        <div className="invw-picks">
          {pick("since", "Since the last inventory")}
          {pick("week", `Week ending ${week.endLabel}`)}
          {pick("before", "The week before", !week.lastLabel)}
        </div>
      </div>
      <Acts>
        <Btn go disabled={busy || !said || !to} aria-busy={busy || undefined} onClick={save}>{said && to && unit ? `Move ${said} to ${to.name}` : row ? "Pick how many" : "Pick an item"}</Btn>
        <Btn onClick={onClose}>Cancel</Btn>
      </Acts>
      {said && unit && layers.length > 1 ? <p className="invw-note" aria-live="polite">{qtyWords(inUnit(total * unit.per, unit), unit)} in all.</p> : null}
      {note ? <p className="invw-note">{note}</p> : null}
    </section>
  )
}
