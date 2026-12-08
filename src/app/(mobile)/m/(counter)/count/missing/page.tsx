import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryMissingSectionPromises } from "@/lib/counter/adapters/inventory-home"
import { MissingClient } from "@/app/dashboard/(counter)/count/missing/missing-client"

export const dynamic = "force-dynamic"

/**
 * Inventory — Not accounted for: what is short between a store's last two inventories. On a phone: the desk client in the phone shell.
 * Owners only. The store in `?store=` is picked on the page from the one
 * all-stores load; the account is the boundary.
 */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")

  const sections = getInventoryMissingSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <MissingClient sections={sections} />
      <span hidden data-perf-ready="/m/count/missing" />
    </>
  )
}
