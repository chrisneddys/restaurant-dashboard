"use client"

import { useEffect, useState, type CSSProperties, type FormEvent } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import type { DraftRow, DraftVendor } from "@/lib/counter/adapters/draft-orders"
import { openOrder, type Loaded, type OrderLoad } from "@/lib/counter/actions/inventory-plain"
import {
  daysLeftSay,
  daysLeftShare,
  orderDoubtSay,
  orderFromSay,
  orderSay,
  orderText,
  orderUnsizedSay,
  usd,
  vendorWhen,
  type OrderBoard,
  type OrderStore,
} from "@/lib/counter/inventory-home"
import { NO_VENDOR } from "@/lib/counter/draft-orders"
import { vendorHref } from "@/lib/counter/links"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { qtyWords } from "@/lib/counter/inventory-plain"
import { listWords } from "@/lib/counter/bought-vs-sold-words"
import { markOrderSent } from "@/lib/counter/actions/sent-orders"
import { saveVendorDays } from "@/lib/counter/actions/vendor-days"
import { Button, ButtonLink, Status, useAct } from "@/components/counter/ui"
import { CrewSaid } from "../crew-said"
import { SentOrders } from "./sent-orders"
import { FigureSkeleton, Icon, Photo, Rise, useInv } from "../inventory-ui"
import { useTabOpened } from "./lazy"

/**
 * To order, on one store's screen: the store's draft order, a card per
 * vendor, most urgent first, with − and + in reach of a thumb and a button
 * that copies a vendor's order as text. Nothing here places an order.
 *
 * Items How it adds up tags Over-ordered are left off the list (the owner's
 * ask, 2026-12-17): there is more of them on the shelf than the week sold, so
 * ordering more makes it worse. A line under the answer names them.
 *
 * Read the first time the tab opens (`openOrder`), never with the page.
 */
export function OrderTab({ storeId }: { storeId: string }) {
  const opened = useTabOpened("order")
  const [got, setGot] = useState<Loaded<OrderLoad> | null>(null)
  const [tries, setTries] = useState(0)
  /** Bumped with each list that lands, so an open days box closes on it. */
  const [list, setList] = useState(0)
  useEffect(() => {
    if (!opened) return
    let live = true
    openOrder({ storeId }).then(
      (r) => {
        if (!live) return
        setGot(r)
        setList((n) => n + 1)
      },
      () => live && setGot({ ok: false, error: "This did not load. Try again." }),
    )
    return () => {
      live = false
    }
  }, [opened, storeId, tries])
  if (!got) return <OrderLoading />
  if (!got.ok) {
    return (
      <p className="ih-status" data-tone="bad" role="status">
        {got.error} <Button variant="quiet" onClick={() => { setGot(null); setTries(tries + 1) }}>Try again</Button>
      </p>
    )
  }
  const store = got.data.board.stores.find((s) => s.id === storeId)
  if (!store) return <p className="ih-lede">That store is not on this account.</p>
  const reload = () => setTries((n) => n + 1)
  return (
    <>
      <CrewSaid rows={got.data.supplies} oneStore />
      <SentOrders key={`sent:${list}`} sent={got.data.sent} onChange={reload} />
      <OneStore key={store.id} list={list} onChange={reload} board={got.data.board} store={leaveOff(store, got.data.offIds)} overNames={got.data.overNames} onWay={got.data.sent.some((s) => s.state === "way")} />
      <OffList names={got.data.offList} />
    </>
  )
}

/** The store's draft without the items tagged Over-ordered or already on the way, and without a vendor left with nothing on it. */
export function leaveOff(store: OrderStore, offIds: ReadonlyArray<string>): OrderStore {
  if (offIds.length === 0) return store
  const off = new Set(offIds)
  const vendors = store.vendors.map((v) => ({ ...v, rows: v.rows.filter((r) => !off.has(r.id)) })).filter((v) => v.rows.length > 0)
  return { ...store, vendors, lines: vendors.reduce((n, v) => n + v.rows.length, 0) }
}

