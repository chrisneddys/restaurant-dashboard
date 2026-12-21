"use client"

import Link from "next/link"
import { Fragment } from "react"
import {
  Chart,
  HeadBlock,
  LeadFigure,
  MList,
  MStrip,
  Note,
  Queue,
  Say,
  Strip,
  Table,
  Tag,
  WeekStrip,
  type Column,
  type QueueItem,
  type Row,
} from "@/components/counter"
import { pct } from "@/lib/counter/format"
import type {
  CurveSection,
  DecisionSection,
  LaborHeadline,
  LaborWeekStrip,
  LaborWeekTable,
  LeakRowView,
  LeaksSection,
  RolesSection,
  ScheduleSection,
  TrendSection,
} from "@/lib/counter/adapters/labor"
import type { QueueEntry } from "@/lib/counter/adapters/overview"
import type { ReadingSegment } from "@/lib/counter/adapters/pnl"

/**
 * The Labor page's full figures, drawn inside its tabs (#420).
 *
 * They used to sit in one "Every figure, the schedule, roles and the trend"
 * fold under the tabs on all four Labor pages (desk and phone, group and
 * store), which made the page a long scroll again. `LaborDetail` now puts
 * each one in the tab it belongs to and wraps it in its `Section`; this file
 * draws only the bodies, unchanged from the four page files they came from.
 *
 * Nothing here does arithmetic: every figure, caption and sentence is a field
 * of the labor adapter's payload. The only strings written here are chrome
 * (column headings and the chart formatters, which cannot cross the RSC
 * boundary as functions).
 */

/** Hours on an axis, at the one decimal a labour day is measured to. */
const HOURS = (v: number) => `${v.toFixed(1)} h`

/** The staffing curve draws two SHAPES against their own peaks; the count is in each hour's tooltip. */
const PEAK_SHARE = (v: number) => `${Math.round(v)}% of peak`

/** A share, on a chart whose readings are already 0..100. */
const SHARE = (v: number) => pct(v, { scaled: true })

const ROLE_COLUMNS: Column[] = [
  { key: "role", label: "Role" },
  { key: "pay", label: "Pay" },
  { key: "hours", label: "Hours", numeric: true },
  { key: "cost", label: "Cost", numeric: true },
  { key: "share", label: "% of labor", numeric: true },
]

const LEAK_COLUMNS: Column[] = [
  { key: "leak", label: "Leak" },
  { key: "kind", label: "Kind" },
  { key: "alerts", label: "Alerts", numeric: true },
  { key: "hours", label: "Hours", numeric: true },
  { key: "cost", label: "Cost", numeric: true },
  { key: "people", label: "People", numeric: true },
]

/** The store page's week is a table with a verdict against the store's own schedule. */
const WEEK_COLUMNS: Column[] = [
  { key: "day", label: "Day" },
  { key: "sales", label: "Sales", numeric: true },
  { key: "hours", label: "Hours", numeric: true },
  { key: "splh", label: "Sales / labor hr", numeric: true },
  { key: "laborPct", label: "Labor %", numeric: true },
  { key: "verdict", label: "Against the schedule" },
]

/**
 * The word and the tone for a ledger row's kind. The table's total is the
 * LEAK rows only, and this column is what tells a reader summing the Hours
 * column why the two differ.
 */
const KIND: Record<LeakRowView["kind"], { label: string; tone?: "warn" }> = {
  leak: { label: "leak", tone: "warn" },
  // Neutral: a short shift is the floor running with less than was planned, not a saving.
  short: { label: "short shift" },
  uncostable: { label: "not costed" },
}

function Verdict({ segments }: { segments: ReadingSegment[] }) {
  return (
    <>
      {segments.map((s, i) => (s.strong ? <b key={i}>{s.text}</b> : <Fragment key={i}>{s.text}</Fragment>))}
    </>
  )
}

/** By role, with the adapter's own total line — never a second sum of the rows. */
function roleRows(r: RolesSection): Row[] {
  const rows: Row[] = r.rows.map((row) => ({
    key: row.key,
    cells: {
      role: <b>{row.role}</b>,
      pay: <Tag>{row.payType === "SALARIED" ? "salaried" : "hourly"}</Tag>,
      hours: row.hours,
      cost: row.cost,
      share: row.share,
    },
  }))
  rows.push({
    key: "total",
    cells: {
      role: <b>Total</b>,
      pay: "",
      hours: <b>{r.total.hours}</b>,
      cost: <b>{r.total.cost}</b>,
      share: <b>{r.total.share}</b>,
    },
  })
  return rows
}

function leakRows(l: LeaksSection): Row[] {
  const rows: Row[] = l.rows.map((row) => {
    const kind = KIND[row.kind]
    return {
      key: row.key,
      cells: {
        leak: <b>{row.leak}</b>,
        kind: <Tag tone={kind.tone}>{kind.label}</Tag>,
        alerts: row.alerts,
        hours: row.hours,
        cost: row.cost,
        people: row.people,
      },
    }
  })
  rows.push({
    key: "total",
    cells: { leak: <b>Total</b>, kind: "", alerts: "", hours: <b>{l.total.hours}</b>, cost: <b>{l.total.cost}</b>, people: "" },
  })
  return rows
}

