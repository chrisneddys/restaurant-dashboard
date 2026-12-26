"use client"

import "@/styles/counter-inv-week.css"
import { useState } from "react"
import { Section, useCounterTransition } from "@/components/counter"
import { Freshness } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ThisWeekSections } from "@/lib/counter/adapters/this-week"
import { weekTotals, type BoardCell, type BoardStore } from "@/lib/counter/inventory-board"
import { missingDollars, usdWords } from "@/lib/counter/inventory-plain"
import { openStore, weekSay, weekTone, type StripWeekData, type ThisWeek } from "@/lib/counter/this-week"
import { ListHead, Ring, Row, SayHost, Split, WeekStrip } from "./kit/bits"
import { Board, BoardSkeleton } from "./kit/board"
import { InvHead } from "./kit/inv-head"
import { useInvView, useSingle } from "./kit/view"
import { Photo } from "./photo"
import { StoreCard } from "./this-week/store-card"
import { useWeeks } from "./this-week/use-weeks"

/** What the address holds: the week, the store, an inventory's id (old links name both that way), the open item and the card's tab. */
const KEYS = ["week", "store", "inv", "item", "tab"] as const
export type WeekNav = ReturnType<typeof useInvView<(typeof KEYS)[number]>>

/**
 * Inventory, This week: what is missing across the stores for one week, a row
 * per store and the items to look at first, and the picked store's card. One
 * client for the desk and the phone; everything a tap changes is in the
 * address.
 */
export function HomeClient({ phone = false, sections }: { phone?: boolean; sections: SectionSources<ThisWeekSections> }) {
  const { pending } = useCounterTransition()
  return (
    <SayHost>
      <InvHead />
      <Section bare title="This week" data={sections.week} pending={pending} placeholder={<BoardSkeleton phone={phone} layout="wide" rows={6} />}>
        {(d) => (d ? <Week data={d} phone={phone} /> : null)}
      </Section>
    </SayHost>
  )
}

function Week({ data, phone }: { data: ThisWeek; phone: boolean }) {
  const nav = useInvView(KEYS)
  const { view, go, back } = nav
  const single = useSingle(phone)
  const [from, setFrom] = useState<-1 | 0 | 1>(0)
  const week = data.weeks.find((w) => w.key === view.week) ?? data.weeks.find((w) => w.key === data.open)!
  const asked = data.stores.find((s) => s.id === view.store)
  const store = asked ?? data.stores.find((s) => s.id === (view.inv ? data.store : openStore(week, data.stores, null)))!
  const { rows, error, again, got } = useWeeks(data, week.key)
  const totals = weekTotals(week, data.stores)

  /** Another week, keeping the item (its weeks are tapped through) or not. */
  const pickWeek = (key: string, item: string | null = null) => {
    setFrom(key < week.key ? -1 : 1)
    go(item ? { week: key, inv: null, store: store.id, item } : { week: key, inv: null, item: null, ...(single ? { store: null, tab: null } : {}) })
  }
  const pick = (patch: { store: string; item: string | null }) => {
    setFrom(patch.item ? 1 : 0)
    go({ ...patch, tab: null, inv: null, week: week.key }, single)
  }
  const close = () => back({ store: null, inv: null, item: null, tab: null, week: week.key })

  return (
    <Board
      single={single}
      layout="wide"
      big={totals.dollars === null ? null : usdWords(totals.dollars)}
      say={weekSay(week, data.stores).map((s, i) => <span key={i}>{i > 0 ? " " : null}{s.strong ? <b>{s.text}</b> : s.text}</span>)}
      control={<Weeks weeks={data.weeks} week={week.key} onWeek={pickWeek} />}
      list={
        <>
          {data.stores.map((s, i) => <StoreRow key={s.id} store={s} cell={week.cells[s.id]} d={i} current={!single && s.id === store.id} onClick={() => pick({ store: s.id, item: null })} />)}
          {week.look.length > 0 ? (
            <>
              <ListHead aside={data.stores.length > 1 ? "All stores" : undefined}>Look at these first</ListHead>
              {week.look.map((x, i) => (
                <Row
                  key={`${x.storeId}/${x.id}`}
                  d={i + data.stores.length}
                  lead={<Photo rawName={x.rawName} name={x.name} ingredientId={x.id} hasPhoto={x.hasPhoto} lg />}
                  title={x.name}
                  sub={[data.stores.find((s) => s.id === x.storeId)?.name, x.amount].filter(Boolean).join(", ")}
                  end={x.dollars === null ? <span className="mut">No price</span> : <span className="bad">{usdWords(x.dollars)}</span>}
                  onClick={() => pick({ store: x.storeId, item: x.id })}
                />
              ))}
            </>
          ) : null}
          <div className="invw-fresh"><Freshness /></div>
        </>
      }
      card={
        <StoreCard
          data={data} week={week} store={store} rows={rows} got={got} error={error} again={again}
          nav={nav} single={single} from={from} setFrom={setFrom} onWeek={pickWeek} onClose={close}
        />
      }
      cardLabel={`${store.name}, week ending ${week.end}`}
      open={Boolean(asked || view.inv)}
      onBack={() => (view.item && single ? back({ item: null }) : close())}
    />
  )
}

/** The weeks, newest last, all of them in view. */
function Weeks({ weeks, week, onWeek }: { weeks: StripWeekData[]; week: string; onWeek: (key: string) => void }) {
  return (
    <div className="invw-weeks">
      <WeekStrip
        week={week}
        onWeek={onWeek}
        weeks={weeks.map((w) => {
          const [month, day] = w.end.split(" ")
          const t = weekTone(w)
          return { key: w.key, top: w.current ? "Now" : month, date: day, tone: t.tone, say: `Week ending ${w.end}, ${t.say}` }
        })}
      />
    </div>
  )
}

function StoreRow({ store, cell, d, current, onClick }: { store: BoardStore; cell: BoardCell; d: number; current: boolean; onClick: () => void }) {
  const row = { title: store.name, d, current, onClick }
  if (cell.kind === "none") return <Row {...row} lead={<Ring done={0} of={1} tone="bad" text="!" />} sub={<span className="bad">Not counted</span>} />
  if (cell.kind === "open") {
    return <Row {...row} lead={<Ring done={cell.done} of={cell.total} />} sub={cell.countId ? [`${cell.done} of ${cell.total} counted`, cell.by].filter(Boolean).join(", ") : "Not started yet"} chevron />
  }
  if (cell.kind === "first") return <Row {...row} lead={<Ring done={1} of={1} />} sub="First inventory" chevron />
  const t = cell.tally
  const dollars = missingDollars(t)
  return (
    <Row
      {...row}
      lead={<Ring done={1} of={1} />}
      sub={<>{t.missing > 0 ? <span className="bad">{t.missing} missing a lot</span> : "Nothing missing a lot"}{t.over > 0 ? `, ${t.over} over-ordered` : null}</>}
      extra={<Split parts={[
        { key: "missing", label: "Missing a lot", value: t.missing, tone: "bad" },
        { key: "over", label: "Over-ordered", value: t.over, tone: "warn" },
        { key: "cant", label: "Can\u2019t tell yet", value: t.cant, tone: "mut" },
        { key: "ok", label: "Adds up", value: t.ok, tone: "good" },
      ]} />}
      end={dollars === null ? "No price" : usdWords(dollars)}
      endSub="missing"
    />
  )
}
