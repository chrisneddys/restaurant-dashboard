import { permanentRedirect } from "next/navigation"
import { carryQuery } from "@/lib/counter/carry-query"

export const dynamic = "force-dynamic"

/**
 * `/m/count/report` — a redirect shim. The Count report tab is called Missing
 * since Inventory went to five tabs.
 * `src/proxy.ts` redirects this path before render, query kept; this page is
 * the fallback if that map and the tree ever disagree.
 */
export default async function PhoneCountReportRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  permanentRedirect(`/m/count/missing${carryQuery(await searchParams)}`)
}
