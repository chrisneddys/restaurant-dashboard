import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getWriteUpsSectionPromises } from "@/lib/counter/adapters/write-ups"
import { counterToday } from "@/lib/counter/today"
import { WriteUpsClient } from "@/app/dashboard/(counter)/labor/write-ups/write-ups-client"

export const dynamic = "force-dynamic"

/** The phone: the same client and the same read as the desk page. */
export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")
  const { store } = await searchParams

  const sections = getWriteUpsSectionPromises({
    accountId: session.user.accountId,
    storeId: typeof store === "string" && store ? store : null,
    now: counterToday(),
  })

  return (
    <>
      <WriteUpsClient sections={sections} />
      <span hidden data-perf-ready="/m/labor/write-ups" />
    </>
  )
}
