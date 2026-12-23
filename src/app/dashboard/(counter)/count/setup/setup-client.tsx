"use client"

import { useState } from "react"
import { Section, useCounterTransition, usePageChrome } from "@/components/counter"
import {
  addCountItem,
  addTopSpendItems,
  moveCountItem,
  removeCountItem,
  saveCountItemSetup,
  type ActionResult,
} from "@/lib/counter/actions/count"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { SetupData, SetupItem, SetupSections } from "@/lib/counter/adapters/count"
import { COUNT_AREAS, fmtQty, resolveLayers, type LayerInput } from "@/lib/counter/count-layers"
import { singular } from "@/lib/counter/inventory-plain"
import { CountHead, money, OutcomeLine, type Outcome } from "../count-ui"
import { Button, MoreText, useAct, type ActState } from "@/components/counter/ui"

/**
 * Count & waste — Setup. What is on the weekly count, in which area, in walk
 * order, and the layers each one is counted in: how it comes in first (a
 * case), then what is inside (chubs, packs), then loose or opened. Set once;
 * the count uses it every week. The same item can be on the walk twice, in
 * two areas — beef in the walk-in by the case, and pressed patties on the line.
 */
export function SetupClient({ sections }: { sections: SectionSources<SetupSections> }) {
  usePageChrome({ leaf: "Sizes & list" })
  const { pending } = useCounterTransition()
  return (
    <>
      <CountHead title="Sizes & list" sub="What goes on the inventory, where it lives, and how it comes in" />
      <Section title="On the list" meta={(d) => `${d.items.length} stops`} data={sections.setup} pending={pending}>
        {(d) => <Setup data={d} />}
      </Section>
    </>
  )
}

function useAction() {
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  /** `key` names the button, so only the tapped one shows working, then a tick. */
  const run = (key: string, fn: () => Promise<ActionResult>, after?: () => void) =>
    act(key, async () => {
      const r = await fn()
      setOutcome(r.ok ? (r.message ? { ok: true, text: r.message } : null) : { ok: false, text: r.error })
      // No router.refresh(): every setup action revalidates the /dashboard/count and /m/count layouts.
      if (r.ok) after?.()
      return r
    })
  return { busy, outcome, run, stateOf }
}

/** "1 case = 6 sleeves · 1 sleeve = 160 slices". */
function summary(it: SetupItem): string {
  return it.layers
    .map((l, i) => (l.unsized ? `${l.label} (size not set)` : i === it.layers.length - 1 && l.per === 1 && l.of === it.unit ? looseWord(l.label, it) : `1 ${singular(l.label.trim().toLowerCase())} = ${fmtQty(l.qty)} ${ofWord(l.of, it)}`))
    .join(" · ")
}

/** A unit as the owner says it: "each" is "slices" for cheese. The value saved is never this word. */
const ofWord = (of: string, it: SetupItem) => (of === it.unit ? it.unitWord : it.layers.some((l) => l.label === of) ? of.toLowerCase() : of)
/** "Loose (each)" as "Loose slices". */
const looseWord = (label: string, it: SetupItem) => label.replace(/\s*\((.+)\)$/, (_, u: string) => ` ${ofWord(u, it)}`)

function Setup({ data }: { data: SetupData }) {
  const { busy, outcome, run, stateOf } = useAction()
  const [editing, setEditing] = useState<string | null>(null)
  const [addId, setAddId] = useState("")
  const [addArea, setAddArea] = useState<string>("fridge")

  return (
    <div style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)" }}>
      <div className="cw-pad">
        <div className="cw-ed__row">
          <select className="cw__input" value={addId} onChange={(e) => setAddId(e.target.value)} aria-label="Ingredient to add" style={{ flex: "1 1 260px" }}>
            <option value="">Add an item…</option>
            {data.options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}{o.fullName.toLowerCase() === o.name.toLowerCase() ? "" : ` (${o.fullName})`}{o.spend > 0 ? ` · ${money(o.spend)} in 60 days` : ""}
              </option>
            ))}
          </select>
          <select className="cw__input" value={addArea} onChange={(e) => setAddArea(e.target.value)} aria-label="Area">
            {COUNT_AREAS.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
          <Button variant="primary" state={stateOf("add")} disabled={busy || !addId} onClick={() => run("add", () => addCountItem({ ingredientId: addId, area: addArea }), () => setAddId(""))}>
            Add
          </Button>
          {data.items.length === 0 && (
            <Button state={stateOf("top")} disabled={busy} onClick={() => run("top", () => addTopSpendItems(15))}>
              Start with my top 15 by spend
            </Button>
          )}
        </div>
        <OutcomeLine outcome={outcome} />
        {data.items.length > 0 && (
          <p className="cw__sub">
            <MoreText>
              New items start as loose amounts. Press Edit to add how it comes in — a case, then what&apos;s inside — so the inventory can be done the way the shelf looks.
            </MoreText>
          </p>
        )}
      </div>
      {COUNT_AREAS.map((a) => {
        const rows = data.items.filter((i) => i.area === a.id)
        if (rows.length === 0) return null
        return (
          <div key={a.id} style={{ display: "grid", gridTemplateColumns: "minmax(0, 1fr)" }}>
            <h4 className="cw-area">{a.label}</h4>
            {rows.map((it, i) => (
              <div className="cw-set" key={it.id}>
                <div className="cw-set__name">
                  <b>{it.name}</b>
                  <small>{summary(it)}</small>
                </div>
                <div className="cw-set__btns">
                  <Button state={stateOf(`up:${it.id}`)} aria-label={`Move ${it.name} up`} disabled={busy || i === 0} onClick={() => run(`up:${it.id}`, () => moveCountItem({ id: it.id, dir: "up" }))}>↑</Button>
                  <Button state={stateOf(`down:${it.id}`)} aria-label={`Move ${it.name} down`} disabled={busy || i === rows.length - 1} onClick={() => run(`down:${it.id}`, () => moveCountItem({ id: it.id, dir: "down" }))}>↓</Button>
                  <Button aria-expanded={editing === it.id} onClick={() => setEditing(editing === it.id ? null : it.id)}>{editing === it.id ? "Close" : "Edit"}</Button>
                  <Button state={stateOf(`rm:${it.id}`)} disabled={busy} onClick={() => run(`rm:${it.id}`, () => removeCountItem(it.id))}>Remove</Button>
                </div>
                {editing === it.id && <Editor item={it} busy={busy} state={stateOf(`save:${it.id}`)} onSave={(area, layers) => run(`save:${it.id}`, () => saveCountItemSetup({ id: it.id, area, layers }), () => setEditing(null))} />}
              </div>
            ))}
          </div>
        )
      })}
    </div>
  )
}

