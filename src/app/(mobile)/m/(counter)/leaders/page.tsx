import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getLeadersSectionPromises } from "@/lib/counter/adapters/leaders"
import { LeadersClient } from "@/app/dashboard/(counter)/leaders/leaders-client"

export const dynamic = "force-dynamic"

/** Leaders on a phone. Same adapter and client as the desk; the stores stack in counter-leaders.css. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")

  const sections = getLeadersSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <LeadersClient sections={sections} />
      <span hidden data-perf-ready="/m/leaders" />
    </>
  )
}
