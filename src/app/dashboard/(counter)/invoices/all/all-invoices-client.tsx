"use client"

import { useCallback, useDeferredValue, useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  Chart,
  DateControl,
  Note,
  Section,
  useCounterTransition,
  usePageChrome,
  useSurfaceHref,
  type SwitchableStore,
} from "@/components/counter"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { rangeLabel } from "@/lib/counter/date-range"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { InvoiceList, InvoiceListRow, InvoicesSections, ProductRow } from "@/lib/counter/adapters/invoices"
import { PageTabs, Status } from "@/components/counter/ui"
import { SearchGlyph } from "@/components/counter/surface/search-glyph"
import { InvoicesHead } from "../invoices-ui"
import { Photo } from "../../count/photo"
import { cellText, OpenRows, type OpenRow } from "../../operations/stock-ui"
import { invoiceStanding } from "@/lib/counter/page-words"
import { GROUPS, VIEWS, VIEW_LABEL, inView, isView, type View } from "./views"
import { useUrlParam } from "@/components/counter/keep/use-url-param"

/**
 * Invoices — All invoices. One list with a chip per view and a search box,
 * every row wearing the same status shape the queue does, then the spend and
 * what it was on for the range the date control picks.
 *
 * The list is the adapter's `list.rows`: the trailing 30 days plus every
 * older invoice still on the worklist (`inWindow: false`), which only the
 * worklist views show. See `views.ts`.
 */
type Sections = SectionSources<Pick<InvoicesSections, "list" | "spend" | "products" | "documents">>

