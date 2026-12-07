import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryShelfSectionPromises } from "@/lib/counter/adapters/inventory-shelf"
import { ItemsClient } from "@/app/dashboard/(counter)/count/items/items-client"

export const dynamic = "force-dynamic"

/** Inventory — Items on a phone: the desk client in the phone shell. */
export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")
  const sp = await searchParams

  const sections = getInventoryShelfSectionPromises({ accountId: session.user.accountId, storeId: sp.store })

  return (
    <>
      <ItemsClient sections={sections} />
      <span hidden data-perf-ready="/m/count/items" />
    </>
  )
}
