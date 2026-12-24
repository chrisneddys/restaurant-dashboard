import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getChecksReportSectionPromises } from "@/lib/counter/adapters/checks-report"
import { ChecksReportClient } from "@/app/dashboard/(counter)/checks/report/checks-report-client"

export const dynamic = "force-dynamic"

/** Store checks, Checks report. Range, store, tab and pick live in the URL and are read by the client; the server loads once. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")

  const sections = getChecksReportSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <ChecksReportClient sections={sections} />
      <span hidden data-perf-ready="/m/checks/report" />
    </>
  )
}
