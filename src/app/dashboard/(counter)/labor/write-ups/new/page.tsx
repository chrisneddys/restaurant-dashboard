import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getWriteUpFormSectionPromises } from "@/lib/counter/adapters/write-ups"
import { counterToday } from "@/lib/counter/today"
import { WriteUpFormClient } from "./write-up-form-client"

export const dynamic = "force-dynamic"

/** Write someone up, or change a write-up nobody has signed yet (`?edit=`). Owners only. */
export default async function Page({ searchParams }: { searchParams: Promise<{ person?: string; edit?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const { person, edit } = await searchParams

  const sections = getWriteUpFormSectionPromises({
    accountId: session.user.accountId,
    person: typeof person === "string" && person ? person : null,
    edit: typeof edit === "string" && edit ? edit : null,
    now: counterToday(),
  })
  return (
    <>
      <WriteUpFormClient sections={sections} editing={Boolean(edit)} />
      <span hidden data-perf-ready="/dashboard/labor/write-ups/new" />
    </>
  )
}
