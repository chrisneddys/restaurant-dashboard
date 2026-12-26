"use client"

import "@/styles/counter-inv-order.css"
import { useState, type ReactNode } from "react"
import { Section, useCounterTransition } from "@/components/counter"
import { Tabs } from "@/components/counter/ui"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { OrderPageSections } from "@/lib/counter/adapters/order-page"
import {
  DUE_WORDS, dueOf, orderMoney, sentState, things, toSendSay,
  type AskedRow, type OrderPage, type OrderStoreView, type SentOrderView, type StoreOrder,
} from "@/lib/counter/order-page"
import { usdWords } from "@/lib/counter/inventory-plain"
import { levelWords } from "@/lib/checks/supply-words"
import { Btn, Empty, ListHead, Middle, Row, SayHost, StoreBadge } from "../kit/bits"
import { Board, BoardSkeleton } from "../kit/board"
import { InvHead } from "../kit/inv-head"
import { useInvView, useSingle } from "../kit/view"
import { Photo } from "../photo"
import { AskedCard } from "./crew-asked"
import { SentCard } from "./on-the-way"
import { NothingCard, OrderCard } from "./to-send"
import { useOrders, type Amounts } from "./use-orders"

/** Rows before "Show all" (DESIGN.md "Page layout"). */
const SHOWN = 8

type Tab = "send" | "way" | "ask"

/**
 * To order, desk and phone. The question: what do I send, to whom, today?
 * Three tabs (`?tab=`): To send, On the way and Crew asked, for all the stores
 * or one (`?store=`). The amounts changed by hand are held here, over the
 * tabs, so they are what is copied and marked as sent whatever was looked at
 * in between.
 */
export function OrderClient({ sections, phone = false }: { sections: SectionSources<OrderPageSections>; phone?: boolean }) {
  const { pending } = useCounterTransition()
  const amounts = useState<Amounts>({})
  return (
    <SayHost>
      <InvHead />
      <Section title="To order" bare keep pending={pending} data={sections.page} placeholder={<BoardSkeleton phone={phone} bar />}>
        {(page) => (page ? <OrderBoardView page={page} phone={phone} amounts={amounts} /> : null)}
      </Section>
    </SayHost>
  )
}

type Item =
  | { key: string; head: string; kind: "order"; order: StoreOrder; at: OrderStoreView }
  | { key: string; head: string; kind: "nothing"; at: OrderStoreView }
  | { key: string; head: string; kind: "sent"; sent: SentOrderView; at: OrderStoreView }
  | { key: string; head: string; kind: "asked"; asked: AskedRow; at: OrderStoreView }