export function OrderLoading() {
  return (
    <>
      <span className="sr-only" role="status">Loading</span>
      <div className="ih-headrow"><span className="ih-sk ih-sk--fig" /></div>
      <div className="ih-card ih-rows">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="ih-orow"><span className="ih-img" /><div className="ih-row__main"><FigureSkeleton /></div></div>
        ))}
      </div>
    </>
  )
}

/** One line's amount, in whole cases or, with no case size, in the item's own unit. */
const startQty = (r: DraftRow) => r.cases ?? Math.ceil(r.orderQty)

function OverLine({ names }: { names: string[] }) {
  if (names.length === 0) return null
  return (
    <p className="ih-body ip-leftoff">
      {names.length === 1 ? "1 item tagged Over-ordered is" : `${names.length} items tagged Over-ordered are`} left off this list until {names.length === 1 ? "it runs" : "they run"} low: {listWords(names)}.
    </p>
  )
}

/** Items recipes use that nothing counts, so this list cannot say when they run low. */
function OffList({ names }: { names: string[] }) {
  const to = useInv()
  if (names.length === 0) return null
  return (
    <p className="ih-body ip-leftoff">
      {names.length === 1 ? "1 item your recipes use is" : `${names.length} items your recipes use are`} not on your inventory list, so check {names.length === 1 ? "it" : "them"} yourself: {listWords(names)}. <Link href={to("/dashboard/count/setup")}>Add to the list</Link>
    </p>
  )
}

/** The order went out, by text or email: kept, so it is not asked for again and its bill can be checked. */
function MarkSent({ storeId, v, of, onSent }: { storeId: string; v: DraftVendor; of: (r: DraftRow) => number; onSent: () => void }) {
  const { act, stateOf, error } = useAct()
  const lines = v.rows.flatMap((r) => (of(r) > 0 ? [{ id: r.id, qty: of(r) }] : []))
  return (
    <div className="ih-lead">
      <Button state={stateOf("sent")} doneLabel="Saved" disabled={lines.length === 0} aria-label={`I sent the ${v.vendor} order`} onClick={() => act("sent", () => markOrderSent({ storeId, vendor: v.vendor, lines }), { done: "Saved", onDone: onSent })}>
        I sent this order
      </Button>
      {error ? <span className="ih-status" data-tone="bad" role="alert">{error === "network" ? "That didn't save. Try again." : error}</span> : null}
    </div>
  )
}

/** How long the vendor takes, and a place to change it: it decides when to order and how much. */
function VendorDays({ v, onSaved }: { v: DraftVendor; onSaved: () => void }) {
  const [open, setOpen] = useState(false)
  const [days, setDays] = useState(String(v.leadDays))
  const { act, stateOf, busy, error } = useAct()
  const save = (e: FormEvent) => {
    e.preventDefault()
    act("days", () => saveVendorDays({ vendor: v.vendor, days: days.trim() === "" ? NaN : Number(days) }), { done: "Saved", onDone: onSaved })
  }
  if (!open) {
    return (
      <p className="ih-lead ih-cap">
        {v.lead}. <Button variant="quiet" aria-label={`Change how long ${v.vendor} takes`} onClick={() => setOpen(true)}>Change</Button>
      </p>
    )
  }
  return (
    <form className="ih-lead" onSubmit={save}>
      <label className="ih-cap">
        Days from ordering to arriving
        <input type="number" inputMode="numeric" min={0} max={30} step={1} value={days} autoFocus onChange={(e) => setDays(e.target.value)} />
      </label>
      <Button type="submit" state={stateOf("days")} doneLabel="Saved">Save</Button>
      <Button variant="quiet" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
      {error ? <span className="ih-status" data-tone="bad" role="alert">{error === "network" ? "That didn't save. Try again." : error}</span> : null}
    </form>
  )
}

