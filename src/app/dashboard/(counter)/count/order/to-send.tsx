"use client"

import { useState, type CSSProperties, type FormEvent } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { listWords } from "@/lib/counter/bought-vs-sold-words"
import { usdWords } from "@/lib/counter/inventory-plain"
import {
  arriveIn, moneySay, orderMoney, runOutSay, sendSay, shelfDays, whySay,
  type OrderLine, type OrderStoreView, type StoreOrder,
} from "@/lib/counter/order-page"
import { Btn, BtnLink, Middle, Stepper, StoreBadge } from "../kit/bits"
import { CardView } from "../kit/board"
import { Icon } from "../kit/icons"
import { Photo } from "../photo"
import { useInv } from "../inventory-ui"
import type { Orders } from "./use-orders"

type Around = { from: -1 | 0 | 1; onBack?: () => void }

/** One vendor's order at one store: each item, how long it lasts, how many to ask for, then copy it and say it went. */
export function OrderCard({ order: o, at, today, orders, from, onBack, onDone }: { order: StoreOrder; at: OrderStoreView; today: string; orders: Orders; onDone: () => void } & Around) {
  const [why, setWhy] = useState<string | null>(null)
  const m = orderMoney(o.lines, (l) => orders.qtyOf(o, l))
  const arrives = arriveIn(o)
  const { vendor } = o
  return (
    <CardView
      at={o.key}
      from={from}
      onBack={onBack}
      lead={<StoreBadge store={at.store} />}
      title={vendor ?? "No vendor yet"}
      sub={vendor ? `${at.store.name}. ${sendSay(o, today)}` : `${at.store.name}. No bill at this store says who brings these`}
      foot={
        <>
          <span className="ino-tot" aria-live="polite">
            <b>{m.dollars === null ? "No price" : usdWords(m.dollars)}</b>
            <small>{moneySay(m)}</small>
          </span>
          <Btn icon="copy" disabled={m.items === 0} onClick={() => void orders.copy(o)}>Copy</Btn>
          {vendor ? <Btn go icon="tick" disabled={m.items === 0} onClick={() => { onDone(); void orders.send({ ...o, vendor }) }}>I sent it</Btn> : null}
        </>
      }
    >
      <Doubt at={at} />
      {vendor ? <VendorDays o={o} vendor={vendor} onSave={orders.saveDays} /> : null}
      <div className="ino-list">
        {o.lines.map((l, d) => (
          <Line key={l.id} l={l} o={o} store={at.store} today={today} d={d} qty={orders.qtyOf(o, l)} open={why === l.id} onWhy={() => setWhy(why === l.id ? null : l.id)} onStep={(n) => orders.step(o, l, n)} />
        ))}
      </div>
      <p className="ino-note">Tap an item to see why.{arrives !== null && arrives < 7 ? " The bold day is when it should arrive." : ""} Nothing is sent from here: copy it, send it, then tap I sent it.</p>
      <Notes at={at} />
    </CardView>
  )
}

function Line({ l, o, store, today, d, qty, open, onWhy, onStep }: { l: OrderLine; o: StoreOrder; store: OrderStoreView["store"]; today: string; d: number; qty: number; open: boolean; onWhy: () => void; onStep: (n: number) => void }) {
  const to = useInv()
  const shelf = shelfDays(l, o, today)
  const out = runOutSay(l, today)
  const w = open ? whySay(l, o, store.name) : null
  return (
    <div className="ino-o inv-in" style={{ "--d": d } as CSSProperties}>
      <div className="ino-o__row">
        <Photo rawName={l.rawName} name={l.name} ingredientId={l.id} hasPhoto={l.hasPhoto} lg />
        <button type="button" className="ino-o__t" aria-expanded={open} onClick={onWhy}>
          <b>{l.name}</b>
          {out ? <small className={shelf?.tone === "bad" ? "bad" : undefined}>{out}</small> : null}
        </button>
        {shelf ? (
          <span className="ino-dy" data-tone={shelf.tone} aria-hidden="true">
            {shelf.days.map((x, i) => <i key={x.day} style={{ "--d": i, "--f": x.full.toFixed(2) } as CSSProperties} />)}
            {shelf.days.map((x) => <u key={x.day} data-arrives={x.arrives || undefined}>{x.letter}</u>)}
          </span>
        ) : null}
        <Stepper value={qty} unit={qty === 1 ? l.buy.one : l.buy.noun} min={qty === 0} label={l.name} onLess={() => onStep(-1)} onMore={() => onStep(1)} />
      </div>
      {w ? (
        <p className="ino-why">
          {w.from} <b>{w.so}</b>{l.eachDollars === null ? " There is no price for it yet." : ""}{" "}
          <Link href={to("/dashboard/count", { store: store.id, item: l.id })}>See its week</Link>
        </p>
      ) : null}
    </div>
  )
}

