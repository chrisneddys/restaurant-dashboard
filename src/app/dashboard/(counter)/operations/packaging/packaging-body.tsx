"use client"

import { Note, Section, useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PackagingHeadline, PackagingLedger, PackagingSections } from "@/lib/counter/adapters/packaging"
import { Answer, BigNumber, BigNumbers, Freshness, Status } from "@/components/counter/ui"
import { cellHot, cellNumber, cellText, Letter, OpenRows, ShareBar, ToDoRows } from "../stock-ui"

/** Packaging, desk and phone: what it costs, and whether what orders needed matches what was bought. */
export function PackagingBody({ sections }: { sections: SectionSources<PackagingSections> }) {
  const { pending } = useCounterTransition()
  return (
    <>
      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <Head head={h} />}
      </Section>
      <Section title="Needed and bought" meta={(l) => l.meta} data={sections.ledger} pending={pending} askAbout="which containers do the invoices disagree with">
        {(l) => <Containers ledger={l} />}
      </Section>
      <Section title="What to check" meta={(w) => w.meta} data={sections.work} pending={pending}>
        {(w) => <ToDoRows items={w.items} none="Nothing to check. What was bought matches what orders needed." />}
      </Section>
    </>
  )
}

function Head({ head }: { head: PackagingHeadline }) {
  const [spend, perOrder, share, agree] = head.cells
  return (
    <div className="stk-head">
      <Answer>
        Packaging cost <b>{spend.value}</b>
        {perOrder.value === "—" ? null : <>, about <b>{perOrder.value} an order</b></>}.{" "}
        {agree.value === "—" ? "Nothing was bought in these dates to check it against." : `What was bought matches what orders needed on ${agree.value} containers.`}
      </Answer>
      <BigNumbers>
        <BigNumber label={`Packaging, ${spend.delta ?? ""}`} value={String(spend.value)} vs={{ change: "", tone: "flat", against: `${share.value} of cost of goods (${(share.delta ?? "").replace("of ", "")})` }} />
        <BigNumber label="For each order" value={perOrder.value === "—" ? null : String(perOrder.value)} vs={{ change: "", tone: "flat", against: perOrder.delta ?? "" }} />
        <BigNumber
          label="Containers that match"
          value={agree.value === "—" ? null : String(agree.value)}
          vs={{ change: "", tone: "flat", against: agree.delta ?? "" }}
        />
      </BigNumbers>
      <Freshness />
    </div>
  )
}

function Containers({ ledger }: { ledger: PackagingLedger }) {
  const most = Math.max(1, ...ledger.rows.flatMap((r) => [cellNumber(cellText(r.cells.used)) ?? 0, cellNumber(cellText(r.cells.bought)) ?? 0]))
  return (
    <>
      <OpenRows
        label="Containers"
        rows={ledger.rows.map((r) => {
          const name = cellText(r.cells.container)
          const used = cellText(r.cells.used)
          const bought = cellText(r.cells.bought)
          const share = cellText(r.cells.utilisation)
          const off = cellHot(r.cells.utilisation)
          return {
            key: r.key,
            lead: <Letter name={name} />,
            title: name,
            sub: cellHot(r.cells.unit) ? "No price on file" : `${cellText(r.cells.unit)} each`,
            mid: (
              <span className="stk-pair">
                <span>Needed</span>
                <ShareBar pct={((cellNumber(used) ?? 0) / most) * 100} />
                <b>{used}</b>
                <span>Bought</span>
                {bought === "—" ? <span /> : <ShareBar tone="soft" pct={((cellNumber(bought) ?? 0) / most) * 100} />}
                <b>{bought === "—" ? "none" : bought}</b>
              </span>
            ),
            status: share === "—" ? <Status tone="wait">Nothing to compare</Status> : <Status tone={off ? "bad" : "good"}>{off ? "Does not match" : "Matches"}</Status>,
            amount: cellText(r.cells.spend),
            amountSub: share === "—" ? undefined : `${share} used`,
          }
        })}
      />
      <Note>{ledger.note}</Note>
    </>
  )
}
