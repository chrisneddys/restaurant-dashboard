import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { getAuditSectionPromises } from "@/lib/counter/adapters/monitoring-ingredients"
import { CounterPhoneAuditClient } from "./counter-phone-audit-client"

export const dynamic = "force-dynamic"

/** See the adapter's docblock. Reads are account-scoped.
 *  Developer only: the layout redirects, and the page checks the role too. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (session.user.role !== "DEVELOPER") redirect("/m/forbidden")

  const sections = getAuditSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <CounterPhoneAuditClient sections={sections} />
      <span hidden data-perf-ready="/m/monitoring/ingredient-audit" />
    </>
  )
}
