"use client"

import dynamic from "next/dynamic"
import { useState, type ReactNode } from "react"
import { LoadingBlock } from "@/components/counter"
import type { PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import type { BoardStore } from "@/lib/counter/inventory-board"
import { STATUS_ORDER, STATUS_WORDS, missingDollars, usdWords, type PlainStatus } from "@/lib/counter/inventory-plain"
import { INVENTORY_WALK_HREF } from "@/lib/counter/nav"
import { countedWords, type StripWeekData, type ThisWeek, type WeekStores } from "@/lib/counter/this-week"
import type { WeekNav } from "../home-client"
import { useInv } from "../inventory-ui"
import { Acts, Btn, BtnLink, Empty, ItemLine, Middle, StoreBadge, resultWords } from "../kit/bits"
import { CardView } from "../kit/board"
import { NotCounted } from "../kit/not-counted"
import { PastWeekActions } from "../kit/past-week-actions"

// Each is fetched when it is first opened, so the page's first load carries the list only.
const ItemView = dynamic(() => import("./item-view").then((m) => m.ItemView), { loading: () => <LoadingBlock /> })
const MovesTab = dynamic(() => import("./moves-tab").then((m) => m.MovesTab), { loading: () => <LoadingBlock /> })
const SheetView = dynamic(() => import("../kit/sheet-view").then((m) => m.SheetView), { loading: () => <LoadingBlock /> })
const LiveInventory = dynamic(() => import("../kit/live-inventory").then((m) => m.LiveInventory), { loading: () => <LoadingBlock /> })

/** Rows before "Show all": the worst first, so the ones to look at are always there. */
export const LIST_CAP = 8

export type CardProps = {
  data: ThisWeek
  week: StripWeekData
  store: BoardStore
  /** The week at every store; null while it loads. */
  rows: WeekStores | null
  /** Every week read so far, for an item's name while its week loads. */
  got: Record<string, WeekStores>
  error: string | null
  again: () => void
  nav: WeekNav
  single: boolean
  from: -1 | 0 | 1
  setFrom: (from: -1 | 0 | 1) => void
  onWeek: (key: string, item?: string | null) => void
  onClose: () => void
}

/** The picked store's week: judged, its first inventory, being entered, or not counted. An item opens inside it. */
export function StoreCard(p: CardProps) {
  const { data, week, store, rows, got, error, again, nav, single, from, setFrom, onWeek, onClose } = p
  const { view, go, back } = nav
  const cell = week.cells[store.id]
  const at = `${week.key}/${store.id}`
  const head = { title: store.name, lead: <StoreBadge store={store} />, onBack: single ? onClose : undefined, from }
  const ending = `Week ending ${week.endLong}`

  if (cell.kind === "none") return <CardView {...head} at={at} sub={ending}><NotCounted store={store} week={week} /></CardView>
  if (cell.kind === "open") {
    return <CardView {...head} at={at} sub={ending} end={cell.countId ? `${cell.done} of ${cell.total}` : undefined}><LiveInventory store={store} week={week.key} /></CardView>
  }

  const tab = view.tab === "counted" || view.tab === "moves" ? view.tab : "up"
  const counted = (
    <>
      <SheetView storeId={store.id} countId={cell.countId} />
      <Acts><CountedActs store={store} week={week} countId={cell.countId} /></Acts>
    </>
  )
  if (cell.kind === "first") {
    return (
      <CardView {...head} at={at} sub={countedWords(cell.who)} tabs={[{ key: "up", label: single ? "Items" : "What happened" }, { key: "counted", label: "As counted" }]} tab={tab === "counted" ? tab : "up"} onTab={(k) => go({ tab: k === "up" ? null : k })}>
        {tab === "counted" ? counted : <FirstOne store={store} />}
      </CardView>
    )
  }

  const mine = rows?.[store.id] ?? null
  const failed = error ? <div role="alert"><Empty>{error}</Empty><Acts middle><Btn onClick={again}>Try again</Btn></Acts></div> : null
  const row = view.item ? mine?.rows.find((r) => r.id === view.item) : undefined
  if (view.item && (row || !mine)) {
    const name = row?.name ?? Object.values(got).flatMap((w) => Object.values(w)).flatMap((w) => w.rows).find((r) => r.id === view.item)?.name ?? "Item"
    const r = row ? resultWords(row) : null
    return (
      <CardView
        title={name}
        sub={`${store.name}, week ending ${week.end}`}
        end={r && !single ? <span data-tone={r.tone}>{r.big}</span> : undefined}
        onBack={() => { setFrom(-1); back({ item: null }) }}
        at={`${at}/${view.item}`}
        from={from}
      >
        {row && mine ? <ItemView row={row} mine={mine} rows={rows!} data={data} week={week} store={store} single={single} onWeek={(k) => onWeek(k, row.id)} onSheet={() => go({ item: null, tab: "counted" })} /> : (failed ?? <LoadingBlock />)}
      </CardView>
    )
  }

  const dollars = missingDollars(cell.tally)
  const asks = mine?.hints.length ?? 0
  return (
    <CardView
      {...head}
      at={at}
      sub={countedWords(cell.who)}
      end={single || dollars === null ? undefined : <span data-tone={dollars >= 1 ? "bad" : undefined}>{usdWords(dollars)} missing</span>}
      tabs={[
        { key: "up", label: single ? "Items" : "What happened" },
        { key: "counted", label: "As counted" },
        { key: "moves", label: "Moves", badge: asks > 0 ? <span className="invw-n" aria-label={`${asks} to answer`}>{asks}</span> : undefined },
      ]}
      tab={tab}
      onTab={(k) => go({ tab: k === "up" ? null : k })}
    >
      {tab === "counted" ? counted
        : !mine ? (failed ?? <LoadingBlock />)
        : tab === "moves" ? <MovesTab key={at} week={mine} />
        : <Happened key={at} week={mine} onItem={(id) => { setFrom(1); go({ item: id, store: store.id, week: week.key, inv: null }, single) }} />}
    </CardView>
  )
}

/** Under a sheet: change an amount while its week still allows it, or put the inventory in another week. */
function CountedActs({ store, week, countId }: { store: BoardStore; week: StripWeekData; countId: string }) {
  const to = useInv()
  return (
    <>
      {week.current ? <BtnLink href={to(INVENTORY_WALK_HREF, { store: store.id })}>Change an amount</BtnLink> : null}
      <PastWeekActions countId={countId} storeId={store.id} weekLabel={week.endLong} />
    </>
  )
}

function FirstOne({ store }: { store: BoardStore }) {
  const to = useInv()
  return (
    <Middle icon="tick" tone="good">
      <p><b>This was {store.name}&rsquo;s first inventory.</b><br />A week is worked out from one inventory to the next, so what is missing shows after the next one.</p>
      <Acts middle><BtnLink href={to(INVENTORY_WALK_HREF, { store: store.id })}>Count the next one</BtnLink></Acts>
    </Middle>
  )
}

const TILES = (Object.keys(STATUS_ORDER) as PlainStatus[]).sort((a, b) => STATUS_ORDER[a] - STATUS_ORDER[b])

/** Four answers to filter by, then every item worst first. */
function Happened({ week, onItem }: { week: PlainWeek; onItem: (id: string) => void }) {
  const [only, setOnly] = useState<PlainStatus | null>(null)
  const [all, setAll] = useState(false)
  const list = only ? week.rows.filter((r) => r.figs.tag === only) : week.rows
  const shown = all || only ? list : list.slice(0, LIST_CAP)
  const key = (tone: string, label: string): ReactNode => <span><i data-tone={tone} />{label}</span>
  return (
    <>
      <div className="invw-t" role="group" aria-label="Show only">
        {TILES.map((k) => (
          <button key={k} type="button" data-status={k} aria-pressed={only === k} onClick={() => setOnly(only === k ? null : k)}>
            <b>{week.tally[k]}</b>
            <small>{STATUS_WORDS[k].replace("'", "\u2019")}</small>
          </button>
        ))}
        <i aria-hidden="true" data-on={only ? "" : undefined} style={{ transform: `translateX(calc(${only ? TILES.indexOf(only) : 0} * (100% + 6px)))` }} />
      </div>
      <p className="invw-key">
        {key("sold", "Sold")}{key("left", "Left")}{key("miss", "Missing")}
        {week.rows.some((r) => r.figs.logged > 0) ? key("warn", "Thrown out") : null}
        {week.rows.some((r) => r.figs.movedOut) ? key("moved", "Moved") : null}
      </p>
      {shown.map((r, i) => <ItemLine key={r.id} row={r} d={i} onClick={() => onItem(r.id)} />)}
      {list.length === 0 ? <Empty>Nothing here this week.</Empty> : null}
      {shown.length < list.length ? <Acts><Btn onClick={() => setAll(true)}>Show all {list.length}</Btn></Acts> : null}
    </>
  )
}
