"use client"

import { Note, Section, useCounterTransition, useSurfaceHref } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { CountsHeadline, CountsProgress, CountsSessions, StockCountsSections } from "@/lib/counter/adapters/stock-counts"
import { Answer, BigNumber, BigNumbers, ButtonLink, Freshness, Status } from "@/components/counter/ui"
import { cellHot, cellText, OpenRows } from "../../stock-ui"

/** Past inventories, desk and phone: when the last one was, the one still open, and every one before it. */
export function CountsBody({ sections }: { sections: SectionSources<StockCountsSections> }) {
  const { pending } = useCounterTransition()
  return (
    <>
      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <Head head={h} />}
      </Section>
      <Section bare title="The inventory in progress" data={sections.progress} pending={pending}>
        {(p) => <Progress progress={p} />}
      </Section>
      <Section title="Each inventory" meta={(s) => s.meta} data={sections.sessions} pending={pending} askAbout="when was the last inventory">
        {(s) => <Sessions sessions={s} />}
      </Section>
      <Section fold="closed" title="How missing is worked out" meta={(v) => v.meta} data={sections.variance} pending={pending}>
        {(v) => (
          <div className="stk-words">
            <p>{v.lead}</p>
            <p>{v.absences}</p>
            <p>{v.note}</p>
          </div>
        )}
      </Section>
    </>
  )
}

function Head({ head }: { head: CountsHeadline }) {
  const [last, all, open, value] = head.cells
  const never = last.value === "—"
  const ago = last.delta === "0 days ago" ? "today" : last.delta === "1 days ago" ? "yesterday" : (last.delta ?? "")
  return (
    <div className="stk-head">
      <Answer>
        {never ? "No inventory has been done yet." : <>The last inventory was <b>{last.value}</b>, {ago}.</>}{" "}
        {open.value === "0" ? "None is still open." : <b>{open.value === "1" ? "1 is not finished yet." : `${open.value} are not finished yet.`}</b>}
      </Answer>
      <BigNumbers>
        <BigNumber label={all.label} value={String(all.value)} vs={{ change: "", tone: "flat", against: all.delta ?? "" }} />
        <BigNumber label="Value of everything entered" value={String(value.value)} vs={{ change: "", tone: "flat", against: value.delta ?? "" }} />
      </BigNumbers>
      <Freshness />
    </div>
  )
}

/** The one still open, with the way back into it, or the way to start one. */
function Progress({ progress }: { progress: CountsProgress }) {
  const surface = useSurfaceHref()
  return (
    <div className="stk-now">
      <p>
        <b>{progress.lead}</b> {progress.note}
      </p>
      <ButtonLink variant="primary" href={surface(progress.href ?? "/dashboard/count/walk")}>
        {progress.href ? "Carry on the inventory" : "Start an inventory"}
      </ButtonLink>
    </div>
  )
}

function Sessions({ sessions }: { sessions: CountsSessions }) {
  const surface = useSurfaceHref()
  return (
    <>
      {sessions.rows.length > 0 ? (
        <OpenRows
          label="Inventories, newest first"
          rows={sessions.rows.map((r) => {
            const [day, time] = cellText(r.cells.counted).split(", ")
            const [month, date] = day.split(" ")
            const lines = cellText(r.cells.lines)
            const open = cellHot(r.cells.status)
            return {
              key: r.key,
              href: r.href ? surface(r.href) : undefined,
              lead: (
                <span className="stk-date">
                  <small>{date ? month : ""}</small>
                  <b>{date ?? "—"}</b>
                </span>
              ),
              title: cellText(r.cells.store),
              sub: [time, cellText(r.cells.by), lines === "none" ? "nothing entered" : `${lines} ${lines === "1" ? "item" : "items"}`].filter(Boolean).join(" · "),
              status: <Status plain tone={open ? "warn" : "good"}>{cellText(r.cells.status) === "Closed" ? "Finished" : cellText(r.cells.status)}</Status>,
              amount: cellText(r.cells.value),
            }
          })}
        />
      ) : null}
      <Note>{sessions.note}</Note>
    </>
  )
}
