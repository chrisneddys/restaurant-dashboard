import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryReportSectionPromises } from "@/lib/counter/adapters/inventory-report"
import { getInventorySwitcherSectionPromises } from "@/lib/counter/adapters/inventory-shelf"
import { MissingClient } from "@/app/dashboard/(counter)/count/missing/missing-client"

export const dynamic = "force-dynamic"

/** Inventory — Missing on a phone: the desk client, drawn in the phone shell. */
export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string; count?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")
  const sp = await searchParams

  const sections = {
    ...getInventoryReportSectionPromises({ accountId: session.user.accountId, storeId: sp.store, countId: sp.count }),
    ...getInventorySwitcherSectionPromises({ accountId: session.user.accountId }),
  }

  return (
    <>
      <MissingClient sections={sections} />
      <span hidden data-perf-ready="/m/count/missing" />
    </>
  )
}