/** `key` follows the layer, so adding or removing one never moves a cursor to another. */
type Draft = { key: number; label: string; qty: string; of: string; quarters: boolean; say: boolean }

function Editor({ item, busy, state, onSave }: { item: SetupItem; busy: boolean; state: ActState; onSave: (area: string, layers: LayerInput[]) => void }) {
  const [area, setArea] = useState(item.area)
  const [rows, setRows] = useState<Draft[]>(() => item.layers.map((l, i) => ({ key: i, label: l.label, qty: l.unsized ? "" : String(l.qty), of: l.of, quarters: Boolean(l.quarters), say: Boolean(l.say) })))
  const layers: LayerInput[] = rows.map((r) => ({ label: r.label, qty: Number(r.qty), of: r.of, quarters: r.quarters, ...(r.qty.trim() === "" ? { unsized: true } : r.say ? { say: true } : {}) }))
  const check = resolveLayers(layers, item.unit)
  const set = (i: number, patch: Partial<Draft>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  return (
    <div className="cw-ed">
      <div className="cw-ed__row">
        <label>
          Area
          <select className="cw__input" value={area} onChange={(e) => setArea(e.target.value)}>
            {COUNT_AREAS.map((a) => (
              <option key={a.id} value={a.id}>{a.label}</option>
            ))}
          </select>
        </label>
        <span className="cw__sub">Recipes use {item.unitWord}. Biggest first: how it comes in, then what&apos;s inside, then loose. Don&apos;t know a size yet? Leave it blank: what is entered is kept as typed and left out of the total.</span>
      </div>
      {rows.map((r, i) => {
        const lower = rows.slice(i + 1).map((x) => x.label.trim()).filter(Boolean)
        const choices = [...lower, ...item.units]
        return (
          <div className="cw-ed__row" key={r.key}>
            <span className="cw__mono" style={{ width: 92 }}>{i === 0 ? "How it comes" : i === rows.length - 1 ? "Loose" : "Inside it"}</span>
            <input className="cw__input" style={{ width: 170 }} value={r.label} aria-label="Layer name" placeholder="Case" onChange={(e) => set(i, { label: e.target.value })} />
            <span>holds</span>
            <input className="cw__input" style={{ width: 80 }} inputMode="decimal" value={r.qty} placeholder="size?" aria-label={`How many in one ${r.label}`} onChange={(e) => set(i, { qty: e.target.value })} />
            <select className="cw__input" value={choices.includes(r.of) ? r.of : ""} aria-label="Of what" onChange={(e) => set(i, { of: e.target.value })}>
              {!choices.includes(r.of) && <option value="">Pick…</option>}
              {choices.map((c) => (
                <option key={c} value={c}>{ofWord(c, item)}</option>
              ))}
            </select>
            <label>
              <input type="checkbox" checked={r.quarters} onChange={(e) => set(i, { quarters: e.target.checked })} />
              enter in quarters
            </label>
            {rows.length > 1 && (
              <Button variant="quiet" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>Remove</Button>
            )}
          </div>
        )
      })}
      <div className="cw-ed__row">
        {rows.length < 4 && (
          <Button variant="quiet" onClick={() => setRows((rs) => [{ key: Math.max(-1, ...rs.map((x) => x.key)) + 1, label: "Case", qty: "1", of: rs[0]?.label ?? item.unit, quarters: false, say: false }, ...rs])}>
            + Add a bigger layer on top
          </Button>
        )}
        <span className={`cw__msg ${check.ok ? "cw__msg--ok" : "cw__msg--bad"}`}>
          {check.ok
            ? check.layers.map((l) => (l.unsized ? `${l.label}: no size yet, kept as typed` : `1 ${singular(l.label.trim().toLowerCase())} = ${fmtQty(l.per)} ${item.unitWord}`)).join(" · ")
            : check.error}
        </span>
      </div>
      <div className="cw-ed__row">
        <label>
          Say it everywhere in
          <select
            className="cw__input"
            value={rows.find((r) => r.say && r.qty.trim() !== "")?.key ?? ""}
            onChange={(e) => setRows((rs) => rs.map((r) => ({ ...r, say: String(r.key) === e.target.value })))}
          >
            <option value="">{item.said} (picked for you)</option>
            {rows.filter((r) => r.label.trim() && r.qty.trim() !== "").map((r) => (
              <option key={r.key} value={r.key}>{r.label.trim().toLowerCase()}</option>
            ))}
          </select>
        </label>
        <span className="cw__sub">Prices, bills, orders and inventory all use these sizes and this word. Recipes keep their own small amounts.</span>
      </div>
      <div className="cw-ed__row">
        <Button variant="primary" state={state} disabled={busy || !check.ok} onClick={() => onSave(area, layers)}>
          Save
        </Button>
      </div>
    </div>
  )
}
