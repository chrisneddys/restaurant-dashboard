"use client"

import { useEffect, useState, useEffectEvent } from "react"
import Link from "next/link"
import { useSurfaceHref } from "@/components/counter"
import { deleteWaste, logWaste } from "@/lib/counter/actions/count"
import type { WasteData, WasteEntry } from "@/lib/counter/adapters/count"
import { WASTE_REASONS, fmtQty, showQty, type WasteReason } from "@/lib/counter/count-layers"
import { money, OutcomeLine, type Outcome } from "./count-ui"
import { clearDraft, readDraft, writeDraft } from "@/components/counter/keep/use-draft"
import { actMarks, Status, useAct, useLeaving } from "@/components/counter/ui"

/**
 * The waste log: what, how much, why. Ten seconds, any time of day. The
 * amount can be in any layer the item is counted in (a chub, a lb, a slice);
 * it is saved in the recipe unit, which is what the report subtracts before
 * it works out what went missing without a reason. What was logged is
 * `WasteEntries`, below the form and on the Waste tab's picture.
 */
export function WasteLog({ data, base }: { data: WasteData; base: "/dashboard/count" | "/m/count" }) {
  const href = useSurfaceHref()
  const { act, stateOf, doneOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  const [pick, setPick] = useState<string | null>(null)
  const [layer, setLayer] = useState(0)
  const [amount, setAmount] = useState("")
  const [reason, setReason] = useState<WasteReason | null>(null)
  const [note, setNote] = useState("")
  const [filter, setFilter] = useState("")

  // A waste entry half filled in (item picked, amount typed) is kept in this
  // browser per store, so stepping away and coming back finds it as it was.
  type WasteDraft = { pick: string | null; layer: number; amount: string; reason: WasteReason | null; note: string }
  const draftKey = `waste-entry:${data.store.id}`
  const [restored, setRestored] = useState(false)
  // An effect event, so the restore reads the current item list without
  // re-running every time the list changes: once per store, as before.
  const restoreDraft = useEffectEvent((key: string) => {
    const d = readDraft<WasteDraft>(key)
    if (d && d.pick && data.items.some((i) => i.ingredientId === d.pick)) {
      setPick(d.pick)
      setLayer(d.layer ?? 0)
      setAmount(d.amount ?? "")
      setReason(d.reason ?? null)
      setNote(d.note ?? "")
    }
    setRestored(true)
  })
  useEffect(() => restoreDraft(draftKey), [draftKey])
  useEffect(() => {
    if (!restored) return
    if (!pick) clearDraft(draftKey)
    else writeDraft<WasteDraft>(draftKey, { pick, layer, amount, reason, note })
  }, [restored, draftKey, pick, layer, amount, reason, note])

  const item = data.items.find((i) => i.ingredientId === pick) ?? null
  const unit = item?.layers[layer] ?? null
  const qty = Number(amount.replace(",", "."))
  const step = unit?.quarters ? 0.25 : 1
  const bump = (dir: 1 | -1) => setAmount(fmtQty(Math.max(0, (Number.isFinite(qty) ? qty : 0) + dir * step)).replace(/,/g, ""))
  const valid = item && unit && Number.isFinite(qty) && qty > 0 && reason
  const shown = filter.trim()
    ? data.items.filter((i) => i.name.toLowerCase().includes(filter.trim().toLowerCase()))
    : data.items

  const save = () => {
    if (!valid) {
      setOutcome({ ok: false, text: "Pick what, how much and why" })
      return
    }
    if (qty * unit.per > 100_000) {
      setOutcome({ ok: false, text: "That's more than a store holds. Check the amount" })
      return
    }
    act("save", async () => {
      const r = await logWaste({ storeId: data.store.id, ingredientId: item.ingredientId, qty: qty * unit.per, reason, note: note.trim() || undefined })
      setOutcome(r.ok ? { ok: true, text: `Saved: ${item.name}, ${fmtQty(qty)} × ${unit.label}` } : { ok: false, text: r.error })
      if (r.ok) {
        setPick(null)
        setAmount("")
        setReason(null)
        setNote("")
        setLayer(0)
        // logWaste revalidates the count section; no router.refresh() needed.
      }
      return r
    }, { done: "Saved" })
  }

  if (data.items.length === 0) {
    return (
      <div className="cw">
        <p className="cw__sub">Waste is logged against the items on your inventory list, and that list is empty.</p>
        <Link className="cw__btn cw__btn--primary" href={href("/dashboard/count/setup")}>Set up the inventory list</Link>
      </div>
    )
  }

  return (
    <div className="cw">
      <div className="cw__area">
        <span className="cw__mono" id="cw-what">What</span>
        {data.items.length > 12 && (
          <input className="cw__input" placeholder="Find an item" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Find an item" />
        )}
        <div className="cw__chips" role="group" aria-labelledby="cw-what">
          {shown.map((i) => (
            <button
              key={i.ingredientId}
              type="button"
              className="cw__chip"
              aria-pressed={pick === i.ingredientId}
              onClick={() => {
                setPick(i.ingredientId)
                setLayer(0)
              }}
            >
              {i.name}
            </button>
          ))}
        </div>
      </div>

      {item && (
        <div className="cw__area">
          <span className="cw__mono">How much</span>
          <div className="cw__card">
            <div className="cw__fld">
              <label className="cw__lb" htmlFor="cw-waste-amt">
                {unit?.label}
                <small>
                  {unit && unit.per !== 1 ? `${showQty(unit.per, item.unit)} each` : item.unit}
                  {item.cost != null && unit && qty > 0 ? ` · ${money(qty * unit.per * item.cost)}` : ""}
                </small>
              </label>
              <button type="button" className="cw__step" aria-label="Less" onClick={() => bump(-1)}>−</button>
              <input id="cw-waste-amt" className="cw__qty" inputMode="decimal" placeholder="0" value={amount} onChange={(e) => setAmount(e.target.value)} />
              <button type="button" className="cw__step" aria-label="More" onClick={() => bump(1)}>+</button>
            </div>
          </div>
          {item.layers.length > 1 && (
            <div className="cw__chips" role="group" aria-label="Kept in">
              {item.layers.map((l, i) => (
                <button key={l.label} type="button" className="cw__chip" aria-pressed={layer === i} onClick={() => setLayer(i)}>
                  {l.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="cw__area">
        <span className="cw__mono" id="cw-why">Why</span>
        <div className="cw__chips" role="group" aria-labelledby="cw-why">
          {WASTE_REASONS.map((r) => (
            <button key={r.id} type="button" className="cw__chip" aria-pressed={reason === r.id} onClick={() => setReason(r.id)}>
              {r.label}
            </button>
          ))}
        </div>
        <input className="cw__input" placeholder="Note (optional)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
      </div>

      <OutcomeLine outcome={outcome} />
      <div className="cw__foot cw__foot--stick cw-item-foot">
        <Link className="cw__btn" href={`${base}/walk?store=${data.store.id}`}>Back to the inventory</Link>
        <button {...actMarks(stateOf("save"))} type="button" className="cw__btn cw__btn--primary" disabled={busy} onClick={save}>
          {doneOf("save") ? `✓ ${doneOf("save")}` : "Save waste"}
        </button>
      </div>

    </div>
  )
}

/**
 * What was logged, newest first: one card an entry, each with its Undo. An
 * entry on an item with no price says "Not valued yet"; it is never $0.
 */
export function WasteEntries({ entries }: { entries: WasteEntry[] }) {
  const { act } = useAct()
  const leaving = useLeaving()
  const [outcome, setOutcome] = useState<Outcome>(null)
  // The entry slides away as soon as Undo is tapped; if the delete fails it
  // comes back by itself and the error shows below.
  const undo = (id: string) =>
    act(
      id,
      async () => {
        // deleteWaste revalidates the count section; no router.refresh() needed.
        const r = await deleteWaste(id)
        setOutcome(r.ok ? { ok: true, text: "Removed" } : { ok: false, text: r.error })
        return r
      },
      { optimistic: () => leaving.mark(id), onDone: () => leaving.keep(id) },
    )
  if (entries.length === 0) return <p className="iv-quiet iv-pad">Nothing logged in the last 7 days.</p>
  return (
    <>
      <ul className="iv-list">
        {entries.map((w) => (
          <li className={`iv-it${leaving.isLeaving(w.id) ? " is-leaving" : ""}`} key={w.id} aria-hidden={leaving.isLeaving(w.id) || undefined}>
            <div className="iv-it__h">
              <b>{w.name}</b>
              {w.dollars != null
                ? <span className="v">{money(w.dollars)}</span>
                : <Status tone="wait">Not valued yet</Status>}
            </div>
            <div className="iv-it__c">
              <span>
                <em>{w.amount}</em> · {w.reason} · {w.when}
                {w.note ? ` · ${w.note}` : ""}
              </span>
              <button type="button" className="iv-btn iv-btn--sm" disabled={leaving.isLeaving(w.id)} onClick={() => undo(w.id)} aria-label={`Remove ${w.name} waste entry`}>
                Undo
              </button>
            </div>
          </li>
        ))}
      </ul>
      {outcome ? <div className="iv-pad"><OutcomeLine outcome={outcome} /></div> : null}
    </>
  )
}
