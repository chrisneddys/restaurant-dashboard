import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryOrderSectionPromises } from "@/lib/counter/adapters/inventory-home"
import { OrderClient } from "@/app/dashboard/(counter)/count/orders/order-client"

export const dynamic = "force-dynamic"

/**
 * Inventory — To order: what each store needs on its next order, vendor by vendor. On a phone: the desk client in the phone shell.
 * Owners only. The store in `?store=` is picked on the page from the one
 * all-stores load; the account is the boundary.
 */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")

  const sections = getInventoryOrderSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <OrderClient sections={sections} />
      <span hidden data-perf-ready="/m/count/orders" />
    </>
  )
}
