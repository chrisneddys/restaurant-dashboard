import { getServerSession } from "next-auth"
import { redirect } from "next/navigation"
import { authOptions } from "@/lib/auth"
import { readCounterParams } from "@/lib/counter/url-state"
import { getProductMixSectionPromises } from "@/lib/counter/adapters/product-mix"
import { getMixChannelSectionPromises } from "@/lib/counter/adapters/product-mix-channels"
import { getOverviewStores } from "@/lib/counter/adapters/overview"
import { CounterProductMixClient } from "./counter-product-mix-client"
import { counterToday } from "@/lib/counter/today"

export const dynamic = "force-dynamic"

/** Product mix — `P.productmix` (`docs/counter/counter-prototype.html:6263`). */
export default async function ProductMixPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const session = await getServerSession(authOptions)
  if (!session) redirect("/login")

  const sp = await searchParams
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(sp)) {
    if (typeof value === "string") params.set(key, value)
  }

  const today = counterToday()
  const counterParams = readCounterParams(params, today)
  // Started now, awaited after the section promises have started: the store
  // list does not feed them, so they do not wait behind it.
  const storesP = getOverviewStores()

  const sections = getProductMixSectionPromises({
    range: counterParams.range,
    storeId: counterParams.storeId,
    accountId: session.user.accountId,
  })
  const channelSections = getMixChannelSectionPromises({
    storeId: counterParams.storeId,
    accountId: session.user.accountId,
  })

  const stores = await storesP

  return (
    <>
      <CounterProductMixClient
        params={params.toString()}
        stores={stores}
        today={today}
        sections={{ ...sections, ...channelSections }}
      />
      <span hidden data-perf-ready="/dashboard/product-mix" />
    </>
  )
}
