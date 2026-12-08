import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryHomeSectionPromises } from "@/lib/counter/adapters/inventory-home"
import { HomeClient } from "../home-client"

export const dynamic = "force-dynamic"

/**
 * Inventory — home: where each store's inventory stands this week, and
 * the four lines that say what it found, each opening its own screen
 * (owner-approved 2026-12-07). Owners only. The inventory itself is
 * `/dashboard/count/walk`.
 *
 * Two kinds of old link land here and are sent on, query kept:
 *  - `?walk=1`, from when the inventory lived at this address;
 *  - `?week=` or `?view=`, from when this was the Summary tab: bought against
 *    sold is `/dashboard/count/bought` now.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string; walk?: string; week?: string; view?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const sp = await searchParams
  const store: Record<string, string> = sp.store ? { store: sp.store } : {}
  if (sp.walk === "1") redirect(`/dashboard/count/walk?${new URLSearchParams({ ...store, walk: "1" })}`)
  if (sp.week !== undefined || sp.view !== undefined) {
    // The week rides along: Bought vs sold shows it. The by-store view is that screen's own bars now.
    const q = new URLSearchParams({ ...store, ...(sp.week ? { week: sp.week } : {}) }).toString()
    redirect(`/dashboard/count/bought${q ? `?${q}` : ""}`)
  }

  const sections = getInventoryHomeSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <HomeClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/count" />
    </>
  )
}
