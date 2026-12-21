import {
  CHECKS_TABS,
  SHOP_TABS,
  MENU_TABS,
  INVOICES_TABS,
  PAST_COUNTS_HREF,
  INGREDIENT_TABS,
  VENDOR_TABS,
  MONITORING_TABS,
  type NavId,
  type SubNavItem,
} from "@/lib/counter/nav"

/*
 * Its own module, not part of nav.ts: the phone shell reads nav.ts too, and
 * has no rail, so this table would ship to every phone page for nothing.
 */

/**
 * The pages the rail lists under an open section. A section with one page is
 * absent. Labels drop the section's own name where it would only repeat.
 */
export const RAIL_PAGES: Partial<Record<NavId, readonly SubNavItem[]>> = {
  checks: CHECKS_TABS,
  shop: SHOP_TABS,
  cogs: [
    { label: "Food cost", href: "/dashboard/cogs" },
    { label: "Planned vs used", href: "/dashboard/operations/product-usage" },
  ],
  menu: MENU_TABS,
  invoices: INVOICES_TABS,
  count: [
    { label: "This week", href: "/dashboard/count" },
    { label: "Past inventories", href: PAST_COUNTS_HREF },
    { label: "Sizes and list", href: "/dashboard/count/setup" },
  ],
  ingredients: INGREDIENT_TABS,
  vendors: VENDOR_TABS,
  stores: [
    { label: "All stores", href: "/dashboard/stores" },
    { label: "Add a store", href: "/dashboard/stores/new" },
  ],
  monitoring: MONITORING_TABS,
}

/** The one page of a section that is open: the longest href the path is under. */
export function isCurrentPage(page: SubNavItem, pages: readonly SubNavItem[], pathname: string): boolean {
  const under = (p: SubNavItem) =>
    [p.href, ...(p.also ?? [])].filter((h) => pathname === h || pathname.startsWith(`${h}/`)).map((h) => h.length)
  const best = Math.max(0, ...pages.flatMap(under))
  return best > 0 && Math.max(0, ...under(page)) === best
}
