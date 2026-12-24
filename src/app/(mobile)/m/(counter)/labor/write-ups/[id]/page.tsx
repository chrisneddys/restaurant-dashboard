import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getWriteUpSectionPromises } from "@/lib/counter/adapters/write-ups"
import { WriteUpClient } from "@/app/dashboard/(counter)/labor/write-ups/[id]/write-up-client"

export const dynamic = "force-dynamic"

/** The phone: the same client and the same read as the desk page. */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ sign?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")
  const [{ id }, { sign }] = await Promise.all([params, searchParams])

  return (
    <>
      <WriteUpClient sections={getWriteUpSectionPromises({ accountId: session.user.accountId, id })} openPad={sign === "1"} />
      <span hidden data-perf-ready="/m/labor/write-ups/[id]" />
    </>
  )
}
