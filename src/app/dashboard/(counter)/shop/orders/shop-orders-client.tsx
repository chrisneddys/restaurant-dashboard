"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import { markOrderPickedUp, markOrderReady } from "@/lib/counter/actions/shop"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { OrderLine, OrderView, OrdersData, OrdersSections } from "@/lib/counter/adapters/shop"
import { NEXT_STEP_LABEL, ORDER_TABS } from "@/lib/shop/status"
import { Answer, Tabs } from "@/components/counter/ui"
import { OrderRow, OutcomeLine, RefundForm, ShipForm, ShopGlyphMark, ShopHead, ShopLegend, useShopAction } from "../shop-ui"

/**
 * Shop — Orders. The open list is grouped by what the owner does next (ship,
 * bag, hand over) with that step on the row; the other lists are one run.
 * Pressing a row opens the order beside the list (above it on a phone) with
 * its address, lines and timeline. The selection lives in `?order=`, so a
 * link from Today or a customer lands on the same view.
 */
export function ShopOrdersClient({ sections }: { sections: SectionSources<OrdersSections> }) {
  usePageChrome({ leaf: "Orders" })
  const { pending } = useCounterTransition()
  return (
    <>
      <ShopHead sub="Every chrisneddys.com order · newest first" />
      <Section bare title="Orders" data={sections.orders} pending={pending}>
        {(d) => <Orders data={d} />}
      </Section>
    </>
  )
}

function useGo() {
  const surface = useSurfaceHref()
  const router = useRouter()
  const { startTransition } = useCounterTransition()
  return (q: Record<string, string | null>) => {
    const sp = new URLSearchParams(window.location.search)
    for (const [k, v] of Object.entries(q)) {
      if (v === null) sp.delete(k)
      else sp.set(k, v)
    }
    const qs = sp.toString()
    startTransition(() => router.push(surface(qs ? `/dashboard/shop/orders?${qs}` : "/dashboard/shop/orders"), { scroll: false }))
  }
}

/** The open orders in the order they are worked, late ones first in each. */
const STEPS = [
  { next: "ship", title: "Ship these" },
  { next: "ready", title: "Bag for pickup" },
  { next: "picked_up", title: "Waiting to be picked up" },
  { next: null, title: "Nothing to do yet" },
] as const

function groupsOf(rows: OrderLine[]) {
  const lateFirst = (a: OrderLine, b: OrderLine) => Number(b.glyph === "late") - Number(a.glyph === "late")
  return STEPS.map((s) => ({ ...s, rows: rows.filter((o) => o.next === s.next).sort(lateFirst) })).filter((g) => g.rows.length > 0)
}

function sayOpen(data: OrdersData): string | null {
  if (data.filter !== "open" || data.rows.length === 0) return null
  const need = data.rows.filter((o) => o.next !== null)
  const late = need.filter((o) => o.glyph === "late").length
  if (need.length === 0) return "No order needs you right now."
  // One page of the list, not every open order, when there are more to load.
  const n = `${need.length}${data.nextCursor ? " or more" : ""}`
  return `${n} ${need.length === 1 ? "order needs" : "orders need"} you${late > 0 ? `, and ${late} ${late === 1 ? "is" : "are"} late` : ""}.`
}

function Orders({ data }: { data: OrdersData }) {
  const go = useGo()
  const groups = data.filter === "open" ? groupsOf(data.rows) : [{ next: "all", title: null, rows: data.rows }]
  const say = sayOpen(data)
  return (
    <div className="sh-page">
      <Tabs
        label="Show"
        items={ORDER_TABS.map((t) => ({ key: t.filter, label: t.label }))}
        active={data.filter}
        onSelect={(filter) => go({ filter, cursor: null })}
      />
      {say && <Answer>{say}</Answer>}
      <div className={data.selected ? "ck-split sh-split" : "sh-one"}>
        <div className="sh-groups">
          {data.rows.length === 0 && (
            <p className="sh-empty">{data.filter === "open" ? "Nothing waiting. Every paid order is out the door." : "No orders here."}</p>
          )}
          {groups.map((g, gi) => (
            <section key={String(g.next)} aria-label={g.title ?? "Orders"}>
              {g.title && (
                <h3 className="sh-step">
                  {g.title} <span>{g.rows.length}</span>
                </h3>
              )}
              <div className="sh-queue">
                {g.rows.map((o, i) => (
                  <OrderRow key={o.id} o={o} main={data.filter === "open" && gi === 0 && i === 0} open={data.selected?.id === o.id} onOpen={() => go({ order: o.id })} />
                ))}
              </div>
            </section>
          ))}
          {(data.cursor || data.nextCursor) && (
            <div className="ck-spread">
              {data.cursor ? (
                <button type="button" className="btn btn--quiet" onClick={() => go({ cursor: null })}>
                  Back to newest
                </button>
              ) : (
                <span />
              )}
              {data.nextCursor && (
                <button type="button" className="btn" onClick={() => go({ cursor: data.nextCursor })}>
                  Older orders
                </button>
              )}
            </div>
          )}
          {data.rows.length > 0 && <ShopLegend />}
        </div>
        {data.selected && (
          <OrderDrawer key={`${data.selected.id}-${data.selected.status}`} o={data.selected} onClose={() => go({ order: null })} />
        )}
      </div>
    </div>
  )
}

