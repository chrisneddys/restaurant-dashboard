import { permanentRedirect } from "next/navigation"
import { carryQuery } from "@/lib/counter/carry-query"

export const dynamic = "force-dynamic"

/**
 * `/dashboard/count/shelf` — a redirect shim. The Shelf tab became Items, and Items went with the five tabs (2026-12-07): Inventory opens on its home list.
 * `src/proxy.ts` redirects this path before render, query kept; this page is
 * the fallback if that map and the tree ever disagree.
 */
export default async function ShelfRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  permanentRedirect(`/dashboard/count${carryQuery(await searchParams)}`)
}
