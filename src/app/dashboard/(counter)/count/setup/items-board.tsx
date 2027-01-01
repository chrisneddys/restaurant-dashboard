"use client"

import { useState } from "react"
import dynamic from "next/dynamic"
import { LoadingBlock } from "@/components/counter"
import { Grip, useAct, useDragReorder } from "@/components/counter/ui"
import { addTopSpendItems } from "@/lib/counter/actions/count"
import { orderCountItems } from "@/lib/counter/actions/count-list"
import type { SetupData, SetupItem } from "@/lib/counter/adapters/count"
import { boxName, isChanged, needsSize, rowsOf, sizesKey, type SizeRow } from "@/lib/counter/item-sizes"
import { listWords } from "@/lib/counter/bought-vs-sold-words"
import { nameMatch } from "@/lib/checks/count-words"
import { PLACES, type Place } from "@/lib/inventory/places"
import { Acts, Btn, Empty, ListHead, Middle, Row, Search, useSay } from "../kit/bits"
import { Board } from "../kit/board"
import { useInvView, useSingle } from "../kit/view"
import { Photo } from "../photo"
import { ItemCard } from "./item-card"
import { failWords } from "./words"

const AddItem = dynamic(() => import("./add-item").then((m) => m.AddItem), { loading: () => <LoadingBlock /> })

