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
import { OperationsBody } from "./operations-body"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { OperationsSections } from "@/lib/counter/adapters/operations"

/** Operations on the desk: the head and date control. The page itself is `OperationsBody`, shared with the phone. */
type CounterOperationsSections = SectionSources<OperationsSections>

const ASK_SUGGESTIONS = [
  "What needs doing in operations?",
  "Which areas are not being used?",
  "Why can't I see what is on hand?",
]

export function CounterOperationsClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: CounterOperationsSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  // `/dashboard/operations` is not a rail destination, so the breadcrumb has
  // no label to fall back on and rendered as "All stores /" with nothing after
  // it. A hub names itself.
  usePageChrome({ leaf: "Operations", askSuggestions: ASK_SUGGESTIONS })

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
      <PageHead title="Operations" sub={`${storeName} · what needs doing in each area`}>
        <DateControl
          presetId={presetId}
          comparisonId={comparisonId}
          range={range}
          onPreset={(id) => push({ presetId: id })}
          onComparison={(id) => push({ comparisonId: id })}
          onRange={(next) => push({ range: next })}
        />
      </PageHead>

      <OperationsBody sections={sections} />
    </>
  )
}
