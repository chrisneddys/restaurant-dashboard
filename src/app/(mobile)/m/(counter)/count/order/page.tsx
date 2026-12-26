import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { OrderClient } from "@/app/dashboard/(counter)/count/order/order-client"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getOrderPageSectionPromises } from "@/lib/counter/adapters/order-page"

export const dynamic = "force-dynamic"

/** Inventory · To order on a phone: the list is the page and an order opens over it. Owners only. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")
  const sections = getOrderPageSectionPromises({ accountId: session.user.accountId })
  return (
    <>
      <OrderClient sections={sections} phone />
      <span hidden data-perf-ready="/m/count/order" />
    </>
  )
}
