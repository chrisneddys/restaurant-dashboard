import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { shortStoreName } from "@/lib/checks/names"
import { getOverviewStores } from "@/lib/counter/adapters/overview"
import { getUncostedAddOnsSectionPromises } from "@/lib/counter/adapters/uncosted-add-ons"
import { counterToday } from "@/lib/counter/today"
import { UncostedAddOnsClient } from "./uncosted-add-ons-client"

export const dynamic = "force-dynamic"

/** Add-ons with no recipe or no price behind them, for the last 30 days. `?store=` narrows it. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  const { store } = await searchParams
  const storeId = typeof store === "string" && store !== "" ? store : null
  const sections = getUncostedAddOnsSectionPromises({ accountId: session.user.accountId, storeId, now: counterToday() })
  const picked = (await getOverviewStores()).find((s) => s.id === storeId)

  return (
    <>
      <UncostedAddOnsClient store={picked ? shortStoreName(picked.name) : "All stores"} sections={sections} />
      <span hidden data-perf-ready="/dashboard/menu/add-ons" />
    </>
  )
}
