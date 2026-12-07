"use client"

import Link from "next/link"

import { useCallback, useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  DateControl,
  Lede,
  Note,
  PageHead,
  Section,
  Strip,
  Table,
  useCounterTransition,
  usePageChrome,
  type Column,
  type SwitchableStore,
  SubNav,
} from "@/components/counter"
import { INVENTORY_TABS } from "@/lib/counter/nav"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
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
export type CounterCountsSections = SectionSources<StockCountsSections>

const SESSION_COLUMNS: Column[] = [
  { key: "counted", label: "Entered" },
  { key: "store", label: "Store" },
  { key: "by", label: "By" },
  { key: "lines", label: "Lines", numeric: true },
  { key: "value", label: "Stock on the inventory", numeric: true },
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
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({ leaf: "Past inventories", askSuggestions: ASK_SUGGESTIONS })

  const { pending, startTransition } = useCounterTransition()

  const push = useCallback(
    (next: Parameters<typeof writeCounterParams>[1]) => {
      const qs = writeCounterParams(params, next).toString()
      startTransition(() => {
        router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
      })
    },
    [params, pathname, router, startTransition],
  )

  const { range, presetId, comparisonId } = counterParams
  const storeName = stores.find((s) => s.id === counterParams.storeId)?.name ?? "All stores"

  return (
    <>
      <PageHead title="Past inventories" sub={`${storeName} · every session and what it found`}>
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </PageHead>

      {/* The design's `VIEWS` bar for this family — see `INVENTORY_TABS` in
          `@/lib/counter/nav`. Without it these siblings are pages nothing
          links to; `.seg` is not a fidelity landmark, so it changes no count. */}
      <SubNav items={INVENTORY_TABS} label="Inventory sections" />

      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <Strip cells={h.cells} />}
      </Section>

      <Section
        title="Sessions"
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
        title="Variance"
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
