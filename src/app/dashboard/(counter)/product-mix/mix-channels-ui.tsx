"use client"

import { useState } from "react"
import { Note, useOnPhone } from "@/components/counter"
import { Answer, Card, Rows, WeekBars, type RowsColumn } from "@/components/counter/ui"
import type { ChannelWeek, MixChannels } from "@/lib/counter/adapters/product-mix-channels"

/**
 * Product mix > By channel, shared by the desk and the phone. All 8 weeks
 * arrive together, so picking one is instant and costs no load.
 */
type Row = ChannelWeek["rows"][number]

const DESK: RowsColumn<Row>[] = [
  { key: "label", label: "Sold", slot: "title", render: (r) => r.label },
  { key: "restaurant", label: "Restaurant", slot: "detail", align: "end", render: (r) => r.restaurant },
  { key: "uber", label: "Uber", slot: "detail", align: "end", render: (r) => r.uber },
  { key: "doordash", label: "DoorDash", slot: "detail", align: "end", render: (r) => r.doordash },
  { key: "total", label: "Total", slot: "amount", align: "end", render: (r) => r.total },
]

/** Four figures do not fit across a phone: the total leads and the channels sit under it. */
const PHONE: RowsColumn<Row>[] = [
  { key: "label", label: "Sold", slot: "title", render: (r) => r.label },
  { key: "total", label: "Total", slot: "amount", align: "end", render: (r) => r.total },
  {
    key: "channels",
    label: "By channel",
    slot: "detail",
    render: (r) => (
      <span className="mx-by">
        <span>Restaurant {r.restaurant}</span>
        <span>Uber {r.uber}</span>
        <span>DoorDash {r.doordash}</span>
      </span>
    ),
  },
]

export function MixChannelsView({ c }: { c: MixChannels }) {
  const phone = useOnPhone()
  const [picked, setPicked] = useState<string | null>(null)
  const week = c.weeks.find((w) => w.key === picked) ?? c.weeks[c.weeks.length - 1]
  if (!week) return null
  return (
    <div className="cu-stack">
      <Card label="By channel in a sentence">
        <Answer>{week.sentence}</Answer>
      </Card>
      <Card className="mx-table" caption={`Sold ${week.span}`}>
        <Rows columns={phone ? PHONE : DESK} rows={week.rows} rowKey={(r) => r.key} />
        <Note>
          Full weeks only, whatever dates are picked above. Orders after midnight count for the night before. Restaurant
          is the register and our website, and Grubhub is left out. Menu sales are before promotions, tax and tips.
          {week.unlinked ? ` ${week.unlinked}` : ""}
        </Note>
      </Card>
      <div className="mx-channels">
        {c.bars.map((b) => (
          <WeekBars
            key={b.key}
            title={`${b.name} sliders, tap a week`}
            weeks={b.weeks.map((w) => ({ ...w, selected: w.key === week.key }))}
            onPick={setPicked}
          />
        ))}
      </div>
    </div>
  )
}
