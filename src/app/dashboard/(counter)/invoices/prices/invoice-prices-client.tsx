"use client"

import { Chart, Note, Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PriceAsks, PriceHeadline, PriceMovers, PriceSections } from "@/lib/counter/adapters/prices"
import { Answer, BigNumber, BigNumbers, Freshness, Status } from "@/components/counter/ui"
import { InvoicesHead } from "../invoices-ui"
import { Photo } from "../../count/photo"
import { OpenRows } from "../../operations/stock-ui"

/**
 * Every price that moved, ranked by what the move costs at the volume you
 * actually buy. A row opens the ingredient: every delivery, every vendor's
 * price and every recipe the move reaches.
 */
export function InvoicePricesClient({ sections }: { sections: SectionSources<PriceSections> }) {
  usePageChrome({
    leaf: "Prices",
    askSuggestions: ["What is costing me more this month?", "Which prices came down?"],
  })
  const { pending } = useCounterTransition()

  return (
    <>
      <InvoicesHead title="Price changes" sub="All stores · each price against what you usually pay" />
      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <Head head={h} />}
      </Section>
      <Section
        title="Worth asking the vendor about"
        meta={(a) => (askMeta(a))}
        data={sections.asks}
        pending={pending}
        askAbout="which bills charged more than usual"
      >
        {(a) => <Asks asks={a} />}
      </Section>
      <Section
        title="What moved, by what it costs you"
        meta={(m) => `${m.rows.length} moved · last 30 days`}
        data={sections.movers}
        pending={pending}
        askAbout="what is costing me more this month"
      >
        {(m) => <Movers movers={m} />}
      </Section>
      <Section
        title="The three biggest moves, by week"
        meta={(c) => c.meta}
        data={sections.chart}
        pending={pending}
        askAbout="which prices moved this quarter"
      >
        {(c) => (
          <>
            <Chart {...c.chart} fmt={(v) => `${v.toFixed(0)}`} />
            <Note>{c.note}</Note>
          </>
        )}
      </Section>
    </>
  )
}

function Head({ head }: { head: PriceHeadline }) {
  const { worst, best } = head
  return (
    <div className="stk-head">
      <Answer>
        Price changes are {head.saving ? "saving" : "costing"} you <b>{head.net}</b> a month.{" "}
        {worst ? <><b>{worst.name}</b> costs you the most.</> : null}
      </Answer>
      <BigNumbers>
        <BigNumber label={head.saving ? "Saved" : "Extra cost"} value={head.net} vs={{ change: "", tone: "flat", against: "a month, at what you buy now" }} />
        <BigNumber label="Costs you most" value={worst?.amount ?? null} vs={{ change: "", tone: "flat", against: worst ? `${worst.name}, up ${worst.pct}` : "Nothing went up" }} />
        <BigNumber label="Saves you most" value={best?.amount ?? null} vs={{ change: "", tone: "flat", against: best ? `${best.name}, down ${best.pct}` : "Nothing went down" }} />
        <BigNumber label="Case size changed" value={String(head.packs.n)} vs={{ change: "", tone: "flat", against: `of ${head.packs.of} items` }} />
      </BigNumbers>
      <Freshness />
    </div>
  )
}

function askMeta(a: PriceAsks): string {
  if (a.rows.length > 0) return `${a.total} over the usual price · last 30 days`
  return a.stores.length > 0 ? "one store pays more than another" : "last 30 days"
}

/** One bill charged more and the next went back: the move above cannot show it, so the bill is named here. */
function Asks({ asks }: { asks: PriceAsks }) {
  if (asks.rows.length === 0 && asks.stores.length === 0) {
    return <Note bare>No bill charged well above the usual price and then went back down, and no store pays more than another.</Note>
  }
  return (
    <>
      {asks.stores.length > 0 ? <StoreGaps rows={asks.stores} /> : null}
      {asks.rows.length > 0 ? <HighBills rows={asks.rows} /> : null}
    </>
  )
}

/** The same item from the same vendor, billed at two prices: a bill from each store to send them. */
function StoreGaps({ rows }: { rows: PriceAsks["stores"] }) {
  const surface = useSurfaceHref()
  return (
    <>
      <OpenRows
        label="Items one store pays more for than another"
        cap={6}
        rows={rows.map((r) => ({
          key: r.key,
          group: r.group,
          href: surface(r.href),
          lead: <Photo rawName={r.invoiceName} name={r.name} />,
          title: r.store,
          sub: r.where,
          mid: <span className="stk-was">{r.price}</span>,
          status: r.pct ? <Status plain tone="warn">{r.pct}</Status> : <Status plain tone="good">Lowest</Status>,
          amount: r.extra ?? "",
          amountSub: r.extra ? "more in 45 days" : undefined,
        }))}
      />
      <Note>Same item, same vendor, same case. Send them both bills and ask for the lower price. Where the title has a date, that store has not bought it since, so the price may have gone up for everyone.</Note>
    </>
  )
}

function HighBills({ rows }: { rows: PriceAsks["rows"] }) {
  const surface = useSurfaceHref()
  return (
    <>
      <OpenRows
        label="Bills that charged more than usual, biggest money first"
        cap={5}
        rows={rows.map((r) => ({
          key: r.key,
          href: surface(r.href),
          lead: <Photo rawName={r.invoiceName} name={r.name} />,
          title: r.name,
          sub: r.where,
          mid: <span className="stk-was">{r.price}</span>,
          status: <Status plain tone="warn">{r.pct}</Status>,
          amount: r.extra,
          amountSub: "over usual",
        }))}
      />
      <Note>Later bills were back at the usual price. It may be a mistake or a deal that lapsed, so ask the vendor.</Note>
    </>
  )
}

function Movers({ movers }: { movers: PriceMovers }) {
  const surface = useSurfaceHref()
  return (
    <>
      <OpenRows
        label="Prices that moved, biggest money first"
        rows={movers.rows.map((r) => ({
          key: r.key,
          href: surface(r.href),
          lead: <Photo rawName={r.invoiceName} name={r.name} />,
          title: r.name,
          sub: `${r.bought} in 30 days · ${r.recipes}${r.packVaries ? " · case size changed" : ""}`,
          mid: <span className="stk-was">{r.change}</span>,
          status: <Status plain tone={r.up ? "warn" : "good"}>{r.pct}</Status>,
          amount: r.amount,
          amountSub: r.amountNote,
        }))}
      />
      <Note>{movers.note}</Note>
    </>
  )
}
