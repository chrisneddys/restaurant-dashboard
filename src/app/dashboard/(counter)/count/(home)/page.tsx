import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getThisWeekSectionPromises } from "@/lib/counter/adapters/this-week"
import { HomeClient } from "../home-client"

export const dynamic = "force-dynamic"

/**
 * Inventory, This week: what is missing for one week, a row per store
 * and the picked store's card. Owners only. Taking inventory is
 * `/dashboard/count/walk`.
 *
 * `?week=` (the Monday it starts) and `?store=` pick what is open, `?inv=` (an
 * inventory's id, from old links) names both, `?item=` and `?tab=` what the
 * card shows. `?walk=1` is sent on to the walk, from when it lived here.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const sp = await searchParams
  const one = (k: string) => (typeof sp[k] === "string" && sp[k] ? sp[k] : null)
  const store = one("store")
  if (sp.walk === "1") redirect(`/dashboard/count/walk?${new URLSearchParams({ ...(store ? { store } : {}), walk: "1" })}`)

  const sections = getThisWeekSectionPromises({ accountId: session.user.accountId, week: one("week"), store, inv: one("inv") })

  return (
    <>
      <HomeClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/count" />
    </>
  )
}
