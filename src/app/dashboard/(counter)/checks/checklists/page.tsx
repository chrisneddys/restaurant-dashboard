import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getChecklistsSectionPromises } from "@/lib/counter/adapters/checks-checklists"
import { ChecksChecklistsClient } from "./checks-checklists-client"

export const dynamic = "force-dynamic"

/** Store checks — Checklists: every store's Night and Morning list, with its hours, in English and Spanish. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  // The lists are for owners only.
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")

  const sections = getChecklistsSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <ChecksChecklistsClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/checks/checklists" />
    </>
  )
}
