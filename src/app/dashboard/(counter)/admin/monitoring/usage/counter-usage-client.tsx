"use client"

import { PageHead, SubNav, useCounterTransition, usePageChrome } from "@/components/counter"
import { MONITORING_TABS } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { UsageSections } from "@/lib/counter/adapters/monitoring-usage"
import type { UsageTab } from "@/lib/counter/usage-tabs"
import { UsageView } from "./usage-ui"

export function CounterUsageClient({
  sections,
  tab,
  canEdit,
}: {
  sections: SectionSources<UsageSections>
  tab: UsageTab
  /** A developer may type key end dates and Vercel's own CPU figure. */
  canEdit: boolean
}) {
  usePageChrome({
    leaf: "Usage",
    askSuggestions: ["Is anything close to a limit?", "Which part of the app uses the most?"],
  })
  const { pending } = useCounterTransition()
  return (
    <>
      <PageHead title="Usage" sub="Developer-facing · limits, sources, outside services">
        <SubNav items={MONITORING_TABS} label="Monitoring" />
      </PageHead>
      <UsageView sections={sections} tab={tab} base="/dashboard/admin/monitoring/usage" pending={pending} canEdit={canEdit} />
    </>
  )
}