/** How long the vendor takes, and a place to change it: it decides when to order and how much. */
function VendorDays({ o, vendor, onSave }: { o: StoreOrder; vendor: string; onSave: Orders["saveDays"] }) {
  const [open, setOpen] = useState(false)
  const [days, setDays] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    const failed = await onSave(vendor, days.trim() === "" ? NaN : Number(days))
    setBusy(false)
    setError(failed)
    if (!failed) setOpen(false)
  }
  if (!open) {
    return (
      <p className="ino-days">
        <span>{o.leadSet ? `Takes ${o.leadDays} ${o.leadDays === 1 ? "day" : "days"} to come` : `Nobody has said how long ${vendor} takes, so ${o.leadDays} days is used`}</span>
        <Btn quiet aria-label={`Change how long ${vendor} takes`} onClick={() => { setDays(String(o.leadDays)); setError(null); setOpen(true) }}>{o.leadSet ? "Change" : "Set it"}</Btn>
      </p>
    )
  }
  return (
    <form className="ino-days" onSubmit={save}>
      <label>
        Days from ordering to arriving
        <input type="number" inputMode="numeric" min={0} max={30} step={1} value={days} autoFocus onChange={(e) => setDays(e.target.value)} />
      </label>
      <Btn type="submit" go disabled={busy}>Save</Btn>
      <Btn quiet disabled={busy} onClick={() => setOpen(false)}>Cancel</Btn>
      {error ? <span className="bad" role="alert">{error}</span> : null}
    </form>
  )
}

/** A list worked out from an old or part inventory says so, first. */
function Doubt({ at }: { at: OrderStoreView }) {
  if (!at.doubt) return null
  return (
    <div className="ino-doubt" role="note">
      <Icon name="warn" />
      <p><b>Don&rsquo;t trust this yet.</b> This list may be short. {at.doubt}</p>
    </div>
  )
}

/** What this store's orders leave out, and why. */
function Notes({ at }: { at: OrderStoreView }) {
  const to = useInv()
  const { over, onWay, offList, unsized, store } = at
  return (
    <>
      {onWay.length > 0 ? <p className="ino-note">Already on the way to {store.name}, so left off: {listWords(onWay)}.</p> : null}
      {over.length > 0 ? (
        <p className="ino-note">{over.length === 1 ? "1 item tagged Over-ordered is" : `${over.length} items tagged Over-ordered are`} left off {store.name}&rsquo;s orders until {over.length === 1 ? "it runs" : "they run"} low: {listWords(over)}.</p>
      ) : null}
      {unsized ? <p className="ino-note">{unsized} <Link href={to("/dashboard/count/setup")}>Add the size</Link></p> : null}
      {offList.length > 0 ? (
        <p className="ino-note">
          {offList.length === 1 ? "1 item your recipes use is" : `${offList.length} items your recipes use are`} not on your inventory list, so check {offList.length === 1 ? "it" : "them"} yourself: {listWords(offList)}. <Link href={to("/dashboard/count/setup")}>Add to the list</Link>
        </p>
      ) : null}
    </>
  )
}

/** A store with nothing to send: covered, or not known. An empty list for the wrong reason is never drawn as good news. */
export function NothingCard({ at, from, onBack }: { at: OrderStoreView } & Around) {
  const to = useInv()
  const { store } = at
  return (
    <CardView at={`none:${store.id}`} from={from} onBack={onBack} lead={<StoreBadge store={store} />} title={store.name} sub={at.doubt ? "Can\u2019t tell yet" : "Nothing to send"}>
      {at.doubt ? (
        <Middle icon="warn" tone="warn">
          <p><b>Can&rsquo;t tell what {store.name} needs yet.</b> {at.open ? "Its inventory is entered but not finished" : "Its last finished inventory is too old or too short to order from"}, so nothing is drafted. That is not the same as having enough.</p>
          <p className="mut">{at.doubt}</p>
          <BtnLink go href={to("/dashboard/count/walk", { store: store.id, finish: at.open ? "1" : null })}>{at.open ? "Finish" : "Start"} {store.name}&rsquo;s inventory</BtnLink>
        </Middle>
      ) : (
        <Middle icon={at.unsized ? "warn" : "tick"} tone={at.unsized ? "warn" : "good"}>
          <p><b>{at.onWay.length > 0 ? `Nothing else to order at ${store.name}.` : at.unsized ? `Nothing to order at ${store.name} that we can tell.` : `${store.name} has enough of everything.`}</b></p>
        </Middle>
      )}
      <Notes at={at} />
    </CardView>
  )
}