function OrderDrawer({ o, onClose }: { o: OrderView; onClose: () => void }) {
  const { busy, outcome, run } = useShopAction()
  const [refunding, setRefunding] = useState(false)
  const hasEdition = o.lines.some((l) => l.detail.includes("Number "))
  return (
    <div className="ck-drawer">
      <div className="ck-spread">
        <h3>
          #{o.number.replace(/^CNE-/, "")} · {o.customer}
        </h3>
        <button type="button" className="btn btn--quiet" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="ck-st" style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <ShopGlyphMark glyph={o.glyph} />
        <b>{o.stateLabel}</b>
      </div>

      {o.next === "ship" && <ShipForm orderId={o.id} />}
      {o.next === "ready" && (
        <button aria-busy={busy || undefined} type="button" className="btn btn--primary" disabled={busy} onClick={() => run(() => markOrderReady({ orderId: o.id }))}>
          {NEXT_STEP_LABEL.ready}
        </button>
      )}
      {o.next === "picked_up" && (
        <button aria-busy={busy || undefined} type="button" className="btn btn--primary" disabled={busy} onClick={() => run(() => markOrderPickedUp({ orderId: o.id }))}>
          {NEXT_STEP_LABEL.picked_up}
        </button>
      )}
      <OutcomeLine outcome={outcome} />

      <dl className="ck-kv">
        <dt>Email</dt>
        <dd>{o.email ? <a href={`mailto:${o.email}`}>{o.email}</a> : "None"}</dd>
        {o.phone && (
          <>
            <dt>Phone</dt>
            <dd>
              <a href={`tel:${o.phone}`}>{o.phone}</a>
            </dd>
          </>
        )}
        <dt>{o.fulfilment === "ship" ? "Ship to" : "Pickup"}</dt>
        <dd>
          {o.shipTo ? (
            <address className="sh-addr">
              {o.shipTo.map((l) => (
                <div key={l}>{l}</div>
              ))}
            </address>
          ) : (
            "At the counter"
          )}
        </dd>
        {o.trackingNumber && (
          <>
            <dt>Tracking</dt>
            <dd>
              {o.carrier} · <span className="ck-mono">{o.trackingNumber}</span>
            </dd>
          </>
        )}
      </dl>

      <ul className="sh-lines">
        {o.lines.map((l) => (
          <li key={l.id}>
            <b>
              {l.qty} × {l.name}
            </b>
            <span className="amt">{l.price}</span>
            {l.detail && <span className="ck-mono">{l.detail}</span>}
          </li>
        ))}
      </ul>
      <div className="sh-totals">
        <span>Subtotal</span>
        <span>{o.subtotal}</span>
        <span>Shipping</span>
        <span>{o.shipping}</span>
        <span>Tax</span>
        <span>{o.tax}</span>
        <b>Total</b>
        <b>{o.total}</b>
      </div>

      <dl className="ck-kv">
        {o.timeline.map((t) => (
          <FragmentRow key={t.label} k={t.label} v={t.at} />
        ))}
      </dl>
      {o.notes.length > 0 && (
        <div className="ck-meta">
          {o.notes.map((n) => (
            <div key={n}>{n}</div>
          ))}
        </div>
      )}

      {o.canRefund &&
        (refunding ? (
          <RefundForm orderId={o.id} hasEdition={hasEdition} onDone={() => setRefunding(false)} />
        ) : (
          <div className="ck-row">
            <button type="button" className="btn btn--quiet" onClick={() => setRefunding(true)}>
              Mark refunded…
            </button>
            {o.stripeUrl && (
              <a className="btn btn--quiet" href={o.stripeUrl} target="_blank" rel="noreferrer">
                Open in Stripe
              </a>
            )}
          </div>
        ))}
    </div>
  )
}

function FragmentRow({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  )
}
