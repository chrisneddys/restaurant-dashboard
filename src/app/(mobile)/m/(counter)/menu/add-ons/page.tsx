import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { shortStoreName } from "@/lib/checks/names"
import { getOverviewStores } from "@/lib/counter/adapters/overview"
import { getUncostedAddOnsSectionPromises } from "@/lib/counter/adapters/uncosted-add-ons"
import { counterToday } from "@/lib/counter/today"
import { UncostedAddOnsClient } from "@/app/dashboard/(counter)/menu/add-ons/uncosted-add-ons-client"

export const dynamic = "force-dynamic"

/** The phone: the same client and the same read as the desk page. */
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
      <span hidden data-perf-ready="/m/menu/add-ons" />
    </>
  )
}