function OrderBoardView({ page, phone, amounts }: { page: OrderPage; phone: boolean; amounts: [Amounts, (f: (a: Amounts) => Amounts) => void] }) {
  const single = useSingle(phone)
  const { view, go, back } = useInvView(["tab", "store", "open"])
  const [all, setAll] = useState(false)
  const [from, setFrom] = useState<-1 | 0 | 1>(0)
  const tab: Tab = view.tab === "way" || view.tab === "ask" ? view.tab : "send"
  const store = page.stores.find((s) => s.store.id === view.store)?.store.id ?? null
  const mine = (id: string) => store === null || store === id
  const at = (id: string) => page.stores.find((s) => s.store.id === id)

  const o = useOrders({ page, amounts, single })
  const stores = page.stores.filter((s) => mine(s.store.id))
  const orders = page.orders.filter((x) => mine(x.storeId) && !o.isGone(x.key))
  const sent = page.sent.filter((x) => mine(x.storeId) && !o.isGone(x.id))
  const asked = page.asked.filter((x) => mine(x.storeId) && !o.isGone(x.alertId))
  const say = toSendSay(orders, stores, o.qtyOf)

  const items: Item[] =
    tab === "way" ? sent.flatMap((s) => { const w = at(s.storeId); return w ? [{ key: s.id, head: "", kind: "sent" as const, sent: s, at: w }] : [] })
    : tab === "ask" ? asked.flatMap((a) => { const w = at(a.storeId); return w ? [{ key: a.alertId, head: "", kind: "asked" as const, asked: a, at: w }] : [] })
    : [
        ...orders.map((x) => ({ key: x.key, head: DUE_WORDS[dueOf(x)], kind: "order" as const, order: x, at: at(x.storeId)! })),
        ...stores.filter((s) => !orders.some((x) => x.storeId === s.store.id))
          .sort((a, b) => Number(b.doubt !== null) - Number(a.doubt !== null))
          .map((s) => ({ key: `none:${s.store.id}`, head: s.doubt ? "Can\u2019t tell yet" : "Nothing to send", kind: "nothing" as const, at: s })),
      ]
  const capped = tab === "send" || all ? items : items.slice(0, SHOWN)
  const open = items.find((i) => i.key === view.open)
  const picked = open ?? (single ? null : (items[0] ?? null))

  const pick = (key: string) => {
    const i = items.findIndex((x) => x.key === key)
    const was = items.findIndex((x) => x.key === picked?.key)
    setFrom(single || was < 0 ? 0 : i > was ? 1 : -1)
    go({ open: key }, single)
  }
  /** After a card is dealt with: back to the list on a phone, the next one on the desk. */
  const leave = () => {
    if (single) return back({ open: null })
    const i = items.findIndex((x) => x.key === picked?.key)
    setFrom(1)
    go({ open: (items[i + 1] ?? items[i - 1])?.key ?? null })
  }
  const onBack = single ? () => back({ open: null }) : undefined

  const card = picked === null ? null
    : picked.kind === "order" ? <OrderCard key={picked.key} order={picked.order} at={picked.at} today={page.today} orders={o} from={from} onBack={onBack} onDone={leave} />
    : picked.kind === "nothing" ? <NothingCard at={picked.at} from={from} onBack={onBack} />
    : picked.kind === "sent" ? <SentCard sent={picked.sent} at={picked.at} from={from} onBack={onBack} onCopy={o.copySent} onUndo={() => { leave(); void o.undo(picked.sent) }} />
    : <AskedCard asked={picked.asked} at={picked.at} order={orders.find((x) => x.storeId === picked.asked.storeId && x.lines.some((l) => l.id === picked.asked.ingredientId)) ?? null} from={from} onBack={onBack} onClose={(how) => { leave(); void o.close(picked.asked, how) }} />

  const wrong = sent.filter((s) => s.state === "billed" && s.differs.length > 0).length
  const big = tab === "send" ? say.today : items.length
  const words: ReactNode =
    tab === "send" ? <>{say.say}{say.strong ? <> <b>{say.strong}</b></> : null}{say.after ? ` ${say.after}` : null}</>
    : tab === "way" ? <>{sent.length === 1 ? "order" : "orders"} sent in the last 3 weeks.{wrong > 0 ? <> <b>{wrong === 1 ? "One bill does" : `${wrong} bills do`} not match what you ordered.</b></> : null}</>
    : asked.length > 0 ? <>{asked.length === 1 ? "thing" : "things"} the crew say they need. <b>Order {asked.length === 1 ? "it" : "them"} or say {asked.length === 1 ? "it is" : "they are"} not needed.</b></>
    : <>things to answer. <b>Nobody is asking for anything.</b></>

  return (
    <Board
      single={single}
      big={big}
      say={words}
      bar={
        <>
          <Tabs
            label="Orders"
            active={tab}
            onSelect={(k) => { setAll(false); setFrom(0); go({ tab: k === "send" ? null : k, open: null }) }}
            items={[
              { key: "send", label: "To send", badge: <N n={say.today} /> },
              { key: "way", label: "On the way", badge: <N n={sent.length} /> },
              { key: "ask", label: single ? "Asked" : "Crew asked", badge: <N n={asked.length} /> },
            ]}
          />
          {page.stores.length > 1 ? (
            <div className="ino-stores">
              <Tabs
                label="Store"
                active={store ?? "all"}
                onSelect={(k) => { setFrom(0); go({ store: k === "all" ? null : k, open: null }) }}
                items={[{ key: "all", label: "All" }, ...page.stores.map((s) => ({ key: s.store.id, label: s.store.name }))]}
              />
            </div>
          ) : null}
        </>
      }
      list={
        <>
          {items.length === 0 ? <Empty>{tab === "way" ? "Nothing on the way." : "Nobody is asking for anything."}</Empty> : null}
          {capped.map((i, d) => (
            <div key={i.key}>
              {i.head && i.head !== capped[d - 1]?.head ? <ListHead>{i.head}</ListHead> : null}
              <ItemRow item={i} d={d} current={!single && i.key === picked?.key} qtyOf={o.qtyOf} onClick={() => pick(i.key)} />
            </div>
          ))}
          {capped.length < items.length ? <Btn quiet onClick={() => setAll(true)}>Show all {items.length}</Btn> : null}
        </>
      }
      card={card ?? <Middle icon="tick" tone="good"><p><b>{tab === "way" ? "Nothing on the way." : "All answered."}</b></p></Middle>}
      cardLabel={picked === null ? "Order" : `${titleOf(picked)}, ${picked.at.store.name}`}
      open={single && picked !== null}
      onBack={() => back({ open: null })}
    />
  )
}

const N = ({ n }: { n: number }) => (n > 0 ? <span className="ino-n">{n}</span> : null)

const titleOf = (i: Item): string =>
  i.kind === "order" ? (i.order.vendor ?? "No vendor yet") : i.kind === "sent" ? i.sent.vendor : i.kind === "asked" ? i.asked.name : "Orders"

function ItemRow({ item: i, d, current, qtyOf, onClick }: { item: Item; d: number; current: boolean; qtyOf: (o: StoreOrder, l: StoreOrder["lines"][number]) => number; onClick: () => void }) {
  const base = { d, current, onClick }
  const badge = <StoreBadge store={i.at.store} />
  if (i.kind === "nothing") {
    return <Row {...base} lead={badge} title={i.at.store.name} sub={i.at.doubt ? (i.at.open ? "Its inventory is not finished" : "It needs a new inventory first") : i.at.unsized ? "Some boxes have no size" : i.at.onWay.length > 0 ? "The rest is on the way" : "Has enough of everything"} chevron />
  }
  if (i.kind === "sent") {
    const s = sentState(i.sent)
    return <Row {...base} lead={badge} title={i.sent.vendor} sub={`${i.at.store.name}, ${things(i.sent.items.length, "item")}`} end={<span className={s.tone}>{s.words}</span>} />
  }
  if (i.kind === "asked") {
    const a = i.asked
    return <Row {...base} lead={<Photo rawName={a.rawName} name={a.name} ingredientId={a.ingredientId ?? undefined} hasPhoto={a.hasPhoto} lg />} title={a.name} sub={[i.at.store.name, levelWords(a.level), a.by].filter(Boolean).join(", ")} chevron />
  }
  const m = orderMoney(i.order.lines, (l) => qtyOf(i.order, l))
  return <Row {...base} lead={badge} title={titleOf(i)} sub={`${i.at.store.name}, ${things(m.items, "item")}`} end={m.dollars === null ? <span className="mut">No price</span> : usdWords(m.dollars)} endSub={`${i.order.lines[0].name} first`} />
}
