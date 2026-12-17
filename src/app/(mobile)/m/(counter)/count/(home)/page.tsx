import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryPlainHomeSectionPromises } from "@/lib/counter/adapters/inventory-plain"
import { HomeClient } from "@/app/dashboard/(counter)/count/home-client"

export const dynamic = "force-dynamic"

/**
 * Inventory on a phone — home (owner-picked layout C, 2026-12-17): a card per store,
 * each opening that store's own screen. Owners only. The inventory itself is
 * `/m/count/walk`.
 *
 * Old links land here:
 *  - `?walk=1`, sent on to the walk, from when the inventory lived at this address;
 *  - `?week=` and `?view=` (the old Summary tab) and `?store=` (the store
 *    bar's pick, carried from other sections) just show the home: every
 *    store's card is on it.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string; walk?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")
  const sp = await searchParams
  const store: Record<string, string> = sp.store ? { store: sp.store } : {}
  if (sp.walk === "1") redirect(`/m/count/walk?${new URLSearchParams({ ...store, walk: "1" })}`)

  const sections = getInventoryPlainHomeSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <HomeClient sections={sections} />
      <span hidden data-perf-ready="/m/count" />
    </>
  )
}
