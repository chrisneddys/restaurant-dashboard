"use client"

import { useState, type CSSProperties } from "react"
import Link from "next/link"
import { Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { OrderSections } from "@/lib/counter/adapters/inventory-home"
import type { DraftRow, DraftVendor } from "@/lib/counter/adapters/draft-orders"
import {
  ALL,
  daysLeftSay,
  daysLeftShare,
  orderDoubtSay,
  orderFigure,
  orderFromSay,
  orderSay,
  orderText,
  orderTotals,
  orderUnsizedSay,
  orderWhereSay,
  qtySay,
  usd,
  vendorWhen,
  type OrderBoard,
  type OrderStore,
} from "@/lib/counter/inventory-home"
import { listWords } from "@/lib/counter/bought-vs-sold-words"
import { Chevron, FigureSkeleton, HOME, Icon, Photo, Pill, Rise, Screen, ScreenSays, useInv, useStore } from "../inventory-ui"

/**
 * Inventory — To order. The question: what does this store need on its next
 * order, and which vendor first?
 *
 * One store: the answer (N items and what they come to), then a card per
 * vendor, most urgent first, each line with its photo, how many days are
 * left, and the amount in the order unit with a − and + in reach of a thumb.
 * The vendor with the biggest order comes first, and the main button, pinned
 * above the store bar, copies its order as plain text to paste into a text or
 * an email; the button beside it copies the whole list. Each other vendor has
 * its own button under the cards. Nothing here places an order, and the app
 * holds no vendor cut-off time, so no day to order by is shown: a vendor's
 * card says "Order today" when a line is out or about to be, and otherwise
 * how many days its first line lasts.
 *
 * Whether a store's list can be trusted is one test, `orderDoubt`: the home
 * line, the all-stores list and the store's own screen all read it. A list
 * that is empty for the wrong reason leads with the warning and has no tick.
 *
 * All stores: a row per store with its own answer, each opening that store.
 *
 * A changed amount lives on this screen until it is copied; it is not saved.
 */
export function OrderClient({ sections }: { sections: SectionSources<OrderSections> }) {
  const { pending } = useCounterTransition()
  const picked = useStore()
  return (
    <Screen title="To order" leaf="To order">
      <Section bare title="To order" data={sections.order} pending={pending} placeholder={<Loading />}>
        {(d) => {
          if (!d) return null
          const store = d.stores.find((s) => s.id === picked) ?? (d.stores.length === 1 ? d.stores[0] : null)
          // An empty list that cannot be trusted is not "0 to order": the "can't tell" mark, and words for a screen reader.
          const figures = Object.fromEntries([[ALL, orderTotals(d.stores).lines], ...d.stores.map((s) => [s.id, orderFigure(d, s)])])
          return (
            <>
              <ScreenSays meta={store ? store.name : "All stores"} figures={figures} />
              {store ? <OneStore key={store.id} board={d} store={store} /> : <AllStores board={d} />}
            </>
          )
        }}
      </Section>
    </Screen>
  )
}

function Loading() {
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

function AllStores({ board }: { board: OrderBoard }) {
  const to = useInv()
  const totals = orderTotals(board.stores)
  return (
    <>
      <div className="ih-headrow">
        <span className="ih-t20">{orderSay(totals)}</span>
        <span className="ih-cap">{orderWhereSay(board)}</span>
      </div>
      <Rise className="ih-card ih-rows">
        {board.stores.map((s) => {
          const urgent = s.vendors.flatMap((v) => v.rows).filter((r) => r.urgent).length
          const doubt = orderDoubtSay(board, s)
          return (
            <Link key={s.id} className="ih-row" href={to(`${HOME}/orders`, { store: s.id })}>
              <div className="ih-row__main">
                <b className="ih-t16">{s.name}</b>
                <span className="ih-t14">
                  {s.lines === 0
                    ? doubt ? (s.open ? "Can't tell until it's finished" : "Can't tell yet") : "Nothing to order"
                    : `${orderSay(s)}${doubt ? " · may be short" : ""}`}
                  {doubt ? "" : ` · ${orderFromSay(board, s).replace(/^F/, "f")}`}
                </span>
              </div>
              {urgent > 0 ? <Pill tone="bad" icon="clock">Order today</Pill> : null}
              <Chevron />
            </Link>
          )
        })}
      </Rise>
    </>
  )
}

/** One line's amount, in whole cases or, with no case size, in the item's own unit. */
const startQty = (r: DraftRow) => r.cases ?? Math.ceil(r.orderQty)
const wordOf = (r: DraftRow) => (r.cases !== null ? r.caseWord : r.unit)

function OneStore({ board, store }: { board: OrderBoard; store: OrderStore }) {
  const to = useInv()
  const rows = store.vendors.flatMap((v) => v.rows)
  const [qty, setQty] = useState<Record<string, number>>(() => Object.fromEntries(rows.map((r) => [r.id, startQty(r)])))
  const [copied, setCopied] = useState<{ vendor: string; ok: boolean } | null>(null)
  const of = (r: DraftRow) => qty[r.id] ?? startQty(r)
  const step = (r: DraftRow, d: number) => setQty((q) => ({ ...q, [r.id]: Math.max(0, (q[r.id] ?? startQty(r)) + d) }))
  const dollarsOf = (list: DraftRow[]) => {
    const priced = list.filter((r) => r.eachDollars !== null)
    return priced.length ? priced.reduce((t, r) => t + of(r) * r.eachDollars!, 0) : null
  }
  const live = rows.filter((r) => of(r) > 0)
  const doubt = orderDoubtSay(board, store)
  const others = board.stores.filter((s) => s.id !== store.id && s.lines > 0)

  const textOf = (v: DraftVendor) => orderText(v.vendor, store.name, v.rows.map((r) => ({ name: r.name, qty: of(r), word: wordOf(r) })))
  const copy = async (vs: DraftVendor[], what: string) => {
    try {
      await navigator.clipboard.writeText(vs.map(textOf).join("\n\n"))
      setCopied({ vendor: what, ok: true })
    } catch {
      setCopied({ vendor: what, ok: false })
    }
  }
  const unsized = orderUnsizedSay(store)
  const outNames = store.vendors.flatMap((v) => v.rows).filter((r) => r.out).map((r) => r.name)

  if (rows.length === 0) {
    return (
      <>
        {doubt ? (
          // An empty list that is empty for the wrong reason is not good news: the warning leads, and there is no tick.
          <>
            <div className="ih-empty ih-empty--doubt">
              <span className="ih-t20">Can&rsquo;t tell what {store.name} needs yet</span>
              <span className="ih-t14">{store.open ? "Its inventory is entered but not finished" : "Its last finished inventory is too old or too short to order from"}, so nothing is drafted. That is not the same as having enough.</span>
            </div>
            <Rise className="ih-warnbox">
              <Icon name="warn" />
              <p className="ih-t14 ih-ink"><b className="ih-t16">Don&rsquo;t trust this yet</b><br />{doubt}</p>
            </Rise>
          </>
        ) : unsized ? (
          <div className="ih-empty">
            <span className="ih-t20">Nothing to order at {store.name}</span>
            <span className="ih-t14">{unsized}</span>
          </div>
        ) : (
          <div className="ih-empty">
            <span className="ih-empty__tick"><Icon name="tick" /></span>
            <span className="ih-t20">{store.name} has enough of everything</span>
            <span className="ih-t14">Nothing to order right now.</span>
          </div>
        )}
        {others.length > 0 ? (
          <Rise i={1} className="ih-card">
            <Link className="ih-row" href={to(`${HOME}/orders`, { store: others[0].id })}>
              <div className="ih-row__main">
                <b className="ih-t16">{others[0].name} has {others[0].lines} to order</b>
                {others.length > 1 ? <span className="ih-t14">{listWords(others.slice(1).map((s) => `${s.name} has ${s.lines}`))}</span> : null}
              </div>
              <Chevron />
            </Link>
          </Rise>
        ) : null}
        {doubt ? (
          <div className="ih-dock">
            <Link className="ih-btn ih-btn--pri" href={to("/dashboard/count/walk", { store: store.id, finish: store.open ? "1" : null })}>
              {store.open ? "Finish" : "Start"} {store.name}&rsquo;s inventory
            </Link>
          </div>
        ) : null}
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
        <span className="ih-t20">{orderSay({ lines: live.length, dollars: dollarsOf(live) })}</span>
        <span className="ih-cap">{orderFromSay(board, store)}</span>
      </div>
      {doubt ? (
        <Rise className="ih-warnbox ih-orders__wide">
          <Icon name="warn" />
          <p className="ih-t14 ih-ink"><b className="ih-t16">Don&rsquo;t trust this yet</b><br />This list may be short. {doubt}</p>
        </Rise>
      ) : null}
      {store.vendors.map((v, vi) => {
        const when = vendorWhen(v)
        const d = dollarsOf(v.rows)
        return (
          <Rise key={v.vendor} i={vi} className="ih-card">
            <div className="ih-vhead">
              <span className="ih-vhead__name"><b>{v.vendor}</b>{d !== null ? <span className="ih-t14">&nbsp;·&nbsp;{usd(d)}</span> : null}</span>
              <Pill tone={when.urgent ? "bad" : "warn"} icon="clock">{when.words}</Pill>
            </div>
            <div className="ih-rows">
              {v.rows.map((r, i) => {
                const say = daysLeftSay(r.daysLeft)
                const now = r.daysLeft !== null && r.daysLeft < 1
                return (
                  <div key={r.id} className="ih-orow">
                    {/* Photo, name and days left are one target, the row's full height, opening the item. */}
                    <Link className="ih-orow__go" href={to(`/dashboard/count/item/${r.id}`, { store: store.id })}>
                      <Photo rawName={r.rawName} name={r.name} ingredientId={r.id} hasPhoto={r.hasPhoto} />
                      <span className="ih-row__main">
                        <span className="ih-t16">{r.name}</span>
                        <span className={`ih-days ${now ? "ih-days--now" : "ih-days--soon"}`}>
                          <span className="ih-days__bar"><i style={{ width: `${Math.round(daysLeftShare(r.daysLeft) * 100)}%`, "--i": i } as CSSProperties} /></span>
                          {say}
                        </span>
                      </span>
                    </Link>
                    <div className="ih-step">
                      <button type="button" aria-label={`One less ${r.name}`} onClick={() => step(r, -1)}>−</button>
                      <output aria-live="polite" aria-label={`${r.name}: ${qtySay(of(r), wordOf(r))}`}>
                        <b>{of(r)}</b>
                        <span>{qtySay(of(r), wordOf(r)).replace(/^[\d,]+ /, "")}</span>
                      </output>
                      <button type="button" aria-label={`One more ${r.name}`} onClick={() => step(r, 1)}>+</button>
                    </div>
                  </div>
                )
              })}
            </div>
          </Rise>
        )
      })}
      {rest.length > 0 || unsized || outNames.length > 0 ? (
        <div className="ih-orders__wide ih-orders__more">
          {rest.map((v) => (
            <button key={v.vendor} type="button" className="ih-btn" onClick={() => void copy([v], `${v.vendor} order`)} disabled={v.rows.every((r) => of(r) === 0)}>
              <Icon name="copy" />
              Copy {v.vendor} order
            </button>
          ))}
          {outNames.length > 0 ? (
            <p className="ih-t14">
              {listWords(outNames)} {outNames.length === 1 ? "is" : "are"} out now by the numbers: sales since the inventory used more than it found. Check the shelf before you order.
            </p>
          ) : null}
          {unsized ? <p className="ih-t14">{unsized}</p> : null}
        </div>
      ) : null}
      <div className="ih-dock ih-dock--pin ih-orders__wide">
        <div className="ih-dock__row">
          <button type="button" className="ih-btn ih-btn--pri ih-btn--grow" onClick={() => void copy([first], `${first.vendor} order`)} disabled={firstLive === 0}>
            <Icon name="copy" />
            <span className="ih-btn__words">Copy {first.vendor} order · {firstLive}</span>
          </button>
          {rest.length > 0 ? (
            <button type="button" className="ih-btn ih-btn--icon" aria-label="Copy the whole list, every vendor" onClick={() => void copy(store.vendors, "whole list")} disabled={live.length === 0}>
              <Icon name="list" />
            </button>
          ) : null}
        </div>
        <p className="ih-status ih-dock__say" role="status" data-tone={copied ? (copied.ok ? "good" : "bad") : undefined}>{status}</p>
      </div>
    </div>
  )
}
