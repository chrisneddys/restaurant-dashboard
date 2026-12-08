import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getInventoryBoughtSectionPromises } from "@/lib/counter/adapters/inventory-home"
import { BoughtClient } from "@/app/dashboard/(counter)/count/bought/bought-client"

export const dynamic = "force-dynamic"

/**
 * Inventory — Bought vs sold: over the last four weeks, did the stores buy more of each ingredient than their sales used. On a phone: the desk client in the phone shell.
 * Owners only. The store in `?store=` is picked on the page from the one
 * all-stores load; the account is the boundary.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ week?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")

  // `?week=` is one of the weeks the old Summary offered; left out, the last four together.
  const sections = getInventoryBoughtSectionPromises({ accountId: session.user.accountId, week: (await searchParams).week })

  return (
    <>
      <BoughtClient sections={sections} />
      <span hidden data-perf-ready="/m/count/bought" />
    </>
  )
}
