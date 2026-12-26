"use client"

import { useState, type CSSProperties } from "react"
import dynamic from "next/dynamic"
import { LoadingBlock, useSurfaceHref } from "@/components/counter"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import type { PlainStore } from "@/lib/counter/adapters/inventory-plain"
import type { BoardCell, BoardWeek, InventoryBoard } from "@/lib/counter/inventory-board"
import { judgedAny, mostMissing, stoodOut, tintOf, weekBefore, type OtherInventory, type StoodOut } from "@/lib/counter/inventory-history"
import { missingDollars, num, qtyWords, usdWords, whoWords } from "@/lib/counter/inventory-plain"
import { Photo } from "../photo"
import { Acts, Btn, BtnLink, Empty, ListHead, StoreBadge } from "../kit/bits"
import { CardView } from "../kit/board"
import { Icon } from "../kit/icons"
import { PastWeekActions } from "../kit/past-week-actions"

const SheetView = dynamic(() => import("../kit/sheet-view").then((m) => m.SheetView), { loading: () => <LoadingBlock /> })
const LiveInventory = dynamic(() => import("../kit/live-inventory").then((m) => m.LiveInventory), { loading: () => <LoadingBlock /> })
const NotCounted = dynamic(() => import("../kit/not-counted").then((m) => m.NotCounted), { loading: () => <LoadingBlock /> })

/** One line of an inventory by its own page: every amount, its price and its worth. */
const lineHref = (id: string) => `/dashboard/operations/inventory/counts/${id}`
const thisWeek = (q: Record<string, string>) => `/dashboard/count?${new URLSearchParams(q)}`

const PARTS = [{ key: "stood", label: "What stood out" }, { key: "counted", label: "As counted" }]
/** What stood out shows this many before "Show all". */
const FEW = 6

/** One store's inventory for one week: what stood out and how it was typed, or why there is none. */
export function InventoryCard({ board, week, store, part, onPart, onBack, onMoved }: {
  board: InventoryBoard
  week: BoardWeek
  store: PlainStore
  part: string | null
  onPart: (part: string | null) => void
  onBack?: () => void
  onMoved: () => void
}) {
  const href = useSurfaceHref()
  const cell = week.cells[store.id]
  const head = { at: `${store.id}/${week.key}`, lead: <StoreBadge store={store} />, onBack }
  if (!cell || cell.kind === "none" || cell.kind === "open") {
    return (
      <CardView {...head} title={store.name} sub={`Week ending ${week.endLong}`}>
        {cell?.kind === "open" ? <LiveInventory store={store} week={week.key} /> : <NotCounted store={store} week={week} />}
      </CardView>
    )
  }
  const counted = part === "counted" || cell.kind === "first"
  const open = <BtnLink go href={href(thisWeek({ week: week.key, store: store.id }))}>Open this week</BtnLink>
  const move = <PastWeekActions countId={cell.countId} storeId={store.id} weekLabel={week.endLong} onMoved={onMoved} />
  return (
    <CardView
      {...head}
      title={`${store.name}, ${week.end}`}
      sub={<span className="invh-who">{whoWords(cell.who)}</span>}
      tabs={cell.kind === "done" ? PARTS : undefined}
      tab={counted ? "counted" : "stood"}
      onTab={(k) => onPart(k === "counted" ? k : null)}
    >
      {counted ? (
        <>
          {cell.kind === "first" ? <p className="invh-note">The first inventory at {store.name}. The next one shows what went missing.</p> : null}
          <SheetView storeId={store.id} countId={cell.countId} />
          <Acts><BtnLink href={href(lineHref(cell.countId))}>See it line by line</BtnLink>{move}</Acts>
        </>
      ) : (
        <>
          <Stood board={board} week={week} store={store} cell={cell} />
          <Acts>{open}{move}</Acts>
        </>
      )}
    </CardView>
  )
}

function Stood({ board, week, store, cell }: { board: InventoryBoard; week: BoardWeek; store: PlainStore; cell: Extract<BoardCell, { kind: "done" }> }) {
  const href = useSurfaceHref()
  const [all, setAll] = useState(false)
  const rows = stoodOut(board, week.key, store.id)
  const now = missingDollars(cell.tally)
  const was = weekBefore(board, week.key, store.id)
  const seen = all ? rows : rows.slice(0, FEW)
  return (
    <>
      <div className="invh-s">
        <div><b data-tone={now !== null && tintOf(now, mostMissing(board)) === "bad" ? "bad" : undefined}>{now === null ? "No prices" : usdWords(now)}</b><small>missing</small></div>
        <div><b>{was === null ? "None" : usdWords(was)}</b><small>week before</small></div>
        <div><b>{num(cell.tally.ok)} of {num(board.list)}</b><small>items add up</small></div>
      </div>
      <ListHead>What stood out</ListHead>
      {rows.length === 0 ? <Empty>{judgedAny(cell) ? "Nothing was missing a lot." : "None of the items could be added up that week."}</Empty> : null}
      {seen.map((r, i) => <StoodLine key={r.item.id} row={r} d={i} href={href(thisWeek({ week: week.key, store: store.id, item: r.item.id }))} />)}
      {rows.length > seen.length ? <Acts><Btn onClick={() => setAll(true)}>Show all {rows.length}</Btn></Acts> : null}
    </>
  )
}

/** An item missing a lot or over-ordered that week, opening it in This week. */
function StoodLine({ row: { item, point, again }, href, d }: { row: StoodOut; href: string; d: number }) {
  const missing = point.tag === "missing"
  const qty = point.missing === null ? null : item.unit ? qtyWords(point.missing, item.unit) : num(point.missing)
  return (
    <Link className="inv-i inv-in" style={{ "--d": d } as CSSProperties} href={href}>
      <Photo rawName={item.rawName} name={item.name} ingredientId={item.id} hasPhoto={item.hasPhoto} lg />
      <span className="inv-x">
        <b>{item.name}</b>
        <small>{again > 0 ? `In ${again} other ${again === 1 ? "week" : "weeks"} too` : "Only this week"}</small>
      </span>
      <span className="inv-e">
        <b data-tone={missing ? "bad" : "warn"}>{missing ? (qty ? `${qty} missing` : "Missing a lot") : "Too many left"}</b>
        <small>{missing ? (point.dollars === null ? "no price yet" : `about ${usdWords(point.dollars)}`) : "more than a week sells"}</small>
      </span>
      <Icon name="next" />
    </Link>
  )
}

/** The inventories with no place on the board, each opening its own page. */
export function OthersCard({ others, onBack }: { others: ReadonlyArray<OtherInventory>; onBack?: () => void }) {
  const href = useSurfaceHref()
  const [all, setAll] = useState(false)
  const seen = all ? others : others.slice(0, 8)
  return (
    <CardView at="older" title="Older and unfinished" sub="Inventories not on the board" onBack={onBack}>
      {seen.map((o, i) => (
        <Link key={o.id} className="inv-i inv-in" data-fact="" style={{ "--d": i } as CSSProperties} href={href(lineHref(o.id))}>
          <span className="inv-x"><b>{o.store}</b><small>{o.day}</small></span>
          <span className="inv-e">
            <b data-tone={o.state === "Finished" ? undefined : "warn"}>{o.state}</b>
            <small>{o.items === 0 ? "nothing entered" : `${num(o.items)} ${o.items === 1 ? "item" : "items"}`}</small>
          </span>
          <Icon name="next" />
        </Link>
      ))}
      {others.length > seen.length ? <Acts><Btn onClick={() => setAll(true)}>Show all {others.length}</Btn></Acts> : null}
    </CardView>
  )
}
