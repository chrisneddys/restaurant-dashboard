import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { chooseSections } from "@/lib/counter/adapters/types"
import { getMonitoringPlainSectionPromises } from "@/lib/counter/adapters/monitoring-plain"
import { getUsageSectionPromises } from "@/lib/counter/adapters/monitoring-usage"
import { monitoringTabOf } from "@/lib/counter/monitoring-words"
import { CounterPhoneMonitoringClient } from "./counter-phone-monitoring-client"

export const dynamic = "force-dynamic"

/** Monitoring on a phone: the desk's five tabs and blocks, stacked. See the desk page. */
export default async function MobileMonitoringPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (session.user.role !== "DEVELOPER") redirect("/m/forbidden")

  const tab = monitoringTabOf((await searchParams).tab)
  const sections = chooseSections(getMonitoringPlainSectionPromises({ accountId: session.user.accountId }), ["head", tab])
  const usage = tab === "spending" ? chooseSections(getUsageSectionPromises(), ["head", "summary"]) : undefined

  return (
    <>
      <CounterPhoneMonitoringClient sections={sections} usage={usage} tab={tab} />
      <span hidden data-perf-ready="/m/monitoring" />
    </>
  )
}
