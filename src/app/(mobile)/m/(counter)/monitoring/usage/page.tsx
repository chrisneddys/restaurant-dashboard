import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { getUsageSectionPromises } from "@/lib/counter/adapters/monitoring-usage"
import { usageTabOf } from "@/lib/counter/usage-tabs"
import { CounterPhoneUsageClient } from "./counter-phone-usage-client"

export const dynamic = "force-dynamic"

/** See the adapter's docblock. No owner gate — the monitoring shell's note explains why. */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (session.user.role !== "DEVELOPER") redirect("/m/forbidden")

  const tab = usageTabOf((await searchParams).tab)
  const sections = getUsageSectionPromises()

  return (
    <>
      <CounterPhoneUsageClient sections={sections} tab={tab} canEdit />
      <span hidden data-perf-ready="/m/monitoring/usage" />
    </>
  )
}
