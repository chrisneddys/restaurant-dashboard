"use client"

import Link from "next/link"

import { useMemo } from "react"
import {
  Lede,
  Note,
  Section,
  Strip,
  Table,
  useCounterTransition,
  usePageChrome,
  type Column,
  type SwitchableStore,
} from "@/components/counter"
import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"
import { readCounterParams } from "@/lib/counter/url-state"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { StockCountsSections } from "@/lib/counter/adapters/stock-counts"

/**
 * Stock counts, composed from `P.counts.desk()`:
 *
 *   strip -> the sessions -> variance.
 *
 * The adapter's docblock argues the departures, and they are large: the
 * prototype's `Shrink` cell, its `Short`/`Over`/`$ variance` columns and its
 * variance-by-session chart all subtract a counted quantity from an expected
 * one that this account has never recorded. The section that replaces the
 * chart says what it would need rather than drawing an invented series.
 */
type CounterCountsSections = SectionSources<StockCountsSections>

const SESSION_COLUMNS: Column[] = [
  { key: "counted", label: "Entered" },
  { key: "store", label: "Store" },
  { key: "by", label: "By" },
  { key: "lines", label: "Lines", numeric: true },
  { key: "value", label: "Value on hand", numeric: true },
  { key: "status", label: "Status" },
]

const ASK_SUGGESTIONS = [
  "When was the last inventory?",
  "Why is there no shrink figure?",
  "What was entered and what is it worth?",
]

export function CounterCountsClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: CounterCountsSections
}) {
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({ leaf: "Past inventories", askSuggestions: ASK_SUGGESTIONS })

  const { pending } = useCounterTransition()
  const storeName = stores.find((s) => s.id === counterParams.storeId)?.name ?? "All stores"

  return (
    <>
      {/* The same head as every Inventory screen: ‹ back to Inventory's home
          beside the title (#395). No date control: the list is every
          inventory ever done and reads no range. */}
      <CountHead title="Past inventories" sub={`${storeName} · every inventory and what it found`} />

      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <Strip cells={h.cells} />}
      </Section>

      <Section
        title="Each inventory"
        meta={(s) => s.meta}
        data={sections.sessions}
        pending={pending}
        pad={false}
        askAbout="when was the last inventory"
      >
        {(s) => (
          <>
            <Table columns={SESSION_COLUMNS} rows={s.rows} />
            {/* No `.sec__body` — a table section emits the table alone. */}
            <Note flush>
              {s.note}
            </Note>
          </>
        )}
      </Section>

      <Section
        title="Missing"
        meta={(v) => v.meta}
        data={sections.variance}
        pending={pending}
        askAbout="why is there no shrink figure"
      >
        {/* `P.counts`' "Variance by session" is a CHART. There is no series
            to draw — see the adapter — so this is the paragraph that says so.
            It was a `.kv` of four zeros until the page was measured: a design
            with no `.kv` on it, and four rows that all read zero are a
            sentence wearing a table's clothes. */}
        {(v) => (
          <>
            <p className="ans__lead" style={{ margin: "0 0 14px" }}>
              {v.lead}
            </p>
            <Lede>
              {v.absences}
            </Lede>
            <Note bare>
              {v.note}
            </Note>
          </>
        )}
      </Section>
      {/* `P.counts`' "The count in progress". The prototype puts it beside the
          variance chart; ours states who, when and how far — the three things
          the schema records — and links to the session. */}
      <Section
        title="The inventory in progress"
        meta={(p) => p.meta}
        data={sections.progress}
        pending={pending}
      >
        {(p) => (
          <>
            <Lede>
              {p.lead}
            </Lede>
            {p.href ? (
              <div className="btnrow">
                <Link className="btn btn--primary" href={p.href}>
                  Open the inventory
                </Link>
              </div>
            ) : null}
            <Note>
              {p.note}
            </Note>
          </>
        )}
      </Section>
    </>
  )
}
