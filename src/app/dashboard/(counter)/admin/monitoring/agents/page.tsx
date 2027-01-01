import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { getAgentsSectionPromises } from "@/lib/counter/adapters/agents"
import { CounterAgentsClient } from "./counter-agents-client"

export const dynamic = "force-dynamic"

/** Monitoring › Agents — see `adapters/agents.ts`. The DEVELOPER gate is `admin/layout.tsx`. */
export default async function Page() {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (session.user.role !== "DEVELOPER") redirect("/dashboard/forbidden")

  const sections = getAgentsSectionPromises({ accountId: session.user.accountId })

  return (
    <>
      <CounterAgentsClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/admin/monitoring/agents" />
    </>
  )
}
