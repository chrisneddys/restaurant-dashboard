import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { getMatcherSectionPromises } from "@/lib/counter/adapters/matcher"
import { counterToday } from "@/lib/counter/today"
import { CounterMatcherClient } from "./counter-matcher-client"

export const dynamic = "force-dynamic"

/**
 * Monitoring › Agents › Matcher: the owner's items as a shelf, a tag per
 * vendor, and a deep dive into the one picked with `?item=`. See
 * `adapters/matcher.ts`. The DEVELOPER gate is `admin/layout.tsx`.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (session.user.role !== "DEVELOPER") redirect("/dashboard/forbidden")

  const sp = await searchParams
  const item = typeof sp.item === "string" && sp.item !== "" ? sp.item : null

  const sections = getMatcherSectionPromises({
    accountId: session.user.accountId,
    itemId: item,
    today: counterToday(),
  })

  return (
    <>
      <CounterMatcherClient sections={sections} />
      <span hidden data-perf-ready="/dashboard/admin/monitoring/agents/matcher" />
    </>
  )
}
