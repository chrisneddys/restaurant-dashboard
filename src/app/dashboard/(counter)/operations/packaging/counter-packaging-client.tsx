"use client"

import { useCallback, useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  DateControl,
  PageHead,
  useCounterTransition,
  usePageChrome,
  type SwitchableStore,
  SubNav,
} from "@/components/counter"
import { PackagingBody } from "./packaging-body"
import { VENDOR_TABS } from "@/lib/counter/nav"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { PackagingSections } from "@/lib/counter/adapters/packaging"

/**
 * Packaging on the desk: the head and date control. The page itself is
 * `PackagingBody`, shared with the phone.
 *
 * There is no cost-per-order chart: `getPackagingCostData` returns totals for
 * a range, not a series, so a point a day would run the whole model per day.
 */
type CounterPackagingSections = SectionSources<PackagingSections>

const ASK_SUGGESTIONS = [
  "What does packaging cost per order?",
  "Which containers do the invoices disagree with?",
  "How much of my food cost is packaging?",
]

export function CounterPackagingClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: CounterPackagingSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({ leaf: "Packaging", askSuggestions: ASK_SUGGESTIONS })

  const { startTransition } = useCounterTransition()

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
  const storeName = stores.find((s) => s.id === counterParams.storeId)?.name ?? "All stores"

  return (
    <>
      <PageHead
        title="Packaging"
        sub={`${storeName} · the cost that rides along with every order`}
      >
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </PageHead>

      <SubNav items={VENDOR_TABS} label="Vendors" />

      <PackagingBody sections={sections} />
    </>
  )
}
