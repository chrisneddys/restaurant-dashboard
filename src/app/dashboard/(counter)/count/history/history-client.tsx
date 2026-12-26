"use client"

import "@/styles/counter-inv-history.css"
import { Section, useCounterTransition } from "@/components/counter"
import { Tabs } from "@/components/counter/ui"
import type { InventoryHistory, InventoryHistorySections } from "@/lib/counter/adapters/inventory-history"
import type { SectionSources } from "@/lib/counter/adapters/types"
import { dueOf, dueWords, itemRuns, openingCell } from "@/lib/counter/inventory-history"
import { lowerName } from "@/lib/counter/inventory-home"
import { usdWords } from "@/lib/counter/inventory-plain"
import { SayHost } from "../kit/bits"
import { Board, BoardSkeleton } from "../kit/board"
import { InvHead } from "../kit/inv-head"
import { useInvView, useSingle } from "../kit/view"
import { ItemCard, ItemList } from "./items"
import { InventoryCard, OthersCard } from "./week-card"
import { WeeksBoard } from "./weeks-board"

/** What the address holds: the tab, the picked inventory (its week and store) or item, the card's tab and the store the items are for. */
const KEYS = ["tab", "week", "at", "part", "item", "store"] as const
export type HistoryView = ReturnType<typeof useInvView<(typeof KEYS)[number]>>

/** `?at=` for the list of inventories that are not on the board. */
export const OLDER = "older"

export function HistoryClient({ phone = false, sections }: { phone?: boolean; sections: SectionSources<InventoryHistorySections> }) {
  const { pending } = useCounterTransition()
  return (
    <SayHost>
      <InvHead />
      <Section bare title="Past inventories" data={sections.history} pending={pending} placeholder={<BoardSkeleton phone={phone} bar rows={7} />}>
        {(d) => <History data={d} phone={phone} />}
      </Section>
    </SayHost>
  )
}

const TABS = [{ key: "weeks", label: "Weeks" }, { key: "items", label: "Items" }]

function History({ data, phone }: { data: InventoryHistory; phone: boolean }) {
  const nav = useInvView(KEYS)
  const single = useSingle(phone)
  const tabs = (
    <Tabs label="Show" active={nav.view.tab === "items" ? "items" : "weeks"} items={TABS}
      onSelect={(k) => nav.go({ tab: k === "items" ? k : null, week: null, at: null, part: null, item: null })} />
  )
  return nav.view.tab === "items" ? <Items data={data} single={single} nav={nav} tabs={tabs} /> : <Weeks data={data} single={single} nav={nav} tabs={tabs} />
}

type TabProps = { data: InventoryHistory; single: boolean; nav: HistoryView; tabs: React.ReactNode }

function Weeks({ data: { board, others }, single, nav, tabs }: TabProps) {
  const { view, go, back } = nav
  const due = dueOf(board)
  const week = board.weeks.find((w) => w.key === view.week)
  const store = board.stores.find((s) => s.id === view.at)
  const older = view.at === OLDER && others.length > 0
  const picked = week && store ? { week, store } : null
  const at = picked ?? openingCell(board, view.store)
  const close = () => back({ week: null, at: null, part: null })
  const onBack = single ? close : undefined
  const pick = (patch: { week: string | null; at: string }) => go({ part: null, ...patch }, single)
  return (
    <Board
      single={single}
      big={due.due > 0 ? due.done : null}
      say={due.due > 0
        ? <>of {due.due} {due.due === 1 ? "inventory" : "inventories"} done in {due.weeks} {due.weeks === 1 ? "week" : "weeks"}. <b>{dueWords(due)}</b> Dollars are what was missing.</>
        : <><b>No inventory is finished yet.</b> Each one shows here once it is.</>}
      bar={tabs}
      list={<WeeksBoard board={board} others={others.length} older={older} picked={older ? null : single ? picked : at} onPick={(w, s) => pick({ week: w, at: s })} onOlder={() => pick({ week: null, at: OLDER })} />}
      card={older ? <OthersCard others={others} onBack={onBack} /> : at ? (
        <InventoryCard key={`${at.week.key}/${at.store.id}`} board={board} week={at.week} store={at.store} part={view.part} onPart={(part) => go({ part })} onBack={onBack} onMoved={close} />
      ) : null}
      cardLabel={older ? "Older and unfinished inventories" : at ? `${at.store.name}, week ending ${at.week.end}` : "An inventory"}
      open={older || picked !== null}
      onBack={close}
    />
  )
}

function Items({ data: { board }, single, nav, tabs }: TabProps) {
  const { view, go, back } = nav
  const store = board.stores.find((s) => s.id === view.store) ?? null
  const { runs, weeks, cant } = itemRuns(board, store?.id ?? null)
  const asked = runs.find((r) => r.item.id === view.item)
  const run = asked ?? runs[0]
  const top = runs[0]
  const lost = top && (top.total ?? 0) >= 1 ? top : null
  const close = () => back({ item: null })
  const span = `${weeks} ${weeks === 1 ? "week" : "weeks"}`
  return (
    <Board
      single={single}
      big={lost ? usdWords(lost.total ?? 0) : null}
      say={lost
        ? <>of {lowerName(lost.item.name)} went missing in {span}{lost.alot > 0 ? <>. <b>It is the item to watch{store ? ` at ${store.name}` : ""}.</b></> : <>, <b>the most of any item{store ? ` at ${store.name}` : ""},</b> but never a lot in one week.</>}</>
        : runs.length > 0
          ? <><b>Nothing with a price went missing{store ? ` at ${store.name}` : ""}</b> in {span}.</>
          : <><b>Nothing to add up yet{store ? ` at ${store.name}` : ""}.</b> It takes two finished inventories in a row.</>}
      bar={<>
        {tabs}
        {board.stores.length > 1 ? (
          <Tabs label="Store" active={store?.id ?? "all"} onSelect={(k) => go({ store: k === "all" ? null : k })}
            items={[{ key: "all", label: "All" }, ...board.stores.map((s) => ({ key: s.id, label: s.name }))]} />
        ) : null}
      </>}
      list={<ItemList key={store?.id ?? "all"} runs={runs} weeks={weeks} cant={cant} picked={single ? null : (run?.item.id ?? null)} onPick={(item) => go({ item }, single)} />}
      card={run ? <ItemCard board={board} run={run} store={store} weeks={weeks} single={single} onBack={single ? close : undefined} /> : null}
      cardLabel={run?.item.name ?? "An item"}
      open={asked !== undefined}
      onBack={close}
    />
  )
}
