import { permanentRedirect } from "next/navigation"
import { carryQuery } from "@/lib/counter/carry-query"

export const dynamic = "force-dynamic"

/**
 * `/dashboard/count/items` — a redirect shim. The Items tab went with the five tabs (2026-12-07): Inventory opens on its home list, and one item's page is reached from the lines that name it.
 * `src/proxy.ts` redirects this path before render, query kept; this page is
 * the fallback if that map and the tree ever disagree.
 */
export default async function ItemsRedirect({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const sp = await searchParams
  // One item was open: its sheet on Bought vs sold. Otherwise, home.
  permanentRedirect(`/dashboard/count${typeof sp.item === "string" ? "/bought" : ""}${carryQuery(sp)}`)
}
