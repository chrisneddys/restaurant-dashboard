import { permanentRedirect } from "next/navigation"
import { carryQuery } from "@/lib/counter/carry-query"

export const dynamic = "force-dynamic"

/**
 * `/dashboard/operations/inventory/counts`: a redirect shim onto Inventory's
 * History, which holds every past inventory. `src/proxy.ts` redirects it
 * before render; this is the fallback. One inventory (`counts/<id>`) still
 * renders.
 */
export default async function PastInventoriesRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  permanentRedirect(`/dashboard/count/history${carryQuery(await searchParams)}`)
}
