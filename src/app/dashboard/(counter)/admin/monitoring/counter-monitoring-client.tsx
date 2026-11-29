"use client"

import { PageHead, useCounterTransition, usePageChrome } from "@/components/counter"
import { MONITORING_TABS } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { MonitoringPlainSections } from "@/lib/counter/adapters/monitoring-plain"
import type { UsageSections } from "@/lib/counter/adapters/monitoring-usage"
import type { MonitoringTab } from "@/lib/counter/monitoring-words"
import { MonitoringView } from "./monitoring-plain-ui"

const ASK_SUGGESTIONS = [
  "Is anything not syncing?",
  "What went wrong this week?",
  "How much is the AI costing?",
]

/** The detailed monitoring pages: every tab but this page itself. */
const DETAILS = MONITORING_TABS.slice(1).map((t) => ({ label: t.label, href: t.href }))

export function CounterMonitoringClient({
  sections,
  usage,
  tab,
}: {
  sections: Partial<SectionSources<MonitoringPlainSections>> & Pick<SectionSources<MonitoringPlainSections>, "head">
  usage?: Pick<SectionSources<UsageSections>, "head" | "summary">
  tab: MonitoringTab
}) {
  usePageChrome({ leaf: "Monitoring", askSuggestions: ASK_SUGGESTIONS })
  const { pending } = useCounterTransition()
  return (
    <>
      <PageHead title="Monitoring" sub="Is everything running, and does anything need you?" />
      <MonitoringView
        sections={sections}
        usage={usage}
        tab={tab}
        base="/dashboard/admin/monitoring"
        usageHref="/dashboard/admin/monitoring/usage"
        details={DETAILS}
        pending={pending}
      />
    </>
  )
}
