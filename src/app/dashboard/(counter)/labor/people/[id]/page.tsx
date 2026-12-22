import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getPersonSectionPromises } from "@/lib/counter/adapters/person"
import { counterToday } from "@/lib/counter/today"
import { PersonClient } from "./person-client"

export const dynamic = "force-dynamic"

/** One person: shifts, flagged punches, checks, write-ups and PINs. Owners only. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const { id } = await params

  return (
    <>
      <PersonClient sections={getPersonSectionPromises({ accountId: session.user.accountId, id: decodeURIComponent(id), now: counterToday() })} />
      <span hidden data-perf-ready="/dashboard/labor/people/[id]" />
    </>
  )
}
