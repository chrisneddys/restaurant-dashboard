"use client"

import { useCounterTransition } from "@/components/counter"
import { PHONE_MONITORING_TABS } from "@/lib/counter/nav"
import type { SectionSources } from "@/lib/counter/adapters/types"
import type { MonitoringPlainSections } from "@/lib/counter/adapters/monitoring-plain"
import type { UsageSections } from "@/lib/counter/adapters/monitoring-usage"
import type { MonitoringTab } from "@/lib/counter/monitoring-words"
import { MonitoringView } from "@/app/dashboard/(counter)/admin/monitoring/monitoring-plain-ui"

const DETAILS = PHONE_MONITORING_TABS.slice(1).map((t) => ({ label: t.label, href: t.href }))

/** Monitoring on a phone: the same five tabs and the same blocks, stacked. */
export function CounterPhoneMonitoringClient({
  sections,
  usage,
  tab,
}: {
  sections: Partial<SectionSources<MonitoringPlainSections>> & Pick<SectionSources<MonitoringPlainSections>, "head">
  usage?: Pick<SectionSources<UsageSections>, "head" | "summary">
  tab: MonitoringTab
}) {
  const { pending } = useCounterTransition()
  return (
    <>
      <div>
        <h2 className="mtitle">Monitoring</h2>
        <p className="msub">Is everything running, and does anything need you?</p>
      </div>
      <MonitoringView
        sections={sections}
        usage={usage}
        tab={tab}
        base="/m/monitoring"
        usageHref="/m/monitoring/usage"
        details={DETAILS}
        pending={pending}
      />
    </>
  )
}
