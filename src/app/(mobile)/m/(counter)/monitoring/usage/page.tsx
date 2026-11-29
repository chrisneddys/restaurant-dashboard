import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { getUsageSectionPromises } from "@/lib/counter/adapters/monitoring-usage"
import { usageTabOf } from "@/app/dashboard/(counter)/admin/monitoring/usage/usage-ui"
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

  const tab = usageTabOf((await searchParams).tab)
  const sections = getUsageSectionPromises()

  return (
    <>
      <CounterPhoneUsageClient sections={sections} tab={tab} />
      <span hidden data-perf-ready="/m/monitoring/usage" />
    </>
  )
}
