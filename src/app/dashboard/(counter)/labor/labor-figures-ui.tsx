"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { Facts, type Fact } from "@/app/dashboard/(counter)/money-ui"
import { Note, Queue, type QueueItem } from "@/components/counter"
import { Card } from "@/components/counter/ui"
import type { DecisionSection, LaborHeadline } from "@/lib/counter/adapters/labor"
import type { QueueEntry } from "@/lib/counter/adapters/overview"

/**
 * The Labor page's full figures, drawn inside its tabs (#420).
 *
 * They used to sit in one "Every figure, the schedule, roles and the trend"
 * fold under the tabs on all four Labor pages (desk and phone, group and
 * store), which made the page a long scroll again. `LaborDetail` now puts
 * each one in the tab it belongs to and wraps it in its `Section`. This file
 * draws the Summary tab's bodies (head figures, decision);
 * `labor-figures-tabs-ui.tsx` draws the rest and is loaded when its tab is
 * first opened. 
 *
 * Nothing here does arithmetic: every figure, caption and sentence is a field
 * of the labor adapter's payload.
 */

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
 * What the answer above has not said yet, as label and amount lines. The
 * share, the hours and the sales per hour are the big figures at the top of
 * this tab, so they are not printed a second time (owner, 2026-12-21).
 */
export function LaborFigures({ h }: { h: LaborHeadline }) {
  const said = new Set(["Hours", "Sales / labor hour"])
  const words = h.verdict.body.map((s) => s.text).join("")
  // Named from its own sentence, not the headline: that one gives way to missed
  // punches or a store with labor missing, and would put their name on this amount.
  const gap = /\b(over|under) the .*?published.*?about (\$[\d,]+) of labor/.exec(words)
  const rows = h.cells.flatMap((c): Fact[] => {
    if (said.has(c.label)) return []
    const delta = typeof c.delta === "string" ? c.delta : undefined
    if (c.label === "Hourly labor") {
      const m = delta ? /(\$[\d,]+) of (\$[\d,]+) net sales/.exec(delta) : null
      return m ? [{ key: c.label, label: "Net sales on these days", note: `labor cost ${m[1]} of it`, value: m[2] }] : []
    }
    return [{ key: c.label, label: c.label, note: delta, value: String(c.value), bad: c.deltaTone === "is-down" }]
  })
  if (gap) rows.splice(1, 0, { key: "gap", label: gap[1] === "over" ? "Over the published schedule" : "Under the published schedule", note: "the hours between them, priced", value: `about ${gap[2]}` })
  return (
    <Card as="section" label="Also in these days" caption="Also in these days">
      <Facts rows={rows} />
      {h.note ? <Note>{h.note}</Note> : null}
    </Card>
  )
}

/** One item for the whole uncovered stretch. Phone: its one button, or nothing. */
export function LaborDecision({ d, phone }: { d: DecisionSection; phone: boolean }) {
  if (phone) {
    if (d.items.length === 0) return null
    // Nothing to open: the fold still has to say what the decision is.
    if (!d.items[0].href) return <Queue items={queueItems(d.items)} />
    return (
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
