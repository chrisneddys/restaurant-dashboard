import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getLeadersSectionPromises } from "@/lib/counter/adapters/leaders"
import { LeadersClient } from "./leaders-client"

export const dynamic = "force-dynamic"

/** Stores › Leaders: who runs each store, placed by drag and drop, with scores and notes. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")

  const sections = getLeadersSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <LeadersClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/leaders" />
    </>
  )
}
