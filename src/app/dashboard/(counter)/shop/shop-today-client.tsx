"use client"

import type { CSSProperties } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { OrderLine, TodayData, TodaySections } from "@/lib/counter/adapters/shop"
import { OrderRow, ShopGlyphMark, ShopHead, ShopLegend } from "./shop-ui"
import { Answer, Fold, BigNumber, Tile, Tiles } from "@/components/counter/ui"

/**
 * Shop — Today. The desk in one screen: late orders on top, then the ship
 * queue and the pickup counter, each with its one next step as a button, and
 * what is about to sell out. Sales sit at the bottom: they are a glance, not
 * a job.
 */
export function ShopTodayClient({ sections }: { sections: SectionSources<TodaySections> }) {
  usePageChrome({
    leaf: "Shop",
    askSuggestions: ["What sold best on the shop this month?", "Which shop orders are late?"],
  })
  const { pending } = useCounterTransition()

  return (
    <>
      <ShopHead sub="chrisneddys.com merch · orders, stock and pickup" />
      <Section bare title="Today" data={sections.today} pending={pending}>
        {(d) => (
          <div className="sh-page">
            <Answer>{sayToday(d.counts)}</Answer>
            {d.paused && <Paused note={d.paused.note} />}
            <Fold summary={d.late.length > 0 ? `This week in numbers · ${d.late.length} late` : "This week in numbers"}>
              <Top data={d} />
            </Fold>
          </div>
        )}
      </Section>
      <Section title="To ship" meta={(d) => `${d.toShip.length} waiting`} data={sections.today} pending={pending} pad={false}>
        {(d) => <Queue rows={d.toShip} main empty="Nothing to ship. Every paid order is out the door." />}
      </Section>
      <Section
        title="Pickup"
        meta={(d) => (d.pickupAddress ? d.pickupAddress : "Pickup is off")}
        data={sections.today}
        pending={pending}
        pad={false}
      >
        {(d) => <Queue rows={d.pickup} main={d.toShip.length === 0} empty="No pickup orders waiting." />}
      </Section>
      <div className="ck-split">
        <Section title="Sales, last 7 days" meta={(d) => `${d.sales7.orders} orders`} data={sections.today} pending={pending}>
          {(d) => <Sales data={d} />}
        </Section>
        <Section title="Running low" meta={(d) => (d.lowStock.length ? `${d.lowStock.length} items` : undefined)} data={sections.today} pending={pending} pad={false}>
          {(d) => <Low data={d} />}
        </Section>
      </div>
      <div style={{ padding: "4px 2px" }}>
        <ShopLegend />
      </div>
    </>
  )
}

function sayToday(c: TodayData["counts"]): string {
  const jobs = [
    c.toShip > 0 ? `${c.toShip} ${c.toShip === 1 ? "order" : "orders"} to ship${c.lateToShip > 0 ? ` (${c.lateToShip} late)` : ""}` : null,
    c.toBag > 0 ? `${c.toBag} to bag for pickup` : null,
    c.readyForPickup > 0 ? `${c.readyForPickup} waiting at the counter` : null,
  ].filter((x) => x !== null)
  if (jobs.length === 0) return "Nothing to do. Every paid order is out the door."
  const list = jobs.length === 1 ? jobs[0] : `${jobs.slice(0, -1).join(", ")} and ${jobs.at(-1)}`
  return `You have ${list}.`
}

function Paused({ note }: { note: string | null | undefined }) {
  const surface = useSurfaceHref()
  return (
    <div className="sh-banner" role="status">
      <ShopGlyphMark glyph="late" title="Shop paused" />
      <span>
        <b>The shop is paused.</b> <span className="ck-meta">{note ?? "Customers can look but not buy."}</span>
      </span>
      <Link className="btn" href={surface("/dashboard/shop/settings")}>
        Open settings
      </Link>
    </div>
  )
}

function Top({ data }: { data: TodayData }) {
  const surface = useSurfaceHref()
  const c = data.counts
  return (
    <div style={{ display: "grid", gap: 10 }}>
      {data.late.length > 0 && (
        <div className="ck-alerts">
          {data.late.map((o) => (
            <div className="ck-alert" key={o.id}>
              <ShopGlyphMark glyph="late" />
              <span>
                <b>
                  #{o.number.replace(/^CNE-/, "")} paid {o.placed} and not shipped.
                </b>{" "}
                <span className="ck-meta">
                  {o.customer} · {o.items}
                </span>
              </span>
              <Link className="btn" href={surface(`/dashboard/shop/orders?order=${encodeURIComponent(o.id)}`)}>
                Open order
              </Link>
            </div>
          ))}
        </div>
      )}
      <Tiles>
        <Tile label="To ship" value={c.toShip} sub={c.lateToShip ? `${c.lateToShip} late` : "None late"} bad={c.lateToShip > 0} href={surface("/dashboard/shop/orders")} />
        <Tile label="To bag" value={c.toBag} sub="Pickup orders to pack" href={surface("/dashboard/shop/orders")} />
        <Tile label="At the counter" value={c.readyForPickup} sub="Bagged, waiting for the customer" href={surface("/dashboard/shop/orders")} />
        <Tile label="Done this week" value={c.doneLast7} sub="Shipped or picked up" href={surface("/dashboard/shop/orders?filter=all")} />
      </Tiles>
    </div>
  )
}

function Queue({ rows, empty, main }: { rows: OrderLine[]; empty: string; main?: boolean }) {
  const surface = useSurfaceHref()
  if (rows.length === 0) return <p className="sh-empty">{empty}</p>
  return (
    <div className="sh-queue">
      {rows.map((o, i) => (
        <OrderRow key={o.id} o={o} main={main && i === 0} href={surface(`/dashboard/shop/orders?order=${encodeURIComponent(o.id)}`)} />
      ))}
    </div>
  )
}

function Sales({ data }: { data: TodayData }) {
  const max = Math.max(1, ...data.sales7.days.map((d) => d.cents))
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div className="ck-spread">
        <BigNumber
          label="Last 7 days"
          value={data.sales7.total}
          vs={{ change: "", tone: "flat", against: data.sales7.refunded === "$0.00" ? "No refunds" : `${data.sales7.refunded} refunded` }}
        />
      </div>
      <div className="sh-spark" role="img" aria-label={data.sales7.days.map((d) => `${d.label} ${d.amount}`).join(", ")}>
        {data.sales7.days.map((d, i) => (
          <span key={d.label} title={`${d.label} · ${d.amount}`}>
            <i style={{ height: `${Math.round((d.cents / max) * 100)}%`, "--i": i } as CSSProperties} />
            <em>{d.label}</em>
          </span>
        ))}
      </div>
    </div>
  )
}

function Low({ data }: { data: TodayData }) {
  const surface = useSurfaceHref()
  if (data.lowStock.length === 0) return <p className="sh-empty">Nothing is close to selling out.</p>
  return (
    <table className="ck-table">
      <tbody>
        {data.lowStock.map((p) => (
          <tr key={p.productId}>
            <td>
              <Link className="sh-rowlink" href={surface(`/dashboard/shop/products?product=${encodeURIComponent(p.productId)}`)}>
                <b>{p.name}</b>
              </Link>
            </td>
            <td className={p.out ? "sh-low" : ""} style={{ textAlign: "right" }}>
              {p.left}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
