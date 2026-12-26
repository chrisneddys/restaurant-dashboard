import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getOrderPageSectionPromises } from "@/lib/counter/adapters/order-page"
import { OrderClient } from "./order-client"

export const dynamic = "force-dynamic"

/** Inventory · To order: what to send each vendor, what is on the way, and what crew asked for, every store in one page. Owners only. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const sections = getOrderPageSectionPromises({ accountId: session.user.accountId })
  return (
    <>
      <OrderClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/count/order" />
    </>
  )
}
