import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { getAgentsSectionPromises } from "@/lib/counter/adapters/agents"
import { CounterPhoneAgentsClient } from "./counter-phone-agents-client"

export const dynamic = "force-dynamic"

/** Agents, on a phone. The DEVELOPER gate is the monitoring layout. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/m/login")
  if (session.user.role !== "DEVELOPER") redirect("/m/forbidden")

  const sections = getAgentsSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <CounterPhoneAgentsClient sections={sections} />
      <span hidden data-perf-ready="/m/monitoring/agents" />
    </>
  )
}
