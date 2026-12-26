"use client"

import { useCallback, useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  Chart,
  DateControl,
  MathLines,
  Note,
  PageHead,
  Section,
  Strip,
  Table,
  useCounterTransition,
  usePageChrome,
  type Column,
  type SwitchableStore,
} from "@/components/counter"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import { rangeLabel } from "@/lib/counter/date-range"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ProductMixSections } from "@/lib/counter/adapters/product-mix"
import type { MixChannelSections } from "@/lib/counter/adapters/product-mix-channels"
import { PageTabs } from "@/components/counter/ui"
import { MixPlainView } from "./mix-plain-ui"
import { MixChannelsView } from "./mix-channels-ui"
import { withPhotos } from "../ingredients/food-rows"

/**
 * Product mix, composed from `P.productmix.desk()`
 * (`docs/counter/counter-prototype.html:6266`): the strip, units by item, then
 * the split of the mix table and the margin bridge.
 *
 * The bridge is the only thing in the rebuild that answers "how much of the
 * margin change was the mix" — see the adapter, which also says why the order
 * of its lines is a choice rather than an identity.
 */
type CounterProductMixSections = SectionSources<ProductMixSections & MixChannelSections>

const MIX_COLUMNS: Column[] = [
  { key: "item", label: "Item" },
  { key: "share", label: "Share of sold", numeric: true },
  { key: "prior", label: "Before", numeric: true },
  { key: "change", label: "Change", numeric: true },
  { key: "margin", label: "You keep", numeric: true },
]

const ASK_SUGGESTIONS = [
  "Which items sold more this time?",
  "Why did what we keep change?",
  "How many items are in an average order?",
]

export function CounterProductMixClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: CounterProductMixSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  // `leaf` explicitly: Product mix has no rail entry of its own, so
  // `owningDestination` finds nothing and the trail would end at the store
  // with a bare separator after it.
  usePageChrome({ leaf: "Product mix", askSuggestions: ASK_SUGGESTIONS })

  const { pending, startTransition } = useCounterTransition()

  const push = useCallback(
    (next: Parameters<typeof writeCounterParams>[1]) => {
      const qs = writeCounterParams(liveParams(params), next).toString()
      startTransition(() => {
        router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false })
      })
    },
    [params, pathname, router, startTransition],
  )

  const { range, presetId, comparisonId } = counterParams
  const storeName =
    stores.find((s) => s.id === counterParams.storeId)?.name ?? "All stores"
  const windowLabel = rangeLabel(range, "custom")

  return (
    <>
      <PageHead title="Product mix" sub={`${storeName} · ${windowLabel}`}>
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </PageHead>

      {/* NO VIEW BAR HERE, and it is the only one of the Menu family without
          one. Adding ANY element between the masthead and the first section on
          this page throws a hydration mismatch in dev — measured three loads
          out of three with `<SubNav>`, with the bar moved below the strip, and
          with a hand-written `<nav className="seg">` carrying no component at
          all. React reports the server having a `<Suspense>` where the client
          has the element. The other eleven pages that gained a bar are clean,
          so this is a fragility in this page rather than in the bar.

          Product mix stays reachable: `MENU_TABS` lives on Menu, Items and
          Profit, and all three link here. What is lost is the bar working
          FROM this page, which is a smaller cost than shipping a page that
          regenerates its tree on every load. See
          `e2e/desktop/console-sweep.spec.ts`, which is what caught it. */}

      <PageTabs
        label="Product mix views"
        tabs={[
          {
            key: "summary",
            label: "Summary",
            content: (
              <>
                <Section bare title="Product mix in a sentence" data={sections.plain} pending={pending}>
                  {(p) => <MixPlainView p={p} />}
                </Section>
              </>
            ),
          },
          {
            key: "units",
            label: "Sold",
            content: (
              <>
                <Section bare title="The figures" data={sections.headline} pending={pending}>
                  {(h) => <Strip cells={h.cells} />}
                </Section>

                {/* `sec(..., chart({...}), true)` — the fourth argument is ASK, and a
                    chart body keeps its `.sec__body`. */}
                <Section
                  title="Sold, by item"
                  meta={(u) => u.meta}
                  data={sections.units}
                  pending={pending}
                  askAbout
                >
                  {(u) => <Chart {...u.chart} />}
                </Section>
              </>
            ),
          },
          {
            key: "mix",
            label: "Mix",
            content: (
              <>
                <div className="split">
                  <Section
                    title="What people bought, now and before"
                    meta={(t) => t.meta}
                    data={sections.table}
                    pending={pending}
                    // `tbl()` returns `raw()`, so a table section has no `.sec__body`.
                    pad={false}
                  >
                    {(t) => <Table columns={MIX_COLUMNS} rows={withPhotos(t.rows, "item")} />}
                  </Section>

                  <Section
                    title="Why what you keep changed"
                    meta={(b) => b.meta}
                    data={sections.bridge}
                    pending={pending}
                    askAbout="why did what we keep change"
                  >
                    {(b) => (
                      <>
                        <MathLines rows={b.rows} />
                        {b.note ? <Note>{b.note}</Note> : null}
                      </>
                    )}
                  </Section>
                </div>
              </>
            ),
          },
          {
            key: "channels",
            label: "By channel",
            content: (
              <Section bare title="By channel" data={sections.channels} pending={pending}>
                {(c) => <MixChannelsView c={c} />}
              </Section>
            ),
          },
        ]}
      />
    </>
  )
}
