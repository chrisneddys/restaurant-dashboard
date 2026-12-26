"use client"

import { IntentLink as Link } from "@/components/counter/shell/intent-link"
import { usePathname, useSearchParams } from "next/navigation"
import { PageHead, SubNav, usePageChrome, useSurfaceHref } from "@/components/counter"
import { INVENTORY_PAGES, INVENTORY_WALK_HREF } from "@/lib/counter/nav"
import { Icon } from "./icons"

/**
 * The head every Inventory page opens with, desk and phone: the title, This
 * week · To order · History · Items & sizes, and the way to start counting.
 * The picked store rides along between the pages that are about a store.
 */
export function InvHead({ title = "Inventory" }: { title?: string }) {
  usePageChrome({ leaf: "Inventory" })
  const href = useSurfaceHref()
  const store = useSearchParams().get("store")
  const counting = usePathname()?.endsWith("/walk")
  const q = store ? `?${new URLSearchParams({ store })}` : ""
  return (
    <div className="inv-pagehead">
      <PageHead title={title}>
        <SubNav items={INVENTORY_PAGES.map((t) => ({ ...t, href: href(t.href) + (t.href.endsWith("/setup") ? "" : q) }))} label="Inventory" />
      </PageHead>
      {counting ? null : (
        <Link className="inv-b inv-count" data-go="" href={href(INVENTORY_WALK_HREF) + q}>
          <Icon name="list" />
          Count inventory
        </Link>
      )}
    </div>
  )
}
