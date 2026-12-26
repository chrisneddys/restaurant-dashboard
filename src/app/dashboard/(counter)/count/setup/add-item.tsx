"use client"

import { useState } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { useAct } from "@/components/counter/ui"
import { addCountItem } from "@/lib/counter/actions/count"
import type { SetupData, SetupOption } from "@/lib/counter/adapters/count"
import { usdWords } from "@/lib/counter/inventory-plain"
import { nameMatch } from "@/lib/checks/count-words"
import { areaOf } from "@/lib/inventory/places"
import { Btn, Empty, ListHead, Row, Search, useSay } from "../kit/bits"
import { Icon } from "../kit/icons"
import { Photo } from "../photo"
import { failWords, placeLabel } from "./words"

const FIRST = 8

/** Every ingredient on the bills, to put on the list: find it, then say where it is kept. */
export function AddItem({ data, onClose, onAdded }: { data: SetupData; onClose: () => void; onAdded: (id: string | null) => void }) {
  const say = useSay()
  const { act, busy } = useAct()
  const [find, setFind] = useState("")
  const [open, setOpen] = useState<string | null>(null)
  const [all, setAll] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const kept = new Map<string, string[]>()
  for (const i of data.items) kept.set(i.ingredientId, [...(kept.get(i.ingredientId) ?? []), i.place])
  const typed = find.trim()
  const how = (o: SetupOption) => Math.max(nameMatch(o.name, typed), nameMatch(o.fullName, typed) === 2 ? 2 : 0)
  // Typed as it is spelled first, then one letter out; not typed, what is not on the list yet.
  const found = typed ? [2, 1].flatMap((n) => data.options.filter((o) => how(o) === n)) : data.options.filter((o) => !kept.has(o.id))
  const groups = typed
    ? [{ label: "Found", rows: found }]
    : [{ label: "In your recipes, not on the list", rows: found.filter((o) => o.inRecipes) }, { label: "Everything else you buy", rows: found.filter((o) => !o.inRecipes) }]

  const add = (o: SetupOption, place: SetupOption["places"][number]) => {
    setError(null)
    let id: string | null = null
    act("add", async () => {
      const r = await addCountItem({ ingredientId: o.id, area: areaOf(place) })
      if (r.ok) id = r.id ?? null
      return r
    }, {
      onDone: () => {
        onAdded(id)
        say(`${o.name} is on the list, in ${placeLabel(place)}`)
      },
      onFailed: (e) => setError(failWords(e)),
    })
  }

  return (
    <ModalDialog className="cks-dialog" aria-label="Add an item" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="cks-dialog__in inv ini-sheet">
        <header>
          <h2>Add an item</h2>
          <button type="button" className="cks-ic" data-plain="" aria-label="Close" onClick={onClose}><Icon name="cross" /></button>
        </header>
        <Search value={find} onChange={(v) => { setFind(v); setOpen(null) }} label="Search everything you buy" />
        {error ? <p className="bad" role="alert">{error}</p> : null}
        <div className="ini-sheet__list">
          {found.length === 0 ? <Empty>{typed ? "Nothing you buy has that name." : "Everything you buy is on the list."}</Empty> : null}
          {groups.map((g) => (g.rows.length === 0 ? null : (
            <section key={g.label} aria-label={g.label}>
              <ListHead>{g.label}</ListHead>
              {g.rows.slice(0, all ? undefined : FIRST).map((o, i) => {
                const on = kept.get(o.id) ?? []
                const free = o.places.filter((p) => !on.includes(p))
                return (
                  <div key={o.id}>
                    <Row
                      d={i}
                      current={open === o.id}
                      lead={<Photo rawName={o.fullName} name={o.name} lg />}
                      title={o.name}
                      sub={on.length > 0 ? `On the list, in ${on.map(placeLabel).join(" and ")}` : o.spend > 0 ? `${usdWords(o.spend)} in 60 days` : "Not bought in 60 days"}
                      onClick={() => setOpen(open === o.id ? null : o.id)}
                    />
                    {open === o.id ? (
                      <div className="ini-where inv-in">
                        <p>{free.length === 0 ? "It is already everywhere it can be kept." : on.length > 0 ? "Where else is it kept?" : "Where is it kept?"}</p>
                        <div className="ini-picks">{free.map((p) => <Btn key={p} disabled={busy} onClick={() => add(o, p)}>{placeLabel(p)}</Btn>)}</div>
                      </div>
                    ) : null}
                  </div>
                )
              })}
            </section>
          )))}
          {!all && groups.some((g) => g.rows.length > FIRST) ? <div className="ini-add"><Btn onClick={() => setAll(true)}>Show all {found.length}</Btn></div> : null}
        </div>
      </div>
    </ModalDialog>
  )
}
