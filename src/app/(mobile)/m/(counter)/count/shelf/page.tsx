import { permanentRedirect } from "next/navigation"
import { carryQuery } from "@/lib/counter/carry-query"

export const dynamic = "force-dynamic"

/**
 * `/m/count/shelf` — a redirect shim. The Shelf tab became Items when
 * Inventory went to five tabs.
 * `src/proxy.ts` redirects this path before render, query kept; this page is
 * the fallback if that map and the tree ever disagree.
 */
export default async function PhoneShelfRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  permanentRedirect(`/m/count/items${carryQuery(await searchParams)}`)
}
