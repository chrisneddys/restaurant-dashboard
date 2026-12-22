"use client"

import { Answer, Freshness, BigNumber, BigNumbers, Card, Status, Statuses, type Vs } from "@/components/counter/ui"
import type { LaborPlain } from "@/lib/counter/labor-plain"

/**
 * "121.5 h · no hours yet to compare" is a figure and a remark: the figure is
 * drawn big and the remark small under it. Words alone ("not on file") are a
 * missing input, never a figure.
 */
function splitLine(text: string): { value: string | null; vs?: Vs; missing?: string } {
  const m = /^(\$?[\d,.]+(?: h)?)(?: · | )?(.*)$/.exec(text)
  if (!m) return text === "—" ? { value: null } : { value: null, missing: text }
  return m[2] ? { value: m[1], vs: { change: "", tone: "flat", against: m[2] } } : { value: m[1] }
}

/**
 * Labor made plain, shared by the desk and the phone and by the group and
 * store pages (mock https://claude.ai/artifact/Sr98ngzuijqUUhPbJNJAv4). Every
 * figure and word arrives from `labor-plain.ts`; this file only lays it out.
 */
export function LaborPlainView({ p, title = "Labor in a sentence" }: { p: LaborPlain; title?: string }) {
  // The cost is already the lead figure's own sub; the other lines sit beside it.
  const side = p.lines.filter((l) => l.key !== "cost")
  return (
    <div className="cu-stack">
      <Card label={title}>
        <Answer>{p.sentence}</Answer>
        <Freshness />
        <BigNumbers>
          <BigNumber
            label={p.big.label}
            value={p.big.value}
            sub={p.big.sub}
            vs={p.vs ?? undefined}
            missing={p.big.missing}
          />
          {side.map((l) => (
            <BigNumber key={l.key} label={l.label} {...splitLine(l.value)} />
          ))}
        </BigNumbers>
      </Card>
      {p.statuses.length > 0 ? (
        <Statuses>
          {p.statuses.map((s) => (
            <Status key={s.text} tone={s.tone}>
              {s.text}
            </Status>
          ))}
        </Statuses>
      ) : null}
    </div>
  )
}
