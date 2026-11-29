"use client"

import { useCounterTransition } from "@/components/counter"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { UsageSections } from "@/lib/counter/adapters/monitoring-usage"
import type { UsageTab } from "@/lib/counter/usage-tabs"
import { UsageView } from "@/app/dashboard/(counter)/admin/monitoring/usage/usage-ui"

/** The phone's Usage page: the same five tabs and the same blocks, stacked. */
export function CounterPhoneUsageClient({
  sections,
  tab,
  canEdit,
}: {
  sections: SectionSources<UsageSections>
  tab: UsageTab
  /** A developer may type key end dates and Vercel's own CPU figure. */
  canEdit: boolean
}) {
  const { pending } = useCounterTransition()
  return (
    <>
      <div>
        <h2 className="mtitle">Usage</h2>
        <p className="msub">Limits, sources and outside services</p>
      </div>
      <UsageView sections={sections} tab={tab} base="/m/monitoring/usage" pending={pending} canEdit={canEdit} />
    </>
  )
}
