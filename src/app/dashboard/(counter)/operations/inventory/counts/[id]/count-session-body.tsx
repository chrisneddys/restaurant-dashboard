"use client"

import type { ReactNode } from "react"
import { Note, Section, useCounterTransition, useSurfaceHref } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { CountSessionEntry, CountSessionHead, CountSessionLines, CountSessionSections } from "@/lib/counter/adapters/stock-counts"
import { Answer, BigNumber, BigNumbers, ButtonRow, Status, Statuses } from "@/components/counter/ui"
import { MoveCountButton } from "@/components/counter/move-count-button"
import { Photo } from "../../../../count/inventory-ui"
import { cellHot, cellText, OpenRows, ToDoRows } from "../../../stock-ui"

/**
 * One inventory, desk and phone. The boxes to type into (`entry`) are the one
 * part each surface draws its own way, and only while the inventory is open:
 * a finished one's lines are the list above them.
 */
export function CountSessionBody({
  sections,
  canMove,
  entry,
}: {
  sections: SectionSources<CountSessionSections>
  /** An owner, who can move a finished count to another week. */
  canMove: boolean
  entry: (e: CountSessionEntry) => ReactNode
}) {
  const { pending } = useCounterTransition()
  return (
    <>
      <Section bare title="The figures" data={sections.head} pending={pending}>
        {(h) => <Head head={h} canMove={canMove} />}
      </Section>
      <Section title="Entering the inventory" meta={(e) => e.meta} data={sections.entry} pending={pending}>
        {(e) => (e.open ? entry(e) : <p className="stk-quiet">{e.note}</p>)}
      </Section>
      <Section title="What was entered" meta={(l) => l.meta} data={sections.lines} pending={pending} askAbout="what was entered in this session">
        {(l) => <Lines lines={l} />}
      </Section>
      <Section title="What to do" data={sections.work} pending={pending}>
        {(w) => <ToDoRows items={w.items} none="Nothing to do on this inventory." />}
      </Section>
      <Section fold="closed" title="How short or over is worked out" meta={(v) => v.meta} data={sections.variance} pending={pending}>
        {(v) => (
          <div className="stk-words">
            <p>{v.lead}</p>
            <dl className="stk-facts">
              {v.rows.map((r) => (
                <div key={r.label}>
                  <dt>{r.label}</dt>
                  <dd>{r.value}</dd>
                </div>
              ))}
            </dl>
            <p>{v.note}</p>
          </div>
        )}
      </Section>
    </>
  )
}

function Head({ head, canMove }: { head: CountSessionHead; canMove: boolean }) {
  const [lines, value, status, variance, duration] = head.cells
  const closed = status.value === "Closed"
  return (
    <div className="stk-head">
      <Answer>
        {lines.value === "0" ? "Nothing was entered." : <><b>{lines.value} {lines.value === "1" ? "item" : "items"}</b> entered, worth <b>{value.value}</b>.</>}
        <small>{head.sub}</small>
      </Answer>
      <Statuses>
        <Status tone={closed ? "good" : "warn"}>{closed ? "Finished" : String(status.value)}{status.delta ? `, ${status.delta}` : ""}</Status>
      </Statuses>
      <BigNumbers>
        <BigNumber label={value.label} value={String(value.value)} vs={{ change: "", tone: "flat", against: value.delta ?? "" }} />
        <BigNumber label="Short or over" value={variance.value === "—" ? null : String(variance.value)} vs={{ change: "", tone: "flat", against: variance.delta ?? "" }} />
        <BigNumber label={duration.label === "Duration" ? "Took" : duration.label} value={duration.value === "—" ? null : String(duration.value)} vs={{ change: "", tone: "flat", against: duration.delta ?? "" }} />
      </BigNumbers>
      {canMove && head.move ? (
        <ButtonRow>
          <MoveCountButton countId={head.move.countId} storeId={head.move.storeId} weekLabel={head.move.weekLabel} />
        </ButtonRow>
      ) : null}
    </div>
  )
}

function Lines({ lines }: { lines: CountSessionLines }) {
  const surface = useSurfaceHref()
  return (
    <>
      {lines.rows.length > 0 ? (
        <OpenRows
          label="What was entered"
          rows={lines.rows.map((r) => {
            const name = cellText(r.cells.ingredient)
            const native = cellText(r.cells.native)
            return {
              key: r.key,
              href: r.href ? surface(r.href) : undefined,
              lead: <Photo rawName={name} name={name} />,
              title: name,
              sub: `${native === "—" ? "" : `Entered as ${native} · `}${cellText(r.cells.qty)}${cellHot(r.cells.cost) ? "" : ` at ${cellText(r.cells.cost)}`}`,
              status: cellHot(r.cells.cost) ? <Status tone="wait">No price</Status> : undefined,
              amount: cellText(r.cells.value),
            }
          })}
        />
      ) : null}
      <Note>{lines.note}</Note>
    </>
  )
}
