import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getChecksHistoryPageSectionPromises, type HistoryPageQuery } from "@/lib/counter/adapters/checks-history"
import { ChecksHistoryClient } from "./checks-history-client"

export const dynamic = "force-dynamic"

/** Store checks, History: the month, its problems and photos, with the picked check open beside them. */
export default async function Page({ searchParams }: { searchParams: Promise<HistoryPageQuery> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  // Photos and names are for owners only.
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const sections = getChecksHistoryPageSectionPromises({ accountId: session.user.accountId, query: await searchParams })

  return (
    <>
      <ChecksHistoryClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/checks/history" />
    </>
  )
}