function weekRows(w: LaborWeekTable): Row[] {
  return w.rows.map((row) => ({
    key: row.key,
    cells: {
      day: <b>{row.day}</b>,
      sales: row.sales,
      hours: row.hours,
      splh: row.splh,
      laborPct: row.laborPct,
      verdict: row.verdictTone ? <Tag tone={row.verdictTone}>{row.verdict}</Tag> : row.verdict,
    },
  }))
}

/** `act` and `href` are inseparable in `QueueItem`: a button that goes nowhere is worse than none. */
function queueItems(items: QueueEntry[]): QueueItem[] {
  return items.map((i) => ({
    key: i.key,
    tone: i.tone,
    lead: i.lead,
    unit: i.unit,
    title: i.title,
    body: i.body,
    ...(i.actLabel && i.href ? { act: i.actLabel, href: i.href } : {}),
  })) as QueueItem[]
}

/**
 * The head figures. Group desk: the lead figure with the verdict beside it,
 * then the five-cell strip. Store desk: the store's own note, then its
 * four-cell strip. Phone: the adapter's two `phoneCells`.
 */
export function LaborFigures({ h, store, phone }: { h: LaborHeadline; store: boolean; phone: boolean }) {
  if (phone) return <MStrip cells={h.phoneCells} />
  if (store) {
    return (
      <>
        <Note lede>{h.note}</Note>
        <Strip cells={h.cells} />
      </>
    )
  }
  return (
    <>
      <HeadBlock
        figures={[
          <LeadFigure
            key="lead"
            label={h.figure.label}
            value={h.figure.value}
            detail={h.figure.detail}
            detailTone={h.figure.detailTone}
          />,
        ]}
      >
        <Say tone={h.verdict.tone} headline={h.verdict.headline}>
          <Verdict segments={h.verdict.body} />
        </Say>
      </HeadBlock>
      <Strip cells={h.cells} />
    </>
  )
}

/** Group: the week strip and its sentence. Store: the day table with its verdict column. */
export function LaborWeek({ w }: { w: LaborWeekStrip | LaborWeekTable }) {
  if ("days" in w) {
    return (
      <>
        <WeekStrip days={w.days} />
        <Note>{w.sentence}</Note>
      </>
    )
  }
  return (
    <>
      <Table columns={WEEK_COLUMNS} rows={weekRows(w)} />
      <Note flush>{w.note}</Note>
    </>
  )
}

/** Phone: the adapter's own shorter, tickless chart, with no sentence (no room at 340 px). */
export function LaborSchedule({ s, phone }: { s: ScheduleSection; phone: boolean }) {
  if (phone) return <Chart {...s.phoneChart} fmt={HOURS} />
  return (
    <>
      <Chart {...s.chart} fmt={HOURS} />
      <Note>{s.sentence}</Note>
    </>
  )
}

export function LaborCurve({ c }: { c: CurveSection }) {
  return (
    <>
      <Chart {...c.chart} fmt={PEAK_SHARE} />
      <Note>{c.sentence}</Note>
    </>
  )
}

/** Desk: the table with its total line. Phone: the adapter's own `phoneRows`. */
export function LaborRoles({ r, phone }: { r: RolesSection; phone: boolean }) {
  if (phone) return <MList rows={r.phoneRows} />
  return (
    <>
      <Table columns={ROLE_COLUMNS} rows={roleRows(r)} />
      {r.note ? <Note flush>{r.note}</Note> : null}
    </>
  )
}

/**
 * Group: missed punches to fix in Harri first, then the ledger. Store: the
 * missed punches and the leak codes as one worklist; a range with only short
 * shifts has none, and the note is then the whole reading.
 */
export function LaborLeaks({ l, store }: { l: LeaksSection; store: boolean }) {
  if (store) {
    return (
      <>
        {l.items.length > 0 ? <Queue items={queueItems(l.items)} /> : null}
        <Note bare={l.items.length === 0}>{l.note}</Note>
      </>
    )
  }
  return (
    <>
      {l.fixes.length > 0 ? <Queue items={queueItems(l.fixes)} /> : null}
      <Table columns={LEAK_COLUMNS} rows={leakRows(l)} />
      <Note flush>{l.note}</Note>
    </>
  )
}

/** One item for the whole uncovered stretch. Phone: its one button, or nothing. */
export function LaborDecision({ d, phone }: { d: DecisionSection; phone: boolean }) {
  if (phone) {
    return d.items.length === 0 || !d.items[0].href ? null : (
      <Link className="mbtn mbtn--primary" href={d.items[0].href}>
        {d.items[0].actLabel ?? d.items[0].title}
      </Link>
    )
  }
  return (
    <>
      <Queue items={queueItems(d.items)} />
      <Note>{d.note}</Note>
    </>
  )
}

/** No rule and no band: a line drawn here would be one the page then graded twelve weeks against. */
export function LaborTrend({ t }: { t: TrendSection }) {
  return (
    <>
      <Chart {...t.chart} fmt={SHARE} />
      <Note>
        {t.sentence} {t.note}
      </Note>
    </>
  )
}
