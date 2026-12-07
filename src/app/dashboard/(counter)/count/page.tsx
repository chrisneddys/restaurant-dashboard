import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getBoughtVsSoldSectionPromises } from "@/lib/counter/adapters/bought-vs-sold"
import { SummaryClient } from "./summary-client"

export const dynamic = "force-dynamic"

/**
 * Inventory — Summary: does what we bought match what the stores sold, for a
 * count week, the company first and then each store. Owners only. The count
 * itself is `/dashboard/count/walk`.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string; walk?: string; week?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const sp = await searchParams
  // The count used to live here, and `?walk=1` was how the store picker opened
  // it on the next item: a link saved from then goes to where the count is now.
  if (sp.walk === "1") {
    redirect(`/dashboard/count/walk?${new URLSearchParams({ ...(sp.store ? { store: sp.store } : {}), walk: "1" })}`)
  }

  const sections = getBoughtVsSoldSectionPromises({ accountId: session.user.accountId, week: sp.week })

  return (
    <>
      <SummaryClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/count" />
    </>
  )
}
