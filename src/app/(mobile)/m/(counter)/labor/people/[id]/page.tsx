import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getPersonSectionPromises } from "@/lib/counter/adapters/person"
import { counterToday } from "@/lib/counter/today"
import { PersonClient } from "@/app/dashboard/(counter)/labor/people/[id]/person-client"

export const dynamic = "force-dynamic"

/** The phone: the same client and the same read as the desk page. */
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/m/forbidden")
  const { id } = await params

  return (
    <>
      <PersonClient sections={getPersonSectionPromises({ accountId: session.user.accountId, id: decodeURIComponent(id), now: counterToday() })} />
      <span hidden data-perf-ready="/m/labor/people/[id]" />
    </>
  )
}
