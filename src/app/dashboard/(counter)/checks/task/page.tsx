import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { getCheckTaskSectionPromises } from "@/lib/counter/adapters/check-task"
import { counterToday } from "@/lib/counter/today"
import { CheckTaskClient } from "./check-task-client"

export const dynamic = "force-dynamic"

/** One task on a store's check, day by day (`?store=&kind=&item=&day=`). Owners only. */
export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string; kind?: string; item?: string; day?: string }> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const sp = await searchParams
  const one = (v: unknown) => (typeof v === "string" && v ? v : null)

  const sections = getCheckTaskSectionPromises({
    accountId: session.user.accountId,
    storeId: one(sp.store),
    kind: one(sp.kind),
    item: one(sp.item),
    day: one(sp.day),
    now: counterToday(),
  })
  return (
    <>
      <CheckTaskClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/checks/task" />
    </>
  )
}
