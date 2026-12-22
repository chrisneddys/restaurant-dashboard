"use client"

import { CountHead } from "@/app/dashboard/(counter)/count/count-ui"
import { CountsBody } from "@/app/dashboard/(counter)/operations/inventory/counts/counts-body"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { StockCountsSections } from "@/lib/counter/adapters/stock-counts"

/** Past inventories on a phone: the same blocks the desk draws, from the same sections. */
export function CounterPhoneCountsClient({ sections }: { sections: SectionSources<StockCountsSections> }) {
  return (
    <>
      <CountHead title="Past inventories" sub="Every inventory and what it found" />
      <CountsBody sections={sections} />
    </>
  )
}
