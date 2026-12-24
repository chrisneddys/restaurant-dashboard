import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getChecksHistoryPageSectionPromises, type HistoryPageQuery } from "@/lib/counter/adapters/checks-history"
import { ChecksHistoryClient } from "@/app/dashboard/(counter)/checks/history/checks-history-client"

export const dynamic = "force-dynamic"

/** Store checks, History, on a phone: the desk's page, with the picked check opening full screen. */
export default async function Page({ searchParams }: { searchParams: Promise<HistoryPageQuery> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  // Photos and names are for owners only.
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")
  const sections = getChecksHistoryPageSectionPromises({ accountId: session.user.accountId, query: await searchParams })

  return (
    <>
      <ChecksHistoryClient sections={sections} />
      <span hidden data-perf-ready="/m/checks/history" />
    </>
  )
}
