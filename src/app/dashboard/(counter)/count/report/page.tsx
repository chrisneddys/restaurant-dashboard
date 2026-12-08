import { permanentRedirect } from "next/navigation"
import { carryQuery } from "@/lib/counter/carry-query"

export const dynamic = "force-dynamic"

/**
 * `/dashboard/count/report` — a redirect shim. The report is "Not accounted for" since Inventory became a home list (2026-12-07).
 * `src/proxy.ts` redirects this path before render, query kept; this page is
 * the fallback if that map and the tree ever disagree.
 */
export default async function ReportRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  permanentRedirect(`/dashboard/count/missing${carryQuery(await searchParams)}`)
}
