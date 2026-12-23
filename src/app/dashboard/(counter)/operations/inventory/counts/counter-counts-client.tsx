"use client"

import { useMemo } from "react"
import { usePageChrome, type SwitchableStore } from "@/components/counter"
import { CountsBody } from "./counts-body"
import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"
import { readCounterParams } from "@/lib/counter/url-state"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { StockCountsSections } from "@/lib/counter/adapters/stock-counts"

/** Past inventories on the desk: the head. The page itself is `CountsBody`, shared with the phone. */
type CounterCountsSections = SectionSources<StockCountsSections>

const ASK_SUGGESTIONS = [
  "When was the last inventory?",
  "Why is there no short or over figure?",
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

  const storeName = stores.find((s) => s.id === counterParams.storeId)?.name ?? "All stores"

  return (
    <>
      {/* The same head as every Inventory screen: ‹ back to Inventory's home
          beside the title (#395). No date control: the list is every
          inventory ever done and reads no range. */}
      <CountHead title="Past inventories" sub={`${storeName} · every inventory and what it found`} />

      <CountsBody sections={sections} />
    </>
  )
}