/** The list in walk order, place by place, beside the picked item's card. */
export function ItemsBoard({ data, phone }: { data: SetupData; phone: boolean }) {
  const single = useSingle(phone)
  const { view, go, back } = useInvView(["item", "tab"] as const)
  const say = useSay()
  const { act, busy } = useAct()
  const { grip } = useDragReorder()
  const [find, setFind] = useState("")
  const [onlyNeeds, setOnlyNeeds] = useState(false)
  const [adding, setAdding] = useState(false)
  /** An order just dragged, shown before the server has it. */
  const [orders, setOrders] = useState<Partial<Record<Place, string[]>>>({})
  /** Sizes changed and not saved yet, by the saved sizes they began from. */
  const [drafts, setDrafts] = useState<Record<string, SizeRow[]>>({})

  const { items } = data
  const unsized = items.filter(needsSize)
  const inPlace = (p: Place): SetupItem[] => {
    const here = items.filter((i) => i.place === p)
    const order = orders[p]
    if (!order) return here
    const at = (i: SetupItem) => (order.includes(i.id) ? order.indexOf(i.id) : order.length)
    return [...here].sort((a, b) => at(a) - at(b))
  }
  const narrowed = find.trim() !== "" || (onlyNeeds && unsized.length > 0)
  const shown = (i: SetupItem) => (find.trim() === "" || nameMatch(i.name, find) > 0) && (!onlyNeeds || unsized.length === 0 || needsSize(i))
  const groups = PLACES.map((p) => ({ ...p, all: inPlace(p.id) })).map((g) => ({ ...g, rows: g.all.filter(shown) })).filter((g) => g.rows.length > 0)

  // A link may name the ingredient; the list itself names its own row.
  const asked = view.item ? (items.find((i) => i.id === view.item) ?? items.find((i) => i.ingredientId === view.item)) : undefined
  const picked = asked ?? (single ? undefined : groups[0]?.rows[0] ?? items[0])
  const draftOf = (i: SetupItem) => {
    const d = drafts[sizesKey(i)]
    return d && isChanged(d, i) ? d : null
  }

  const saveOrder = (place: Place, ids: string[], was: string[], undone = false) => {
    setOrders((o) => ({ ...o, [place]: ids }))
    act(`order:${place}`, () => orderCountItems(ids), {
      onDone: () => say(undone ? "Put back as it was" : "New order saved. The crew walk it this way too.", undone ? {} : { undo: () => saveOrder(place, was, ids, true) }),
      onFailed: (error) => {
        setOrders((o) => ({ ...o, [place]: was }))
        say(failWords(error), { bad: true })
      },
    })
  }
  const move = (place: Place, was: string[]) => (from: number, to: number) => {
    const ids = [...was]
    ids.splice(to, 0, ...ids.splice(from, 1))
    saveOrder(place, ids, was)
  }
  const startList = () =>
    act("top", () => addTopSpendItems(15), {
      onDone: () => say("Your 15 biggest buys are on the list"),
      onFailed: (error) => say(failWords(error), { bad: true }),
    })

  const addButton = <Btn icon="plus" onClick={() => setAdding(true)}>Add an item</Btn>
  const start = (
    <Middle icon="list">
      <p>Nothing is on the list yet. Start with what you spend the most on, then add the rest.</p>
      <Acts middle>
        <Btn go disabled={busy} onClick={startList}>Start with my top 15</Btn>
        {addButton}
      </Acts>
    </Middle>
  )
  const search = <Search value={find} onChange={setFind} label="Find an item" />
  const missing = data.options.filter((o) => o.inRecipes && !items.some((i) => i.ingredientId === o.id)).length

  const list = items.length === 0 ? (single ? start : <Empty>Items you add show here, in the order the crew walk.</Empty>) : (
    <>
      {groups.length === 0 ? <Empty>Nothing on the list with that name.</Empty> : null}
      {groups.map((g) => {
        const ids = g.all.map((i) => i.id)
        return (
          <section key={g.id} aria-label={g.label}>
            <ListHead>{g.label}</ListHead>
            <div>
              {g.rows.map((it, i) => (
                <div key={it.id} className="ini-row" data-reorder-row="">
                  {narrowed ? null : <Grip label={it.name} {...grip(i, move(g.id, ids))} />}
                  <Row
                    d={i}
                    current={!single && picked?.id === it.id}
                    lead={<Photo rawName={it.rawName} name={it.name} ingredientId={it.ingredientId} hasPhoto={it.hasPhoto} lg />}
                    title={it.name}
                    sub={
                      draftOf(it) ? <span className="warn ini-need">Changed, not saved yet</span>
                      : needsSize(it) ? <span className="warn ini-need">Needs a size</span>
                      : it.notBuying.length > 0 ? `Not buying for now${it.notBuying.length < data.stores.length ? ` at ${listWords(data.stores.filter((s) => it.notBuying.includes(s.id)).map((s) => s.name))}` : ""}`
                      : [...new Set(it.layers.map((l) => boxName(l.label, it)))].join(", ")
                    }
                    chevron
                    onClick={() => go({ item: it.id }, single)}
                  />
                </div>
              ))}
            </div>
          </section>
        )
      })}
      <div className="ini-add">
        {addButton}
        {missing > 0 ? <p className="mut">{missing === 1 ? "1 thing your recipes use is" : `${missing} things your recipes use are`} not on the list.</p> : null}
      </div>
    </>
  )

  return (
    <>
      <Board
        single={single}
        big={items.length}
        say={
          <>
            {items.length === 1 ? "item" : "items"}, in the order the crew walk.{" "}
            {unsized.length > 0 ? (
              <>
                <button type="button" className="ini-only" aria-pressed={onlyNeeds} onClick={() => setOnlyNeeds((v) => !v)}>
                  {unsized.length === 1 ? "1 needs a size" : `${unsized.length} need a size`}
                </button>{" "}
                before we can judge {unsized.length === 1 ? "it" : "them"}.
              </>
            ) : items.length > 0 ? <b>Every one has a size.</b> : null}
          </>
        }
        control={single || items.length === 0 ? undefined : <div className="ini-find">{search}</div>}
        bar={single && items.length > 0 ? search : undefined}
        list={list}
        cardLabel={picked?.name ?? "Item"}
        open={single && Boolean(asked)}
        onBack={() => back({ item: null, tab: null })}
        card={
          picked ? (
            <ItemCard
              key={picked.id}
              item={picked}
              stores={data.stores}
              twins={items.filter((i) => i.ingredientId === picked.ingredientId && i.id !== picked.id)}
              placeIds={inPlace(picked.place).map((i) => i.id)}
              rows={drafts[sizesKey(picked)] ?? rowsOf(picked)}
              onRows={(rows) => {
                const key = sizesKey(picked)
                setDrafts(({ [key]: _was, ...rest }) => (rows ? { ...rest, [key]: rows } : rest))
              }}
              tab={view.tab}
              onTab={(tab) => go({ tab })}
              onBack={single ? () => back({ item: null, tab: null }) : undefined}
              onGone={() => (single ? back({ item: null, tab: null }) : go({ item: null }))}
            />
          ) : items.length === 0 ? start : null
        }
      />
      {adding ? (
        <AddItem
          data={data}
          onClose={() => setAdding(false)}
          onAdded={(id) => {
            setAdding(false)
            setFind("")
            setOnlyNeeds(false)
            go({ item: id, tab: null }, single)
          }}
        />
      ) : null}
    </>
  )
}
