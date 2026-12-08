import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryMissingSectionPromises } from "@/lib/counter/adapters/inventory-home"
import { MissingClient } from "./missing-client"

export const dynamic = "force-dynamic"

/**
 * Inventory — Not accounted for: what is short between a store's last two inventories.
 * Owners only. The store in `?store=` is picked on the page from the one
 * all-stores load; the account is the boundary.
 */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")

  const sections = getInventoryMissingSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <MissingClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/count/missing" />
    </>
  )
}
