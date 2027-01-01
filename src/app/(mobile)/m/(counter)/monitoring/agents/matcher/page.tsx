import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { getMatcherSectionPromises } from "@/lib/counter/adapters/matcher"
import { counterToday } from "@/lib/counter/today"
import { CounterPhoneMatcherClient } from "./counter-phone-matcher-client"

export const dynamic = "force-dynamic"

/** The Matcher shelf, on a phone. The DEVELOPER gate is the monitoring layout. */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/m/login")
  if (session.user.role !== "DEVELOPER") redirect("/m/forbidden")

  const sp = await searchParams
  const item = typeof sp.item === "string" && sp.item !== "" ? sp.item : null

  const sections = getMatcherSectionPromises({
    accountId: session.user.accountId,
    itemId: item,
    today: counterToday(),
  })

  return (
    <>
      <CounterPhoneMatcherClient sections={sections} />
      <span hidden data-perf-ready="/m/monitoring/agents/matcher" />
    </>
  )
}
