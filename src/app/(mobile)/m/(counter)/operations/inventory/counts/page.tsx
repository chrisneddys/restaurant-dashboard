import { permanentRedirect } from "next/navigation"
import { carryQuery } from "@/lib/counter/carry-query"

export const dynamic = "force-dynamic"

/**
 * `/m/operations/inventory/counts`: a redirect shim onto Inventory's
 * History, which holds every past inventory. `src/proxy.ts` redirects it
 * before render; this is the fallback. One inventory (`counts/<id>`) still
 * renders.
 */
export default async function MobilePastInventoriesRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  permanentRedirect(`/m/count/history${carryQuery(await searchParams)}`)
}
