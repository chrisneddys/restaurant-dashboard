import { getServerSession } from "next-auth"
import { notFound, redirect } from "next/navigation"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { todayLA } from "@/lib/checks/time"
import { getStoreDaySectionPromises, loadDayStore, storeDayOf } from "@/lib/counter/adapters/store-day"
import { counterToday } from "@/lib/counter/today"
import { StoreDayClient } from "./store-day-client"

export const dynamic = "force-dynamic"

/** One store's day, `?date=YYYY-MM-DD`, yesterday when it names none. Owners only, like the P&L it reads. */
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  if (!hasOwnerAccess(session.user.role)) redirect("/dashboard/forbidden")
  const { id } = await params
  const { date } = await searchParams
  const now = counterToday()
  const storeId = decodeURIComponent(id)
  const store = await loadDayStore(session.user.accountId, storeId)
  if (!store) notFound()
  const day = storeDayOf(typeof date === "string" ? date : null, now)

  return (
    <>
      <StoreDayClient store={store.name} storeId={storeId} day={day} today={todayLA(now)} sections={getStoreDaySectionPromises({ accountId: session.user.accountId, storeId, day, now })} />
      <span hidden data-perf-ready="/dashboard/stores/[id]/day" />
    </>
  )
}
