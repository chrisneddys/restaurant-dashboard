import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getWriteUpSectionPromises } from "@/lib/counter/adapters/write-ups"
import { WriteUpClient } from "./write-up-client"

export const dynamic = "force-dynamic"

/** One write-up: what happened, whether it is signed, and what is around it. Owners only. */
export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ sign?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const [{ id }, { sign }] = await Promise.all([params, searchParams])

  return (
    <>
      <WriteUpClient sections={getWriteUpSectionPromises({ accountId: session.user.accountId, id })} openPad={sign === "1"} />
      <span hidden data-perf-ready="/dashboard/labor/write-ups/[id]" />
    </>
  )
}
