"use client"

import { Carrot, ChefHat, ClipboardList, FileText, Package, Truck, type LucideIcon } from "lucide-react"
import { Note, Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { OperationsAreas, OperationsHeadline, OperationsSections } from "@/lib/counter/adapters/operations"
import { Answer, BigNumber, BigNumbers, Freshness, Status } from "@/components/counter/ui"
import { useScoped } from "../invoices/invoices-ui"
import { cellHot, cellText, OpenRows, ToDoRows } from "./stock-ui"

/** Operations, desk and phone: what is open, what needs doing, and a door to each area. */
export function OperationsBody({ sections }: { sections: SectionSources<OperationsSections> }) {
  const { pending } = useCounterTransition()
  return (
    <>
      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <Head head={h} />}
      </Section>
      <Section title="Needs you" meta={(w) => w.meta} data={sections.work} pending={pending} askAbout="what is open across operations">
        {(w) => <ToDoRows items={w.items} none="Nothing is waiting on you." />}
      </Section>
      <Section title="The areas" meta={(a) => a.meta} data={sections.areas} pending={pending} askAbout="which areas have stopped being used">
        {(a) => <Areas areas={a} />}
      </Section>
    </>
  )
}

function Head({ head }: { head: OperationsHeadline }) {
  const [open, moving, counts, packaging] = head.cells
  // No packaging bought is a gap in the records, not a cost of nothing.
  const noPackaging = packaging.value === "$0"
  return (
    <div className="stk-head">
      <Answer>
        <b>{open.value === "0" ? "Nothing is open" : `${open.value} open`}</b> {open.delta}. {capital(moving.delta ?? "")}.
      </Answer>
      <BigNumbers>
        <BigNumber label={open.label} value={String(open.value)} vs={{ change: "", tone: "flat", against: `${moving.value} areas still moving` }} />
        <BigNumber label={counts.label} value={String(counts.value)} vs={{ change: "", tone: "flat", against: counts.delta ?? "" }} />
        <BigNumber
          label={packaging.label}
          value={noPackaging ? null : String(packaging.value)}
          missing={noPackaging ? "none on these invoices" : undefined}
          vs={noPackaging ? undefined : { change: "", tone: "flat", against: packaging.delta ?? "" }}
        />
      </BigNumbers>
      <Freshness />
    </div>
  )
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const ICONS: Record<string, LucideIcon> = {
  invoices: FileText,
  ingredients: Carrot,
  recipes: ChefHat,
  counts: ClipboardList,
  inventory: Package,
  vendors: Truck,
}

function Areas({ areas }: { areas: OperationsAreas }) {
  const scoped = useScoped()
  return (
    <>
      <OpenRows
        label="Areas"
        rows={areas.rows.map((r) => {
          const Icon = ICONS[r.key]
          const open = cellText(r.cells.open)
          const what = cellText(r.cells.what)
          const worth = cellText(r.cells.worth)
          const stale = cellHot(r.cells.touched)
          return {
            key: r.key,
            href: r.href ? scoped(r.href) : undefined,
            lead: <span className="stk-letter">{Icon ? <Icon aria-hidden="true" /> : null}</span>,
            title: cellText(r.cells.area),
            // "5 suppliers" already carries its number; anything else with none open says so.
            sub: open !== "—" ? `${open} ${what}` : /^\d/.test(what) ? what : `none ${what}`,
            status: (
              <Status plain tone={stale ? "warn" : "good"}>
                {`Last touched ${cellText(r.cells.touched)}`}
              </Status>
            ),
            amount: worth === "—" ? "" : worth,
          }
        })}
      />
      <Note>{areas.note}</Note>
    </>
  )
}
