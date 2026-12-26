import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryHistorySectionPromises } from "@/lib/counter/adapters/inventory-history"
import { HistoryClient } from "@/app/dashboard/(counter)/count/history/history-client"

export const dynamic = "force-dynamic"

/** Inventory, History on a phone: the desk client, one thing at a time. Owners only. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")

  const sections = getInventoryHistorySectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <HistoryClient phone sections={sections} />
      <span hidden data-perf-ready="/m/count/history" />
    </>
  )
}
