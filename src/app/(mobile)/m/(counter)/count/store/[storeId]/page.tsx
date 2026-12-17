import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryStoreSectionPromises } from "@/lib/counter/adapters/inventory-plain"
import { StoreClient } from "@/app/dashboard/(counter)/count/store/store-client"

export const dynamic = "force-dynamic"

/**
 * Inventory on a phone — one store (owner-picked layout C, 2026-12-17): what adds up at
 * this store, what was over-ordered and what is missing, week by week.
 * `?week=` is the id of the finished inventory that closes the week shown
 * (none: the latest); `?tab=` the open tab. Owners only.
 *
 * A `?store=` naming another store (the store bar's pick, or an old Bought vs
 * sold / Not accounted for link sent here) moves to that store's own address.
 */
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ storeId: string }>
  searchParams: Promise<{ store?: string; week?: string; tab?: string }>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")
  const [{ storeId }, sp] = await Promise.all([params, searchParams])
  if (sp.store && sp.store !== storeId) {
    const q = new URLSearchParams(sp.tab ? { tab: sp.tab } : {}).toString()
    redirect(`/m/count/store/${encodeURIComponent(sp.store)}${q ? `?${q}` : ""}`)
  }

  const sections = getInventoryStoreSectionPromises({ accountId: session.user.accountId, storeId, week: sp.week ?? null })

  return (
    <>
      <StoreClient storeId={storeId} sections={sections} />
      <span hidden data-perf-ready="/m/count/store" />
    </>
  )
}
