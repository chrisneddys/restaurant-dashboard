"use client"

import { useCallback, useMemo } from "react"
import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { usePathname, useRouter } from "next/navigation"
import {
  Chart,
  DateControl,
  Note,
  PageHead,
  Queue,
  Section,
  SubNav,
  useCounterTransition,
  usePageChrome,
  type SwitchableStore,
} from "@/components/counter"
import { USAGE_TABS } from "@/lib/counter/nav"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { ProductUsageSections } from "@/lib/counter/adapters/product-usage"
import { UsageHead, UsageRows } from "./usage-plain-ui"

/**
 * Product usage: the answer and its one big figure, the biggest gaps as rows
 * (planned against bought), then what to do and the day-by-day lines.
 *
 * The adapter's docblock argues the arithmetic. Menu item costs and vendor
 * prices are links to the pages that hold those figures, not sections here:
 * one figure computed twice is what the shared-figure rule exists to stop.
 */
type CounterUsageSections = SectionSources<ProductUsageSections>

const ASK_SUGGESTIONS = [
  "Where is the biggest gap between what recipes say and what we bought?",
  "Which ingredients are bought faster than they are used?",
  "How much cost has no ingredient behind it?",
]

export function CounterUsageClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: CounterUsageSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({ leaf: "Product usage", askSuggestions: ASK_SUGGESTIONS })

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
      <PageHead
        title="Product usage"
        sub={`${storeName} · what the recipes say you used against what you bought`}
      >
        <SubNav items={USAGE_TABS} label="Product usage" />
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </PageHead>

      <Section bare title="The figures" data={sections.headline} pending={pending}>
        {(h) => <UsageHead h={h} />}
      </Section>

      <Section
        title="Biggest gaps"
        meta={(v) => v.meta}
        data={sections.variance}
        pending={pending}
        askAbout="where is the biggest gap between what recipes say we used and what we bought"
      >
        {(v) => (
          <>
            <UsageRows v={v} />
            <Note>{v.note}</Note>
          </>
        )}
      </Section>

      <div className="split">
        <Section
          title="What to do"
          meta={(w) => w.meta}
          data={sections.work}
          pending={pending}
          askAbout="which ingredients are bought faster than they are used"
        >
          {(w) => <Queue items={w.items} />}
        </Section>

        <Section title="Day by day" meta={(t) => t.meta} data={sections.trend} pending={pending}>
          {(t) => (
            <>
              <Chart {...t.chart} series={t.chart.series.map((x) => (x.name === "Theoretical" ? { ...x, name: "Recipes say" } : x))} fmt={USD} />
              <Note>{t.note}</Note>
            </>
          )}
        </Section>
      </div>

      {/* The section's other two pages; the phone draws them as the word row above. */}
      <p className="pu-also">
        See also{" "}
        {USAGE_TABS.slice(1).map((t) => (
          <Link key={t.href} href={t.href}>
            {t.label}
          </Link>
        ))}
      </p>
    </>
  )
}

/** Whole dollars — a daily cost, not a unit price. */
const USD = (v: number) => `$${Math.round(v).toLocaleString("en-US")}`
