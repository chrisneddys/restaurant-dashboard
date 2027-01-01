import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { getMlSectionPromises } from "@/lib/counter/adapters/monitoring-ml"
import { CounterMlClient } from "./counter-ml-client"

export const dynamic = "force-dynamic"

/** See the adapter's docblock. Reads are account-scoped.
 *  Developer only: the layout redirects, and the page checks the role too. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (session.user.role !== "DEVELOPER") redirect("/dashboard/forbidden")

  const sections = getMlSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <CounterMlClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/admin/monitoring/ml" />
    </>
  )
}
