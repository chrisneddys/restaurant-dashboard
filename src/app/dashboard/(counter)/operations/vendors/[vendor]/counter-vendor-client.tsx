"use client"

import { useCallback, useMemo } from "react"
import { usePathname, useRouter } from "next/navigation"
import {
  DateControl,
  PageHead,
  useCounterTransition,
  usePageChrome,
  type SwitchableStore,
} from "@/components/counter"
import { VendorBody } from "./vendor-body"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { VendorSections } from "@/lib/counter/adapters/vendor"

/** One vendor on the desk: the head and date control. The page itself is `VendorBody`, shared with the phone. */
type CounterVendorSections = SectionSources<VendorSections>

const ASK_SUGGESTIONS = [
  "What do I buy from this vendor?",
  "Is anything cheaper somewhere else?",
  "Which of their invoices don't add up?",
]

export function CounterVendorClient({
  params: paramsString,
  stores,
  today,
  title,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  title: string
  sections: CounterVendorSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({ leaf: title, askSuggestions: ASK_SUGGESTIONS })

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
      <PageHead title={title} sub={storeName}>
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </PageHead>

      <VendorBody title={title} sections={sections} />
    </>
  )
}
