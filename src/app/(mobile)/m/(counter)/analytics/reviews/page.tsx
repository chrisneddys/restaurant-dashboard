import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { shortStoreName } from "@/lib/checks/names"
import { authOptions } from "@/lib/auth"
import { getOverviewStores } from "@/lib/counter/adapters/overview"
import { getReviewsSectionPromises } from "@/lib/counter/adapters/reviews"
import { counterToday } from "@/lib/counter/today"
import { ReviewsClient } from "@/app/dashboard/(counter)/analytics/reviews/reviews-client"

export const dynamic = "force-dynamic"

/** The phone: the same client and the same read as the desk page. */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")
  const sp = await searchParams
  const one = (key: string) => (typeof sp[key] === "string" && sp[key] !== "" ? sp[key] : null)
  const storeId = one("store")
  const sections = getReviewsSectionPromises({ accountId: session.user.accountId, storeId, review: one("review"), now: counterToday() })
  const store = (await getOverviewStores()).find((s) => s.id === storeId)

  return (
    <>
      <ReviewsClient store={store ? shortStoreName(store.name) : "All stores"} open={one("review")} sections={sections} />
      <span hidden data-perf-ready="/m/analytics/reviews" />
    </>
  )
}
