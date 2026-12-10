"use client"

import { useState } from "react"
import Link from "next/link"
import { useSurfaceHref } from "@/components/counter"
import { useAct } from "@/components/counter/ui"
import { logWaste } from "@/lib/counter/actions/count"
import { WASTE_REASONS, fmtQty, showQty, type WasteReason } from "@/lib/counter/count-layers"
import { failSay, saveSay, usd, wasteSay, type WasteBoard } from "@/lib/counter/inventory-home"
import { isThrownOut } from "@/lib/counter/waste-reasons"
import { Photo, Sheet } from "../inventory-ui"

/**
 * What this sheet logs: food thrown out. Theft and a vendor return are not
 * waste and the Waste page says so; they are not offered here.
 */
const REASONS = WASTE_REASONS.filter((r) => isThrownOut(r.id))

/**
 * The Log waste sheet: where, what (by photo), why, how much, and a Save
 * button that reads back what it will save and at which store. With All
 * picked in the store bar no store is chosen for the reader: Save stays off,
 * saying "Pick a store first", until one is. It writes through `logWaste`, the action the
 * waste log has always used: the amount is saved in the item's own unit, which
 * is what "Not accounted for" takes off before it calls anything short.
 *
 * The first eight items of the inventory list are offered as tiles; the box
 * under them finds any of the rest.
 */
const PICKS = 8

