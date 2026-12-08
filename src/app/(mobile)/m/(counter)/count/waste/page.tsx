import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryWasteSectionPromises } from "@/lib/counter/adapters/inventory-home"
import { WasteClient } from "@/app/dashboard/(counter)/count/waste/waste-client"

export const dynamic = "force-dynamic"

/**
 * Inventory — Waste: what was thrown out in the last seven days, why and where, and the sheet that logs it. On a phone: the desk client in the phone shell.
 * Owners only. The store in `?store=` is picked on the page from the one
 * all-stores load; the account is the boundary.
 */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")

  const sections = getInventoryWasteSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <WasteClient sections={sections} />
      <span hidden data-perf-ready="/m/count/waste" />
    </>
  )
}
