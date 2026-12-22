"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { Note, Section, useCounterTransition, useSurfaceHref } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { VendorBasket, VendorHead, VendorInvoices, VendorSections, VendorSpend } from "@/lib/counter/adapters/vendor"
import { Answer, BigNumber, BigNumbers, Freshness, Status } from "@/components/counter/ui"
import { useScoped } from "../../../invoices/invoices-ui"
import { cellHot, cellText, Letter, OpenRows, WeekColumns } from "../../stock-ui"
import { trendWords } from "../vendors-body"

/** One vendor, desk and phone: what was bought, week by week, their invoices, and what someone else also sells. */
export function VendorBody({ title, sections }: { title: string; sections: SectionSources<VendorSections> }) {
  const { pending } = useCounterTransition()
  return (
    <>
      <div className="stk-top">
        <Section bare title="The figures" data={sections.head} pending={pending}>
          {(h) => <Head title={title} head={h} />}
        </Section>
        <Section bare title="Spend" data={sections.spend} pending={pending}>
          {(s) => <Weeks spend={s} />}
        </Section>
      </div>
      <Section title="Their invoices" meta={(i) => i.meta} data={sections.invoices} pending={pending}>
        {(i) => <Invoices title={title} invoices={i} />}
      </Section>
      <Section title="Also sold by someone else" meta={(b) => b.meta} data={sections.basket} pending={pending} askAbout="is anything cheaper somewhere else">
        {(b) => <Basket basket={b} />}
      </Section>
    </>
  )
}

function Head({ title, head }: { title: string; head: VendorHead }) {
  const [spend, invoices, items, broken, basket] = head.cells
  const price = basket.value === "—" ? null : trendWords(String(basket.value)).say
  const merged = head.sub.split(" · ")[1]
  return (
    <div className="stk-head">
      <Answer>
        {title} billed <b>{spend.value}</b> on <b>{invoices.value === "1" ? "1 invoice" : `${invoices.value} invoices`}</b>, {spend.delta}.{" "}
        {broken.value === "0" ? "Every one adds up." : <b>{broken.value === "1" ? "1 does not add up." : `${broken.value} do not add up.`}</b>}
        {merged ? ` It ${merged}.` : null}
      </Answer>
      <BigNumbers>
        <BigNumber label="Bought" value={String(spend.value)} vs={{ change: "", tone: "flat", against: `delivers ${invoices.delta ?? ""}`.replace("delivers one", "one") }} />
        <BigNumber label="Their prices" value={price} vs={{ change: "", tone: "flat", against: (basket.delta ?? "").replace("median line, ", "over ") }} />
        <BigNumber label="Items bought" value={String(items.value)} vs={{ change: "", tone: "flat", against: items.delta ?? "" }} />
      </BigNumbers>
      <Freshness />
    </div>
  )
}

function Weeks({ spend }: { spend: VendorSpend }) {
  const data = spend.chart.series[0]?.data ?? []
  return (
    <div className="stk-side">
      {/* No week to draw means no invoice carries a date; the note says so. */}
      {spend.chart.labels.length > 0 ? (
        <WeekColumns
          title={`Bought each week · ${spend.meta}`}
          label="Spend by week"
          bars={spend.chart.labels.map((label, i) => ({ label, value: data[i] ?? 0, top: dollars(data[i] ?? 0) }))}
        />
      ) : null}
      <Note bare>{spend.note}</Note>
    </div>
  )
}

const dollars = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`

function Invoices({ title, invoices }: { title: string; invoices: VendorInvoices }) {
  const surface = useSurfaceHref()
  const scoped = useScoped()
  return (
    <>
      <OpenRows
        label={`Invoices from ${title}`}
        rows={invoices.rows.map((r) => {
          const lines = cellText(r.cells.lines)
          const off = cellHot(r.cells.reconciles)
          const review = cellHot(r.cells.status)
          return {
            key: r.key,
            href: r.href ? surface(r.href) : undefined,
            title: cellText(r.cells.date) === "—" ? "No date" : cellText(r.cells.date),
            sub: `#${cellText(r.cells.invoice)} · ${lines === "none" ? "no lines" : `${lines} ${lines === "1" ? "line" : "lines"}`}`,
            status: off ? (
              <Status plain tone="bad">{`Off by ${cellText(r.cells.reconciles)}`}</Status>
            ) : (
              <Status plain tone={review ? "warn" : cellText(r.cells.status) === "Rejected" ? "off" : "good"}>
                {review ? "In review" : cellText(r.cells.status) === "Matched" ? "Checked" : cellText(r.cells.status)}
              </Status>
            ),
            amount: cellText(r.cells.total),
          }
        })}
      />
      <p className="stk-more">
        <Link href={scoped(`/dashboard/invoices/all?q=${encodeURIComponent(title)}`)}>See them all in Invoices</Link>
      </p>
      <Note>{invoices.note}</Note>
    </>
  )
}

function Basket({ basket }: { basket: VendorBasket }) {
  const surface = useSurfaceHref()
  return (
    <>
      {basket.rows.length > 0 ? (
        <OpenRows
          label="Items another vendor also sells"
          rows={basket.rows.map((r) => {
            const name = cellText(r.cells.item)
            const gap = cellText(r.cells.gap)
            return {
              key: r.key,
              href: r.href ? surface(r.href) : undefined,
              lead: <Letter name={name} />,
              title: name,
              sub: `${cellText(r.cells.mine)} here · ${cellText(r.cells.best)} at ${cellText(r.cells.who)}`,
              status: (
                <Status tone={cellHot(r.cells.gap) ? "warn" : "off"}>
                  {cellHot(r.cells.gap) ? "Dearer here" : gap === "same" ? "Same price" : gap === "—" ? "Can't compare" : "Cheaper here"}
                </Status>
              ),
              amount: gap,
            }
          })}
        />
      ) : null}
      <Note bare={basket.rows.length === 0}>{basket.note}</Note>
    </>
  )
}
