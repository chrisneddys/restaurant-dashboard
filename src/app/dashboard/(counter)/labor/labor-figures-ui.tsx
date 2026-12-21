"use client"

import Link from "next/link"
import { Fragment } from "react"
import { HeadBlock, LeadFigure, MStrip, Note, Queue, Say, Strip, type QueueItem } from "@/components/counter"
import type { DecisionSection, LaborHeadline } from "@/lib/counter/adapters/labor"
import type { QueueEntry } from "@/lib/counter/adapters/overview"
import type { ReadingSegment } from "@/lib/counter/adapters/pnl"

/**
 * The Labor page's full figures, drawn inside its tabs (#420).
 *
 * They used to sit in one "Every figure, the schedule, roles and the trend"
 * fold under the tabs on all four Labor pages (desk and phone, group and
 * store), which made the page a long scroll again. `LaborDetail` now puts
 * each one in the tab it belongs to and wraps it in its `Section`. This file
 * draws the Summary tab's bodies (head figures, decision);
 * `labor-figures-tabs-ui.tsx` draws the rest and is loaded when its tab is
 * first opened. Both are unchanged from the four page files they came from.
 *
 * Nothing here does arithmetic: every figure, caption and sentence is a field
 * of the labor adapter's payload.
 */

function Verdict({ segments }: { segments: ReadingSegment[] }) {
  return (
    <>
      {segments.map((s, i) => (s.strong ? <b key={i}>{s.text}</b> : <Fragment key={i}>{s.text}</Fragment>))}
    </>
  )
}

/** `act` and `href` are inseparable in `QueueItem`: a button that goes nowhere is worse than none. */
export function queueItems(items: QueueEntry[]): QueueItem[] {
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
