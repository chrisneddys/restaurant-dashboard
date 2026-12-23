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

const desk = (names: MixChannels["names"]): RowsColumn<Row>[] => [
  { key: "label", label: "Sold", slot: "title", render: (r) => r.label },
  { key: "restaurant", label: names.restaurant, slot: "detail", align: "end", render: (r) => r.restaurant },
  { key: "uber", label: names.uber, slot: "detail", align: "end", render: (r) => r.uber },
  { key: "doordash", label: names.doordash, slot: "detail", align: "end", render: (r) => r.doordash },
  { key: "total", label: "Total", slot: "amount", align: "end", render: (r) => r.total },
]

/** Four figures do not fit across a phone: the total leads and the channels sit under it. */
const onPhone = (names: MixChannels["names"]): RowsColumn<Row>[] => [
  { key: "label", label: "Sold", slot: "title", render: (r) => r.label },
  { key: "total", label: "Total", slot: "amount", align: "end", render: (r) => r.total },
  {
    key: "channels",
    label: "By channel",
    slot: "detail",
    render: (r) => (
      <span className="mx-by">
        <span>{names.restaurant} {r.restaurant}</span>
        <span>{names.uber} {r.uber}</span>
        <span>{names.doordash} {r.doordash}</span>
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
        <Rows columns={(phone ? onPhone : desk)(c.names)} rows={week.rows} rowKey={(r) => r.key} />
        <Note>
          Full weeks only, whatever dates are picked above. Orders after midnight count for the night before. Grubhub
          is left out. Menu sales are before promotions, tax and tips.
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
