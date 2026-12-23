"use client"

import { Chart, Note, Section, useCounterTransition, usePageChrome, useSurfaceHref } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PriceHeadline, PriceMovers, PriceSections } from "@/lib/counter/adapters/prices"
import { Answer, BigNumber, BigNumbers, Freshness, Status } from "@/components/counter/ui"
import { InvoicesHead } from "../invoices-ui"
import { Photo } from "../../count/photo"
import { cellHot, cellText, OpenRows } from "../../operations/stock-ui"
import { plainUnits } from "@/lib/counter/bill-units"

/**
 * Every price that moved, ranked by what the move costs at the volume you
 * actually buy. A row opens the ingredient: every delivery, every vendor's
 * price and every recipe the move reaches.
 */
export function InvoicePricesClient({ sections }: { sections: SectionSources<PriceSections> }) {
  usePageChrome({
    leaf: "Prices",
    askSuggestions: ["What is costing me more this month?", "Which prices came down?"],
  })
  const { pending } = useCounterTransition()

  return (
    <>
      <InvoicesHead title="Price changes" sub="All stores · each price against its usual, priced from every invoice line" />
      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <Head head={h} />}
      </Section>
      <Section
        title="What moved, by what it costs you"
        meta={(m) => `${m.allRows.length} moved · last 30 days`}
        data={sections.movers}
        pending={pending}
        askAbout="what is costing me more this month"
      >
        {(m) => <Movers movers={m} />}
      </Section>
      <Section
        title="The three biggest moves, by week"
        meta={(c) => c.meta}
        data={sections.chart}
        pending={pending}
        askAbout="which prices moved this quarter"
      >
        {(c) => (
          <>
            <Chart {...c.chart} fmt={(v) => `${v.toFixed(0)}`} />
            <Note>{c.note}</Note>
          </>
        )}
      </Section>
    </>
  )
}

/** The move is in the first part of a cell's own words: "8.7% · ground beef". */
const after = (delta: string | undefined) => (delta ?? "").split(" · ").slice(1).join(" · ")

function Head({ head }: { head: PriceHeadline }) {
  const [net, worst, best, packs] = head.cells
  // The adapter prints the size of the net and says which way in the label.
  const saving = net.label.endsWith("saving")
  const item = after(worst.delta)
  return (
    <div className="stk-head">
      <Answer>
        Price changes are {saving ? "saving" : "costing"} you <b>{net.value}</b> {net.delta}.{" "}
        {item ? <><b>{sentence(item)}</b> costs you the most.</> : null}
      </Answer>
      <BigNumbers>
        <BigNumber label={net.label} value={String(net.value)} vs={{ change: "", tone: "flat", against: net.delta ?? "" }} />
        <BigNumber label={worst.label} value={worst.value === "—" ? null : String(worst.value)} vs={{ change: "", tone: "flat", against: worst.delta ?? "" }} />
        <BigNumber label={best.label} value={best.value === "—" ? null : String(best.value)} vs={{ change: "", tone: "flat", against: best.delta ?? "" }} />
        <BigNumber label={packs.label} value={String(packs.value)} vs={{ change: "", tone: "flat", against: packs.delta ?? "" }} />
      </BigNumbers>
      <Freshness />
    </div>
  )
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

function Movers({ movers }: { movers: PriceMovers }) {
  const surface = useSurfaceHref()
  return (
    <>
      <OpenRows
        label="Prices that moved, dearest first"
        rows={movers.allRows.map((r) => {
          const name = cellText(r.cells.ingredient)
          const move = cellText(r.cells.move)
          const down = /^[-−(]/.test(move)
          const recipes = cellText(r.cells.recipes)
          return {
            key: r.key,
            href: r.href ? surface(r.href) : undefined,
            lead: <Photo rawName={name} name={name} />,
            title: sentence(name),
            sub: `${plainUnits(cellText(r.cells.volume))} bought · ${recipes === "none" ? "in no recipe" : `in ${recipes} ${recipes === "1" ? "recipe" : "recipes"}`}${cellHot(r.cells.ingredient) ? " · pack size varies" : ""}`,
            mid: (
              <span className="stk-was">
                <s>{cellText(r.cells.median)}</s> <b>{cellText(r.cells.latest)}</b>
              </span>
            ),
            status: <Status plain tone={down ? "good" : "warn"}>{`${down ? "Down" : "Up"} ${move.replace(/[-−()+]/g, "")}`}</Status>,
            amount: cellText(r.cells.costs),
          }
        })}
      />
      <Note>{movers.note}</Note>
    </>
  )
}
