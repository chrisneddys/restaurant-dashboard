"use client"

import { useScopedHref } from "@/components/counter/shell/use-scoped-href"
import {
  Answer,
  Freshness,
  BigNumber,
  BigNumbers,
  Card,
  Rows,
  Status,
  Statuses,
  type RowsColumn,
} from "@/components/counter/ui"
import { OpenRow, OpenRows } from "@/app/dashboard/(counter)/money-ui"
import { count } from "@/lib/counter/format"
import type { PlainTone, OrderPlain, OrderPlainLine, OrdersPlain } from "@/lib/counter/orders-plain"

/**
 * Orders and one order made plain, shared by the desk and the phone (mock
 * https://claude.ai/artifact/Sr98ngzuijqUUhPbJNJAv4). Every figure and word
 * arrives from `orders-plain.ts`; this file only lays it out. `Rows` is a
 * table on the desk and stacked cards on the phone.
 */

function StatusList({ items }: { items: Array<{ tone: PlainTone; text: string }> }) {
  if (items.length === 0) return null
  return (
    <Statuses>
      {items.map((s) => (
        <Status key={s.text} tone={s.tone}>
          {s.text}
        </Status>
      ))}
    </Statuses>
  )
}

export function OrdersPlainView({ p }: { p: OrdersPlain }) {
  const href = useScopedHref()
  return (
    <div className="cu-stack">
      <Card label="Orders in a sentence">
        <Answer>{p.sentence}</Answer>
        <Freshness />
        <BigNumbers>
          <BigNumber
            label="Orders"
            value={count(p.orders)}
            sub={p.sub || undefined}
            vs={p.vs ? { change: p.vs.text, tone: p.vs.tone, against: "" } : { change: "", tone: "flat", against: "no comparison set" }}
          />
        </BigNumbers>
      </Card>
      <StatusList items={p.statuses} />
      {p.latest.length > 0 ? (
        <Card caption="Latest orders">
          <OpenRows label="Latest orders">
            {p.latest.map((r) => (
              <OpenRow key={r.key} href={href(r.href)} lead={r.ticket} title={r.what} sub={itemsWord(r.sub)} end={`${r.net} after app fees`} />
            ))}
          </OpenRows>
        </Card>
      ) : null}
    </div>
  )
}

/** "#8239 · 1" says what the 1 is. */
const itemsWord = (sub: string) => (/ · \d+$/.test(sub) ? `${sub} ${sub.endsWith(" · 1") ? "item" : "items"}` : sub)

export function OrderPlainView({ p }: { p: OrderPlain }) {
  const columns: RowsColumn<OrderPlainLine>[] = [
    { key: "label", label: "", slot: "title", render: (r) => (r.total ? <b>{r.label}</b> : r.label) },
    { key: "value", label: "", slot: "amount", align: "end", render: (r) => (r.total ? <b>{r.value}</b> : r.value) },
  ]
  return (
    <div className="cu-stack">
      <Card label="This order in a sentence">
        <Answer>{p.sentence}</Answer>
        <Freshness />
        <BigNumbers>
          <BigNumber label={p.big.label} value={p.big.value} sub={p.big.sub || undefined} missing={p.big.missing} />
        </BigNumbers>
      </Card>
      <StatusList items={p.statuses} />
      <Card caption="Where the money went">
        <Rows columns={columns} rows={p.lines} rowKey={(r) => r.key} />
      </Card>
    </div>
  )
}