export function AllInvoicesClient({
  params: paramsString,
  stores,
  today,
  initialView,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  initialView: View
  sections: Sections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({
    leaf: "All invoices",
    askSuggestions: ["Which invoices don't add up, and by how much?", "What did I spend the most on this month?"],
  })
  const { pending, startTransition } = useCounterTransition()

  const push = useCallback(
    (next: Parameters<typeof writeCounterParams>[1]) => {
      // The live URL, not the render's: this page's own picks (search,
      // filters) are written with replaceState and must survive a date or
      // store change.
      const qs = writeCounterParams(new URLSearchParams(window.location.search), next).toString()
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
      <InvoicesHead title="All invoices" sub={`${storeName} · last 30 days, plus anything still open`}>
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </InvoicesHead>

      <PageTabs
        label="All invoices views"
        tabs={[
          {
            key: "list",
            label: "Invoices",
            content: (
              <Section bare title="Invoices" data={sections.list} pending={pending}>
                {(l) => <InvoiceTable list={l} initialView={initialView} />}
              </Section>
            ),
          },
          {
            key: "spend",
            label: "Spend",
            content: (
              <Section
                title="Spend"
                meta={() => `${rangeLabel(range, "custom")} · the date control sets this`}
                data={sections.spend}
                pending={pending}
                askAbout="what the invoice spend was"
              >
                {(s) => (
                  <>
                    <div className="stk-chart">
                      <Chart {...s.chart} />
                    </div>
                    <Note>{s.note}</Note>
                  </>
                )}
              </Section>
            ),
          },
          {
            key: "items",
            label: "What it was on",
            content: (
              <Section
                title="What the spend was on"
                meta={(p) => p.meta}
                data={sections.products}
                pending={pending}
                askAbout="what the invoice spend was actually on"
              >
                {(p) => (
                  <>
                    <OpenRows label="What the spend was on" rows={p.rows.map(productRow)} />
                    <Note>{p.note}</Note>
                  </>
                )}
              </Section>
            ),
          },
          {
            key: "files",
            label: "Files",
            content: (
              <Section title="The files" meta={(d) => d.meta} data={sections.documents} pending={pending}>
                {(d) => (
                  <>
                    <OpenRows
                      label="The files"
                      rows={d.rows.map((r) => ({
                        key: r.key,
                        title: cellText(r.cells.held),
                        sub: cellText(r.cells.do),
                        amount: cellText(r.cells.n),
                      }))}
                    />
                    <Note>{d.lead}</Note>
                  </>
                )}
              </Section>
            ),
          },
        ]}
      />
    </>
  )
}

function InvoiceTable({ list, initialView }: { list: InvoiceList; initialView: View }) {
  const surface = useSurfaceHref()
  // Both live in the URL so leaving and coming back keeps them.
  const [rawView, setRawView] = useUrlParam("view", "all", 0, initialView)
  const view: View = isView(rawView) ? rawView : "all"
  const setView = setRawView as (v: View) => void
  const [search, setSearch] = useUrlParam("q", "", 300)
  const query = useDeferredValue(search)
  const needle = query.trim().toLowerCase()

  const counts = useMemo(() => {
    const c = {} as Record<View, number>
    for (const v of VIEWS) c[v] = list.rows.filter((r) => inView(r, v)).length
    return c
  }, [list.rows])

  const matched = useMemo(
    () => list.rows.filter((r) => inView(r, view) && (needle === "" || r.search.includes(needle))),
    [list.rows, view, needle],
  )
  const inGroups = (GROUPS as readonly View[]).includes(view)

  return (
    <div className="stk-find">
      <div className="stk-find__bar">
        <label className="stk-search">
          <SearchGlyph />
          <input
            type="search"
            placeholder="Number, vendor, store or item"
            aria-label="Search invoices"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
        <div className="stk-chips" role="group" aria-label="Which invoices">
          {GROUPS.map((v) => (
            <button key={v} type="button" aria-pressed={view === v} disabled={v !== "all" && counts[v] === 0} onClick={() => setView(v)}>
              {VIEW_LABEL[v]} <span>{counts[v]}</span>
            </button>
          ))}
        </div>
        <label className="stk-pick" data-on={!inGroups}>
          <span className="sr-only">Show one status</span>
          <select value={inGroups ? "" : view} onChange={(e) => setView((e.target.value || "all") as View)}>
            <option value="">By status</option>
            {VIEWS.filter((v) => !(GROUPS as readonly View[]).includes(v)).map((v) => (
              <option key={v} value={v} disabled={counts[v] === 0 && view !== v}>
                {`${VIEW_LABEL[v]} (${counts[v]})`}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="stk-count" role="status">
        <span>{`${matched.length} ${matched.length === 1 ? "invoice" : "invoices"} · ${list.windowLabel}`}</span>
        {search || view !== "all" ? (
          <button type="button" onClick={() => { setSearch(""); setView("all") }}>
            Clear
          </button>
        ) : null}
      </p>
      {matched.length === 0 ? (
        <p className="stk-quiet">No invoice matches. Clear the search or pick another group.</p>
      ) : (
        <OpenRows
          label="Invoices, newest first"
          scope={`${view}|${needle}`}
          rows={matched.map((r) => {
            const s = invoiceStanding({ status: r.status, gap: r.gap !== null, isReturn: r.isReturn })
            return {
              key: r.id,
              href: surface(`/dashboard/invoices/${r.id}`),
              group: r.date === "no date" ? "No date" : r.date,
              title: r.vendor,
              sub: (
                <>
                  {[r.store ?? "No store", `#${r.number}`, r.hasPdf ? r.lineLabel : "no file"].join(" · ")}
                  {" · "}
                  {/* The date the VENDOR printed. Nothing here records a payment; the note under the list says so. */}
                  <span data-tone={r.dueTone ?? undefined}>{r.due === "not printed" ? "no due date" : `due ${r.due}`}</span>
                  {r.pastDue ? <> · <span data-tone="bad">{r.pastDue}</span></> : null}
                </>
              ),
              status: <Status plain tone={s.tone}>{s.word}</Status>,
              amount: r.total,
              amountSub: r.gap ?? (r.isReturn ? "credit" : undefined),
            }
          })}
        />
      )}
      <Note>{list.dueNote}</Note>
    </div>
  )
}

function productRow(p: ProductRow): OpenRow {
  return {
    key: p.key,
    lead: <Photo rawName={p.rawName} name={p.name} />,
    title: p.name,
    sub: [p.vendor, p.qty, p.price].filter(Boolean).join(" · "),
    status: <Status plain tone={p.movedTone ?? "off"}>{p.moved}</Status>,
    amount: p.spend,
  }
}
