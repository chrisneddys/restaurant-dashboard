"use client"

import { Note, Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { VendorHeadline, VendorTable, VendorTrend, VendorsSections } from "@/lib/counter/adapters/vendors"
import { Answer, BigNumber, BigNumbers, Freshness, Status, type StatusTone } from "@/components/counter/ui"
import { roughPct } from "@/lib/counter/format"
import { useScoped } from "../../invoices/invoices-ui"
import { cellHot, cellNumber, cellText, Letter, OpenRows, ShareBar, ToDoRows } from "../stock-ui"

/**
 * Vendors, desk and phone: who was bought from, what each one's prices are
 * doing, and the one call worth making. Both surfaces pass the same sections,
 * so a figure cannot differ between them.
 */
export function VendorsBody({ sections }: { sections: SectionSources<VendorsSections> }) {
  const { pending } = useCounterTransition()
  return (
    <>
      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <Head head={h} />}
      </Section>
      <Section title="Who you buy from" meta={(t) => t.meta} data={sections.table} pending={pending} askAbout="how much do I spend with each vendor">
        {(t) => <VendorRows table={t} />}
      </Section>
      <Section title="Worth a call" meta={(w) => w.meta} data={sections.work} pending={pending}>
        {(w) => <ToDoRows items={w.items} none="Nobody is worth a call right now." />}
      </Section>
      <Section title="How their prices moved" meta={(t) => t.meta} data={sections.trend} pending={pending} askAbout="which vendor is getting more expensive">
        {(t) => <PriceLines trend={t} />}
      </Section>
    </>
  )
}

function Head({ head }: { head: VendorHeadline }) {
  const [vendors, spend, every, broken] = head.cells
  const n = String(vendors.value)
  const days = cellNumber(String(every.value))
  return (
    <div className="stk-head">
      <Answer>
        You bought <b>{spend.value}</b> from <b>{n === "1" ? "1 vendor" : `${n} vendors`}</b>, {spend.delta}.{" "}
        {broken.value === "0" ? "Every invoice adds up." : <b>{broken.value === "1" ? "1 invoice does not add up." : `${broken.value} invoices do not add up.`}</b>}
      </Answer>
      <BigNumbers>
        <BigNumber label="Bought" value={String(spend.value)} vs={{ change: "", tone: "flat", against: vendors.delta ?? "" }} />
        <BigNumber
          label="Most often delivers"
          // Under a day and a half between deliveries is "daily" in the list below, so it is here too.
          value={days === null ? null : days < 1.5 ? "Daily" : `Every ${days} days`}
          vs={{ change: "", tone: "flat", against: (every.delta ?? "").replace(" is the most frequent", "") }}
        />
        <BigNumber label="Invoices that don't add up" value={String(broken.value)} vs={broken.value === "0" ? undefined : { change: "", tone: "flat", against: broken.delta ?? "" }} />
      </BigNumbers>
      <Freshness />
    </div>
  )
}

/** "▲ 9%" as words, with the tone a buyer reads it in. */
export function trendWords(text: string): { tone: StatusTone; say: string } {
  if (text.startsWith("▲")) return { tone: "warn", say: text.replace("▲", "Up") }
  if (text.startsWith("▼")) return { tone: "good", say: text.replace("▼", "Down") }
  return text === "flat" ? { tone: "off", say: "Steady" } : { tone: "wait", say: "No earlier price" }
}

function VendorRows({ table }: { table: VendorTable }) {
  const scoped = useScoped()
  return (
    <>
      <OpenRows
        label="Vendors, biggest first"
        rows={table.rows.map((r) => {
          const name = cellText(r.cells.vendor)
          const invoices = cellText(r.cells.invoices)
          const trend = trendWords(cellText(r.cells.trend))
          const broken = r.cells.reconciles
          return {
            key: r.key,
            href: r.href ? scoped(r.href) : undefined,
            lead: <Letter name={name} />,
            title: name,
            sub: `${invoices} ${invoices === "1" ? "invoice" : "invoices"} · ${cellText(r.cells.cadence)}${cellHot(broken) ? ` · ${cellNumber(cellText(broken))} not adding up` : ""}`,
            mid: <ShareBar pct={cellNumber(cellText(r.cells.share)) ?? 0} />,
            status: <Status tone={trend.tone}>{trend.say}</Status>,
            amount: cellText(r.cells.spend),
            amountSub: `${cellText(r.cells.share)} of it`,
          }
        })}
      />
      <Note>{table.note}</Note>
    </>
  )
}

const W = 240
const H = 56

/** Each vendor on its own small line, all on one scale, so a jump in one is not lost among the others. */
function PriceLines({ trend }: { trend: VendorTrend }) {
  const { series, labels } = trend.chart
  const every = series.flatMap((s) => s.data.filter((v): v is number => v !== null))
  const lo = Math.min(0, ...every)
  const span = Math.max(1, Math.max(0, ...every) - lo)
  const y = (v: number) => H - 5 - ((v - lo) / span) * (H - 10)
  const x = (i: number) => 4 + (labels.length > 1 ? (i / (labels.length - 1)) * (W - 8) : 0)
  return (
    <>
      <div className="stk-lines">
        {series.map((s) => {
          const points = s.data.flatMap((v, i) => (v === null ? [] : [{ i, v }]))
          const last = points.at(-1)
          return (
            <figure key={s.name} aria-label={last ? `${s.name}: ${percent(last.v)} by ${labels[last.i]}` : s.name}>
              <figcaption>
                <span>{s.name}</span>
                <b>{last ? percent(last.v) : "—"}</b>
              </figcaption>
              <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
                <line x1="0" x2={W} y1={y(0)} y2={y(0)} />
                <polyline points={points.map((p) => `${x(p.i).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ")} />
                {last ? <circle cx={x(last.i)} cy={y(last.v)} r="4" /> : null}
              </svg>
              <span className="stk-lines__ax">
                <span>{labels[0]}</span>
                <span>{labels.at(-1)}</span>
              </span>
            </figure>
          )
        })}
      </div>
      <Note>{trend.note}</Note>
    </>
  )
}

/** Percent change from the vendor's own first week. */
const percent = (v: number) => (Math.abs(v) < 1 ? "About the same" : `${v > 0 ? "Up" : "Down"} ${roughPct(v / 100)}`)
