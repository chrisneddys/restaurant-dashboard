"use client"

import { useState, type CSSProperties } from "react"
import { useSurfaceHref } from "@/components/counter"
import type { PlainStore } from "@/lib/counter/adapters/inventory-plain"
import type { BoardItem, InventoryBoard } from "@/lib/counter/inventory-board"
import { alotWords, byStore, worstOf, type ItemRun, type ItemWeek } from "@/lib/counter/inventory-history"
import { num, qtyWords, usdWords } from "@/lib/counter/inventory-plain"
import { Photo } from "../photo"
import { Acts, Btn, BtnLink, Columns, Empty, ListHead, Row, StoreBadge, type Column } from "../kit/bits"
import { CardView } from "../kit/board"

/** The list shows this many before "Show all". */
const FEW = 8

/** What an item's weeks came to: dollars, or its own unit when it has no price. */
const lostWords = (run: ItemRun) => (run.total !== null ? usdWords(run.total) : run.item.unit ? qtyWords(run.missing, run.item.unit) : num(run.missing))
/** A week's height on a bar: dollars, or the amount when it has no price. */
const lostIn = (run: ItemRun, w: ItemWeek) => (run.total !== null ? (w.dollars ?? 0) : w.missing)

/** A small bar a week, the ones missing a lot in red. The words beside it say the same. */
function Mini({ run }: { run: ItemRun }) {
  const top = Math.max(1e-9, ...run.weeks.map((w) => lostIn(run, w)))
  return (
    <span className="invh-mi" aria-hidden="true">
      {run.weeks.map((w, i) => <i key={w.week.key} data-tone={w.alot ? "bad" : undefined} style={{ "--d": i, transform: `scaleY(${Math.max(0.06, lostIn(run, w) / top).toFixed(3)})` } as CSSProperties} />)}
    </span>
  )
}

/** Every item by what went missing over the weeks shown, most first. */
export function ItemList({ runs, weeks, cant, picked, onPick }: { runs: ReadonlyArray<ItemRun>; weeks: number; cant: ReadonlyArray<BoardItem>; picked: string | null; onPick: (id: string) => void }) {
  const href = useSurfaceHref()
  const [all, setAll] = useState(false)
  const seen = all ? runs : runs.slice(0, FEW)
  return (
    <>
      {seen.map((r, i) => (
        <Row key={r.item.id} d={i} current={r.item.id === picked} onClick={() => onPick(r.item.id)}
          lead={<Photo rawName={r.item.rawName} name={r.item.name} ingredientId={r.item.id} hasPhoto={r.item.hasPhoto} lg />}
          title={r.item.name}
          sub={alotWords(r.alot, weeks)}
          end={lostWords(r)}
          endSub={<>{r.total === null ? "no price yet" : null}<Mini run={r} /></>} />
      ))}
      {runs.length > seen.length ? <div className="invh-more"><Btn onClick={() => setAll(true)}>Show all {runs.length}</Btn></div> : null}
      {cant.length > 0 ? (
        <div className="invh-more">
          <p>{cant.length === 1 ? `${cant[0].name} is` : `${cant.length} items are`} left out: we can’t tell yet. {cant.some((i) => i.unit === null) ? "Most often a box has no size." : ""}</p>
          <BtnLink href={href("/dashboard/count/setup")}>Check the sizes</BtnLink>
        </div>
      ) : null}
      {runs.length === 0 && cant.length === 0 ? <Empty>Each item shows here once a store has two finished inventories.</Empty> : null}
    </>
  )
}

/** The weeks as columns: dollars missing, or why there is no figure. Weeks still being entered are left off. */
function columnsOf(board: InventoryBoard, run: ItemRun, store: PlainStore | null, single: boolean): Column[] {
  const by = new Map(run.weeks.map((w) => [w.week.key, w]))
  let month = ""
  return board.weeks.flatMap((w) => {
    const x = by.get(w.key)
    if (!x && (w.current || Object.values(w.cells).every((c) => c.kind === "open"))) return []
    // A phone has no room for the month under every bar: it is said when it changes.
    const [m, day] = w.end.split(" ")
    const label = single && m === month ? day : w.end
    month = m
    const first = store ? w.cells[store.id]?.kind === "first" : false
    const off = !x ? (first ? "First one" : "Not counted") : !x.judged ? "Can\u2019t tell" : undefined
    const value = x ? lostIn(run, x) : 0
    const text = run.total !== null ? usdWords(value) : num(value)
    return [{ key: w.key, label, value, text, off, tone: x?.alot ? ("bad" as const) : undefined, aria: `Week ending ${w.end}: ${off ?? `${text} missing`}` }]
  })
}

export function ItemCard({ board, run, store, weeks, single, onBack }: { board: InventoryBoard; run: ItemRun; store: PlainStore | null; weeks: number; single: boolean; onBack?: () => void }) {
  const href = useSurfaceHref()
  const { item } = run
  const stores = byStore(board, item)
  const top = Math.max(1e-9, ...stores.map((s) => (run.total !== null ? (s.run.total ?? 0) : s.run.missing)))
  const worst = worstOf(board, item, store?.id ?? null)
  return (
    <CardView
      at={`${item.id}/${store?.id ?? ""}`}
      title={item.name}
      sub={`${store?.name ?? "All stores"}, ${weeks} ${weeks === 1 ? "week" : "weeks"}`}
      lead={<Photo rawName={item.rawName} name={item.name} ingredientId={item.id} hasPhoto={item.hasPhoto} lg />}
      end={lostWords(run)}
      onBack={onBack}
    >
      <ListHead aside={run.total !== null ? "In dollars" : `In ${item.unit?.noun ?? "its own unit"}, no price yet`}>Missing each week</ListHead>
      <Columns items={columnsOf(board, run, store, single)} height={190} />
      <ListHead>By store</ListHead>
      {stores.map((s, i) => {
        const v = run.total !== null ? (s.run.total ?? 0) : s.run.missing
        return (
          <div key={s.store.id} className="inv-i inv-in" style={{ "--d": i } as CSSProperties}>
            <StoreBadge store={s.store} size={34} />
            <span className="inv-x">
              <b>{s.store.name}</b>
              <small>{s.judged ? alotWords(s.run.alot, s.run.weeks.length) : "Can\u2019t tell yet"}</small>
              {s.judged ? <span className="invh-bar" aria-hidden="true"><i style={{ "--c": s.store.accent, "--d": i, transform: `scaleX(${(v / top).toFixed(3)})` } as CSSProperties} /></span> : null}
            </span>
            {s.judged ? <span className="inv-e"><b>{run.total !== null ? usdWords(v) : num(v)}</b></span> : null}
          </div>
        )
      })}
      <Acts>
        {worst ? <BtnLink go href={href(`/dashboard/count?${new URLSearchParams({ week: worst.week.key, store: worst.store.id, item: item.id })}`)}>See its worst week, {worst.week.end}</BtnLink> : null}
        <BtnLink href={href(`/dashboard/ingredients/${item.id}`)}>See its price and bills</BtnLink>
      </Acts>
    </CardView>
  )
}
