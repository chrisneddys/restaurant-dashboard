import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { chooseSections } from "@/lib/counter/adapters/types"
import { getMonitoringPlainSectionPromises } from "@/lib/counter/adapters/monitoring-plain"
import { getUsageSectionPromises } from "@/lib/counter/adapters/monitoring-usage"
import { monitoringTabOf } from "@/lib/counter/monitoring-words"
import { CounterMonitoringClient } from "./counter-monitoring-client"

export const dynamic = "force-dynamic"

/**
 * Monitoring, made plain — see `adapters/monitoring-plain.ts`.
 *
 * The owner gate is one directory up: `src/app/dashboard/(counter)/admin/layout.tsx`
 * sends anyone who is not a DEVELOPER to `/dashboard/forbidden`, so this page
 * keeps only its session check.
 *
 * Only the picked tab's sections start (`chooseSections`), so a tab runs the
 * queries it shows and no others. The Spending tab also carries the Usage
 * page's answer and limits, from the Usage page's own adapter.
 */
export default async function MonitoringPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (session.user.role !== "DEVELOPER") redirect("/dashboard/forbidden")

  const tab = monitoringTabOf((await searchParams).tab)
  const sections = chooseSections(getMonitoringPlainSectionPromises({ accountId: session.user.accountId }), ["head", tab])
  const usage = tab === "spending" ? chooseSections(getUsageSectionPromises(), ["head", "summary"]) : undefined

  return (
    <>
      <CounterMonitoringClient sections={sections} usage={usage} tab={tab} />
      <span hidden data-perf-ready="/dashboard/admin/monitoring" />
    </>
  )
}