export function LogSheet({
  board, open, onClose, storeId, onSaved,
}: {
  board: WasteBoard
  open: boolean
  onClose: () => void
  /** The store picked in the bar. Null for All: the sheet then asks, and saves nothing until a store is picked. */
  storeId: string | null
  /** A saved entry, in words and with its id, for the screen's confirmation and its Undo. */
  onSaved: (saved: { id: string | null; store: string; what: string }) => void
}) {
  const href = useSurfaceHref()
  const { act, stateOf } = useAct()
  // With one store there is nothing to pick. With several and All in the bar, nothing is picked for the reader.
  const [store, setStore] = useState(storeId ?? (board.stores.length === 1 ? board.stores[0].id : ""))
  const [pick, setPick] = useState<string | null>(null)
  const [layer, setLayer] = useState(0)
  const [amount, setAmount] = useState("1")
  const [reason, setReason] = useState<WasteReason | null>(null)
  const [find, setFind] = useState("")
  const [said, setSaid] = useState<{ ok: boolean; text: string } | null>(null)

  // The bar's store is the sheet's store: picking another in the bar moves the sheet with it.
  const [seen, setSeen] = useState(storeId)
  if (storeId !== seen) {
    setSeen(storeId)
    setStore(storeId ?? (board.stores.length === 1 ? board.stores[0].id : ""))
  }
  const storeName = board.stores.find((s) => s.id === store)?.name ?? null

  const item = board.items.find((i) => i.ingredientId === pick) ?? null
  const unit = item?.layers[layer] ?? item?.layers[0] ?? null
  const qty = Number(amount.replace(",", "."))
  const step = unit?.quarters ? 0.25 : 1
  const bump = (d: 1 | -1) => setAmount(fmtQty(Math.max(0, (Number.isFinite(qty) ? qty : 0) + d * step)).replace(/,/g, ""))
  const reasonLabel = REASONS.find((r) => r.id === reason)?.label ?? null
  const valid = Boolean(item && unit && reason && Number.isFinite(qty) && qty > 0 && storeName)
  const needle = find.trim().toLowerCase()
  const shown = (needle ? board.items.filter((i) => i.name.toLowerCase().includes(needle)) : board.items).slice(0, PICKS)
  // A picked item stays on screen when the search moves on.
  const tiles = item && !shown.some((i) => i.ingredientId === item.ingredientId) ? [item, ...shown.slice(0, PICKS - 1)] : shown
  const busy = stateOf("save") === "busy"

  const save = () => {
    if (!valid || !item || !unit || !reason || !reasonLabel || !storeName) return
    if (qty * unit.per > 100_000) {
      setSaid({ ok: false, text: "That's more than a store holds. Check the amount." })
      return
    }
    act("save", async () => {
      const r = await logWaste({ storeId: store, ingredientId: item.ingredientId, qty: qty * unit.per, reason })
      if (r.ok) {
        setSaid(null)
        onSaved({ id: r.id ?? null, store: storeName, what: wasteSay(item.name, reasonLabel, qty, unit.label) })
        setPick(null)
        setReason(null)
        setAmount("1")
        setLayer(0)
        onClose()
      }
      return r
    }, {
      // A refusal, or no answer at all: said in the sheet, with the entry still in it to try again.
      onFailed: (error) => setSaid({ ok: false, text: failSay(error) }),
    })
  }

  const picker = board.stores.length > 1 && board.items.length > 0 ? (
    <span className="ih-selectwrap">
      <select className="ih-select" value={store} onChange={(e) => setStore(e.target.value)} aria-label="Store" aria-invalid={store === "" || undefined}>
        {store === "" ? <option value="">Pick a store</option> : null}
        {board.stores.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 10l5 5 5-5" /></svg>
    </span>
  ) : undefined

  return (
    <Sheet open={open} onClose={onClose} title="Log waste" display aside={picker}>
      {board.items.length === 0 ? (
        <>
          <p className="ih-t14">Waste is logged against the items on your inventory list, and that list is empty.</p>
          <Link className="ih-btn ih-btn--pri" href={href("/dashboard/count/setup")}>Set up the inventory list</Link>
        </>
      ) : (
        <>
          <span className="ih-cap" id="ih-log-what">1 · What</span>
          <div className="ih-picks" role="group" aria-labelledby="ih-log-what">
            {tiles.map((i) => (
              <button key={i.ingredientId} type="button" className="ih-pick" aria-pressed={pick === i.ingredientId} onClick={() => { setPick(i.ingredientId); setLayer(0); setSaid(null) }}>
                <Photo rawName={i.rawName} name={i.name} ingredientId={i.ingredientId} hasPhoto={i.hasPhoto} />
                {i.name}
              </button>
            ))}
          </div>
          {board.items.length > PICKS ? (
            <label className="ih-searchbox">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4 4" /></svg>
              <input className="ih-search" type="search" placeholder={`Find any of the ${board.items.length} items`} aria-label={`Find any of the ${board.items.length} items`} value={find} onChange={(e) => setFind(e.target.value)} />
            </label>
          ) : null}
          {needle && tiles.length === 0 ? <p className="ih-t14">No item on the list has that name.</p> : null}

          <span className="ih-cap" id="ih-log-why">2 · Why</span>
          <div className="ih-chips" role="group" aria-labelledby="ih-log-why">
            {REASONS.map((r) => (
              <button key={r.id} type="button" className="ih-chip" aria-pressed={reason === r.id} onClick={() => setReason(r.id)}>{r.label}</button>
            ))}
          </div>

          <span className="ih-cap" id="ih-log-much">3 · How much</span>
          <div className="ih-amount" role="group" aria-labelledby="ih-log-much">
            <button type="button" aria-label="Less" onClick={() => bump(-1)}>−</button>
            <input inputMode="decimal" aria-label="How much" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <button type="button" aria-label="More" onClick={() => bump(1)}>+</button>
            {item && unit ? (
              <span className="ih-amount__unit">
                <b className="ih-t16">{unit.label}</b>
                <span className="ih-t14">
                  {`${unit.per !== 1 ? `${showQty(unit.per, item.unit)} each` : ""}${item.cost != null && qty > 0 ? `${unit.per !== 1 ? " · " : ""}≈ ${usd(qty * unit.per * item.cost)} at the last price` : ""}` || " "}
                </span>
              </span>
            ) : (
              // Nothing picked: one quiet line, the size of the unit line it stands in for.
              <span className="ih-amount__unit ih-t14">Pick an item first</span>
            )}
          </div>
          {item && item.layers.length > 1 ? (
            <div className="ih-chips" role="group" aria-label="In">
              {item.layers.map((l, i) => (
                <button key={`${l.label}:${l.per}`} type="button" className="ih-chip" aria-pressed={layer === i} onClick={() => setLayer(i)}>{l.label}</button>
              ))}
            </div>
          ) : null}

          <p className="ih-status" role="status" data-tone={said ? (said.ok ? "good" : "bad") : undefined}>{said?.text ?? ""}</p>
          <div className="ih-foot">
            <button type="button" className="ih-btn" onClick={onClose}>Cancel</button>
            <button type="button" className="ih-btn ih-btn--pri" disabled={!valid || busy} aria-busy={busy || undefined} onClick={save}>
              {saveSay(storeName, item?.name ?? null, reasonLabel, Number.isFinite(qty) ? qty : 0, unit?.label ?? null)}
            </button>
          </div>
        </>
      )}
    </Sheet>
  )
}
