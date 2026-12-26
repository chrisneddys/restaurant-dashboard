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
import { VendorsBody } from "./vendors-body"
import { VENDOR_TABS } from "@/lib/counter/nav"
import { readCounterParams, writeCounterParams } from "@/lib/counter/url-state"
import { liveParams } from "@/lib/counter/live-params"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { VendorsSections } from "@/lib/counter/adapters/vendors"

/** Vendors on the desk: the head and date control. The page itself is `VendorsBody`, shared with the phone. */
type CounterVendorsSections = SectionSources<VendorsSections>

const ASK_SUGGESTIONS = [
  "Which vendor is getting more expensive?",
  "How much do I spend with each vendor?",
  "Which invoices don't add up?",
]

export function CounterVendorsClient({
  params: paramsString,
  stores,
  today,
  sections,
}: {
  params: string
  stores: SwitchableStore[]
  today: Date
  sections: CounterVendorsSections
}) {
  const router = useRouter()
  const pathname = usePathname()
  const params = useMemo(() => new URLSearchParams(paramsString), [paramsString])
  const counterParams = useMemo(() => readCounterParams(params, today), [params, today])

  usePageChrome({ askSuggestions: ASK_SUGGESTIONS })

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
      <PageHead title="Vendors" sub={`${storeName} · who you buy from and what they cost`}>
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

      <VendorsBody sections={sections} />
    </>
  )
}