function OneStore({ board, store, overNames, onWay, list, onChange }: { board: OrderBoard; store: OrderStore; overNames: string[]; onWay: boolean; list: number; onChange: () => void }) {
  const to = useInv()
  const rows = store.vendors.flatMap((v) => v.rows)
  /** Only the amounts changed by hand; the rest follow the list. */
  const [qty, setQty] = useState<Record<string, number>>({})
  const redrafted = (v: DraftVendor) => {
    // New days are a new draft for this vendor, and a sent order leaves the list. The other vendors' amounts stay.
    setQty((q) => Object.fromEntries(Object.entries(q).filter(([id]) => !v.rows.some((r) => r.id === id))))
    setCopied(null)
    onChange()
  }
  const [copied, setCopied] = useState<{ vendor: string; ok: boolean } | null>(null)
  const of = (r: DraftRow) => qty[r.id] ?? startQty(r)
  const step = (r: DraftRow, d: number) => setQty((q) => ({ ...q, [r.id]: Math.max(0, (q[r.id] ?? startQty(r)) + d) }))
  const dollarsOf = (list: DraftRow[]) => {
    const priced = list.filter((r) => r.eachDollars !== null)
    return priced.length ? priced.reduce((t, r) => t + of(r) * r.eachDollars!, 0) : null
  }
  const live = rows.filter((r) => of(r) > 0)
  const doubt = orderDoubtSay(board, store)

  const textOf = (v: DraftVendor) => orderText(v.vendor, store.name, v.rows.map((r) => ({ name: r.name, qty: of(r), unit: r.buy })))
  const copy = async (vs: DraftVendor[], what: string) => {
    try {
      await navigator.clipboard.writeText(vs.map(textOf).join("\n\n"))
      setCopied({ vendor: what, ok: true })
    } catch {
      setCopied({ vendor: what, ok: false })
    }
  }
  const unsized = orderUnsizedSay(store)
  const outNames = rows.filter((r) => r.out).map((r) => r.name)

  if (rows.length === 0) {
    return (
      <>
        {doubt ? (
          // An empty list that is empty for the wrong reason is not good news: the warning leads, and there is no tick.
          <>
            <div className="ih-empty ih-empty--doubt">
              <span className="ih-lg">Can&rsquo;t tell what {store.name} needs yet</span>
              <span className="ih-body">{store.open ? "Its inventory is entered but not finished" : "Its last finished inventory is too old or too short to order from"}, so nothing is drafted. That is not the same as having enough.</span>
            </div>
            <Rise className="ih-warnbox">
              <Icon name="warn" />
              <p className="ih-body ih-ink"><b className="ih-mid">Don&rsquo;t trust this yet</b><br />{doubt}</p>
            </Rise>
            <div className="ih-dock">
              <ButtonLink variant="primary" href={to("/dashboard/count/walk", { store: store.id, finish: store.open ? "1" : null })}>
                {store.open ? "Finish" : "Start"} {store.name}&rsquo;s inventory
              </ButtonLink>
            </div>
          </>
        ) : (
          <div className="ih-empty">
            {unsized ? null : <span className="ih-empty__tick"><Icon name="tick" /></span>}
            <span className="ih-lg">{onWay ? `Nothing else to order at ${store.name}` : unsized ? `Nothing to order at ${store.name}` : `${store.name} has enough of everything`}</span>
            <span className="ih-body">{unsized ?? "Nothing to order right now."}</span>
          </div>
        )}
        <OverLine names={overNames} />
      </>
    )
  }

  const first = store.vendors[0]
  const rest = store.vendors.slice(1)
  const firstLive = first.rows.filter((r) => of(r) > 0).length
  const status = copied
    ? copied.ok ? `Copied the ${copied.vendor}. Paste it into a text or an email.` : "Couldn't copy it. Try again."
    : rest.length > 0 ? `Then ${rest.map((v) => `${v.vendor}, ${vendorWhen(v).words.toLowerCase()}`).join("; ")}` : "Nothing is sent from here: it copies the order as text."
  return (
    <div className="ih-orders">
      <div className="ih-headrow ih-orders__wide">
        <span className="ih-lg">{orderSay({ lines: live.length, dollars: dollarsOf(live) })}</span>
        <span className="ih-cap">{orderFromSay(board, store)}</span>
      </div>
      <div className="ih-orders__wide"><OverLine names={overNames} /></div>
      {doubt ? (
        <Rise className="ih-warnbox ih-orders__wide">
          <Icon name="warn" />
          <p className="ih-body ih-ink"><b className="ih-mid">Don&rsquo;t trust this yet</b><br />This list may be short. {doubt}</p>
        </Rise>
      ) : null}
      {store.vendors.map((v, vi) => {
        const when = vendorWhen(v)
        const d = dollarsOf(v.rows)
        return (
          <Rise key={v.vendor} i={vi} className="ih-card">
            <div className="ih-vhead">
              <span className="ih-vhead__name"><b>{v.vendor === NO_VENDOR ? v.vendor : <Link className="ct-namelink" href={to(vendorHref(normalizeVendorName(v.vendor)))}>{v.vendor}</Link>}</b>{d !== null ? <span className="ih-body">&nbsp;·&nbsp;{usd(d)}</span> : null}</span>
              <Status tone={when.urgent ? "bad" : "warn"}>{when.words}</Status>
            </div>
            {v.vendor === NO_VENDOR ? null : <VendorDays key={list} v={v} onSaved={() => redrafted(v)} />}
            <div className="ih-rows">
              {v.rows.map((r, i) => {
                const say = daysLeftSay(r.daysLeft)
                const now = r.daysLeft !== null && r.daysLeft < 1
                return (
                  <div key={r.id} className="ih-orow">
                    <Link className="ih-orow__go" href={to(`/dashboard/count/item/${r.id}`, { store: store.id })}>
                      <Photo rawName={r.rawName} name={r.name} ingredientId={r.id} hasPhoto={r.hasPhoto} />
                      <span className="ih-row__main">
                        <span className="ih-mid">{r.name}</span>
                        <span className={`ih-days ${now ? "ih-days--now" : "ih-days--soon"}`}>
                          <span className="ih-days__bar"><i style={{ width: `${Math.round(daysLeftShare(r.daysLeft) * 100)}%`, "--i": i } as CSSProperties} /></span>
                          {say}
                        </span>
                      </span>
                    </Link>
                    <div className="ih-step">
                      <button type="button" aria-label={`One less ${r.name}`} onClick={() => step(r, -1)}>−</button>
                      <output aria-live="polite" aria-label={`${r.name}: ${qtyWords(of(r), r.buy)}`}>
                        <b>{of(r)}</b>
                        <span>{of(r) === 1 ? r.buy.one : r.buy.noun}</span>
                      </output>
                      <button type="button" aria-label={`One more ${r.name}`} onClick={() => step(r, 1)}>+</button>
                    </div>
                  </div>
                )
              })}
            </div>
            {v.vendor === NO_VENDOR ? null : <MarkSent key={`sent:${list}`} storeId={store.id} v={v} of={of} onSent={() => redrafted(v)} />}
          </Rise>
        )
      })}
      {rest.length > 0 || unsized || outNames.length > 0 ? (
        <div className="ih-orders__wide ih-orders__more">
          {rest.map((v) => (
            <Button key={v.vendor} onClick={() => void copy([v], `${v.vendor} order`)} disabled={v.rows.every((r) => of(r) === 0)}>
              <Icon name="copy" />
              Copy {v.vendor} order
            </Button>
          ))}
          {outNames.length > 0 ? (
            <p className="ih-body">
              {listWords(outNames)} {outNames.length === 1 ? "is" : "are"} out now by the numbers: sales since the inventory used more than it found. Check the shelf before you order.
            </p>
          ) : null}
          {unsized ? <p className="ih-body">{unsized}</p> : null}
        </div>
      ) : null}
      <div className="ih-dock ih-orders__wide">
        <div className="ih-dock__row">
          <Button variant="primary" className="ih-dock__go" onClick={() => void copy([first], `${first.vendor} order`)} disabled={firstLive === 0}>
            <Icon name="copy" />
            <span className="ih-dock__words">Copy {first.vendor} order · {firstLive}</span>
          </Button>
          {rest.length > 0 ? (
            <Button className="ih-dock__icon" aria-label="Copy the whole list, every vendor" onClick={() => void copy(store.vendors, "whole list")} disabled={live.length === 0}>
              <Icon name="list" />
            </Button>
          ) : null}
        </div>
        <p className="ih-status ih-dock__say" role="status" data-tone={copied ? (copied.ok ? "good" : "bad") : undefined}>{status}</p>
      </div>
    </div>
  )
}
