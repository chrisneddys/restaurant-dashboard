"use client"

import { useOptimistic } from "react"
import { SwitchRow } from "@/app/dashboard/(counter)/checks/kit"
import { useAct } from "@/components/counter/ui"
import { removeCountItem, type ActionResult } from "@/lib/counter/actions/count"
import { orderCountItems, restoreCountItem, setCountItemDetails, setNotBuying } from "@/lib/counter/actions/count-list"
import type { SetupData, SetupItem } from "@/lib/counter/adapters/count"
import { boxName, oneBox } from "@/lib/counter/item-sizes"
import { countNameEs } from "@/lib/checks/count-words"
import { areaOf } from "@/lib/inventory/places"
import { Acts, Btn, Fact, ListHead, useSay } from "../kit/bits"
import { failWords, placeLabel } from "./words"

type Shown = Pick<SetupItem, "place" | "layers" | "notBuying">

/** Everything about an item but its sizes. Each tap saves by itself, and each can be undone. */
export function NamesMore({ item, stores, placeIds, onGone }: { item: SetupItem; stores: SetupData["stores"]; placeIds: string[]; onGone: () => void }) {
  const say = useSay()
  const { act, busy } = useAct()
  const [shown, show] = useOptimistic<Shown, Partial<Shown>>(item, (was, patch) => ({ ...was, ...patch }))

  const run = (work: () => Promise<ActionResult>, text: string, opts: { patch?: Partial<Shown>; undo?: () => Promise<ActionResult>; after?: () => void } = {}) =>
    act("save", work, {
      optimistic: () => { if (opts.patch) show(opts.patch) },
      onDone: () => {
        opts.after?.()
        const { undo } = opts
        say(text, undo ? { undo: () => run(undo, "Put back as it was") } : {})
      },
      onFailed: (error) => say(failWords(error), { bad: true }),
    })

  const picked = shown.layers.find((l) => l.say && !l.unsized)?.label ?? null
  const sayIn = (label: string | null) => {
    if (label === picked) return
    run(() => setCountItemDetails({ id: item.id, say: label }), `Said in ${label === null ? item.said : boxName(label, item).toLowerCase()} everywhere`, {
      patch: { layers: item.layers.map((l) => ({ ...l, say: l.label === label })) },
      undo: () => setCountItemDetails({ id: item.id, say: picked }),
    })
  }
  const part = (i: number) => {
    const was = item.layers.map((l) => Boolean(l.quarters))
    const next = was.map((q, j) => (j === i ? !q : q))
    run(() => setCountItemDetails({ id: item.id, quarters: next }), next[i] ? "They can enter ¼, ½ or ¾ of one" : "No ¼ ½ ¾ key for that one now", {
      patch: { layers: item.layers.map((l, j) => ({ ...l, quarters: next[j] })) },
      undo: () => setCountItemDetails({ id: item.id, quarters: was }),
    })
  }
  const moveTo = (place: SetupItem["places"][number]) => {
    if (place === item.place) return
    run(() => setCountItemDetails({ id: item.id, area: areaOf(place) }), `Moved to ${placeLabel(place)}`, {
      patch: { place },
      undo: async () => {
        const r = await setCountItemDetails({ id: item.id, area: item.area })
        return r.ok ? orderCountItems(placeIds) : r
      },
    })
  }
  const buying = (store: SetupData["stores"][number]) => {
    const paused = !item.notBuying.includes(store.id)
    const set = (on: boolean) => () => setNotBuying({ ingredientId: item.ingredientId, storeId: store.id, paused: on })
    run(set(paused), paused ? `Nothing asks for ${item.name.toLowerCase()} at ${store.name} now` : `${store.name} is buying ${item.name.toLowerCase()} again`, {
      patch: { notBuying: paused ? [...item.notBuying, store.id] : item.notBuying.filter((id) => id !== store.id) },
      undo: set(!paused),
    })
  }
  const takeOff = () => run(() => removeCountItem(item.id), `${item.name} is off the list`, { undo: () => restoreCountItem(item.id), after: onGone })

  return (
    <>
      <ListHead>Where it&rsquo;s kept</ListHead>
      <div className="ini-picks" role="group" aria-label="Where it's kept">
        {item.places.map((p) => <Btn key={p} aria-pressed={shown.place === p} disabled={busy} onClick={() => moveTo(p)}>{placeLabel(p)}</Btn>)}
      </div>
      {item.places.length === 1 ? <p className="mut ini-note">Sodas and water are always with the drinks.</p> : null}

      <ListHead aside="On every page">Say it everywhere in</ListHead>
      <div className="ini-picks" role="group" aria-label="Say it everywhere in">
        <Btn aria-pressed={picked === null} disabled={busy} onClick={() => sayIn(null)}>Picked for you: {item.said}</Btn>
        {item.layers.map((l, i) => (l.unsized ? null : <Btn key={i} aria-pressed={picked === l.label} disabled={busy} onClick={() => sayIn(l.label)}>{boxName(l.label, item)}</Btn>))}
      </div>

      <ListHead aside="For an open one">Let them say ¼, ½ or ¾</ListHead>
      {shown.layers.map((l, i) => <SwitchRow key={i} on={Boolean(l.quarters)} title={`Of a ${oneBox(l.label, item)}`} disabled={busy} onToggle={() => part(i)} />)}

      <ListHead>Not buying for now</ListHead>
      {stores.map((s) => <SwitchRow key={s.id} on={shown.notBuying.includes(s.id)} title={s.name} disabled={busy} onToggle={() => buying(s)} />)}
      <p className="mut ini-note">While it&rsquo;s on, that store isn&rsquo;t asked for a bill, an order or the prep, and crew saying it&rsquo;s out won&rsquo;t alert you. It stays on the inventory, so what is left is still counted.</p>

      <ListHead>Names</ListHead>
      <Fact title="In English" end={item.name} />
      <Fact title="In Spanish" end={countNameEs(item.name) ?? "None yet"} />
      <Fact title="On the bills" end={item.rawName} />

      <Acts><Btn icon="cross" disabled={busy} onClick={takeOff}>Take it off the list</Btn></Acts>
    </>
  )
}
