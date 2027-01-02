"use client"

import { useState } from "react"
import { UnitPic } from "@/app/checks/[code]/inventory/unit-art"
import type { SetupItem } from "@/lib/counter/adapters/count"
import { addRow, boxName, choicesFor, dropRow, holdsWords, insideWord, isSingle, oneBox, renameRow, setQty, stepQty, type SizeRow } from "@/lib/counter/item-sizes"
import { Acts, Btn, ListHead } from "../kit/bits"
import { Icon } from "../kit/icons"
import { MAX_LAYERS } from "@/lib/counter/count-layers"

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** Less, the size (it can be typed too), more. Nothing here saves. */
function SizeStep({ rows, i, item, onRows }: { rows: SizeRow[]; i: number; item: SetupItem; onRows: (r: SizeRow[]) => void }) {
  const r = rows[i]
  const n = Number(r.qty)
  const label = `how much one ${oneBox(r.label, item)} holds`
  return (
    <span className="inv-step" role="group" aria-label={cap(label)}>
      <button type="button" disabled={r.qty.trim() === "" || !(n > 1)} aria-label={`One less, ${label}`} onClick={() => onRows(stepQty(rows, i, -1))}><Icon name="minus" /></button>
      <label className="ini-qty">
        <input inputMode="decimal" autoComplete="off" value={r.qty} placeholder="?" aria-label={cap(label)} onChange={(e) => onRows(setQty(rows, i, e.target.value.replace(",", ".")))} />
        <small>{insideWord(r.of, n, rows, item)}</small>
      </label>
      <button type="button" aria-label={`One more, ${label}`} onClick={() => onRows(stepQty(rows, i, 1))}><Icon name="plus" /></button>
    </span>
  )
}

/** The item's boxes, biggest first, each saying how much of the next one it holds. */
export function Sizes({ item, rows, onRows }: { item: SetupItem; rows: SizeRow[]; onRows: (r: SizeRow[]) => void }) {
  const [editing, setEditing] = useState(false)
  return (
    <>
      <ListHead aside="Changes every page at once">Boxes on the shelf</ListHead>
      <div className="ini-boxes">
        {rows.map((r, i) => {
          const single = isSingle(r, item)
          const choices = choicesFor(rows, i, item.units)
          return (
            <div key={r.key} className="ini-box inv-in" data-need={r.qty.trim() === "" || undefined}>
              <UnitPic className="ini-box__pic" label={r.label} />
              <span className="inv-x">
                <b>{single ? boxName(r.label, item) : `One ${oneBox(r.label, item) || "box"}`}</b>
                <small>{holdsWords(rows, i, item)}</small>
              </span>
              {single && !editing ? null : <SizeStep rows={rows} i={i} item={item} onRows={onRows} />}
              {editing ? (
                <span className="ini-edit">
                  <label>Called<input value={r.label} maxLength={40} placeholder="Cases" onChange={(e) => onRows(renameRow(rows, i, e.target.value))} /></label>
                  <label>
                    Holds
                    <select value={choices.includes(r.of) ? r.of : ""} onChange={(e) => onRows(rows.map((x, j) => (j === i ? { ...x, of: e.target.value } : x)))}>
                      {choices.includes(r.of) ? null : <option value="">Pick one</option>}
                      {choices.map((c) => <option key={c} value={c}>{insideWord(c, 2, rows, item)}</option>)}
                    </select>
                  </label>
                  {rows.length > 1 ? <Btn quiet onClick={() => onRows(dropRow(rows, i))}>Remove</Btn> : null}
                </span>
              ) : null}
            </div>
          )
        })}
      </div>
      <Acts>
        {rows.length < MAX_LAYERS ? <Btn icon="plus" onClick={() => { onRows(addRow(rows, item)); setEditing(true) }}>Add a bigger box</Btn> : null}
        <Btn aria-pressed={editing} onClick={() => setEditing((v) => !v)}>{editing ? "Done changing" : "Change the boxes"}</Btn>
      </Acts>
      <p className="mut ini-note">Recipes use {item.unitWord}. If you don&rsquo;t know a size, leave it empty.</p>
    </>
  )
}
