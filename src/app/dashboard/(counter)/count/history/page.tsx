import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryHistorySectionPromises } from "@/lib/counter/adapters/inventory-history"
import { HistoryClient } from "./history-client"

export const dynamic = "force-dynamic"

/**
 * Inventory, History: every store's inventories on one board of weeks, and
 * the items that go missing again and again (`?tab=items`). Owners only.
 */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")

  const sections = getInventoryHistorySectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <HistoryClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/count/history" />
    </>
  )
}
