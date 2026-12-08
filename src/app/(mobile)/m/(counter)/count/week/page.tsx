import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryWeekSectionPromises } from "@/lib/counter/adapters/inventory-home"
import { WeekClient } from "@/app/dashboard/(counter)/count/week/week-client"

export const dynamic = "force-dynamic"

/**
 * Inventory — This week: which stores have sent this week's inventory, and what gets the rest in. On a phone: the desk client in the phone shell.
 * Owners only. The store in `?store=` is picked on the page from the one
 * all-stores load; the account is the boundary.
 */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")

  const sections = getInventoryWeekSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <WeekClient sections={sections} />
      <span hidden data-perf-ready="/m/count/week" />
    </>
  )
}
