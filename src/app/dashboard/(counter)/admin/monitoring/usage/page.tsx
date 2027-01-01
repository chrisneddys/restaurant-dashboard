import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { getUsageSectionPromises } from "@/lib/counter/adapters/monitoring-usage"
import { usageTabOf } from "@/lib/counter/usage-tabs"
import { CounterUsageClient } from "./counter-usage-client"

export const dynamic = "force-dynamic"

/** See the adapter's docblock. No owner gate — the monitoring shell's note explains why. */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (session.user.role !== "DEVELOPER") redirect("/dashboard/forbidden")

  const tab = usageTabOf((await searchParams).tab)
  const sections = getUsageSectionPromises()

  return (
    <>
      <CounterUsageClient sections={sections} tab={tab} canEdit />
      <span hidden data-perf-ready="/dashboard/admin/monitoring/usage" />
    </>
  )
}
