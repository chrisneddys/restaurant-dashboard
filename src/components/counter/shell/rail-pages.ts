import {
  CHECKS_TABS,
  SHOP_TABS,
  MENU_TABS,
  INVOICES_TABS,
  PAST_COUNTS_HREF,
  INGREDIENT_TABS,
  VENDOR_TABS,
  MONITORING_TABS,
  navById,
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
    { label: navById("cogs").label, href: "/dashboard/cogs" },
    { label: "Planned vs used", href: "/dashboard/operations/product-usage" },
  ],
  labor: [
    { label: "Hours and cost", href: "/dashboard/labor" },
    { label: "Write-ups", href: "/dashboard/labor/write-ups" },
  ],
  analytics: [
    { label: "Sales", href: "/dashboard/analytics" },
    { label: "Reviews", href: "/dashboard/analytics/reviews" },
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

/** Sections whose page has a deeper page per store, and what their all-stores page is called. */
const PER_STORE: Partial<Record<NavId, { base: string; all: string }>> = {
  analytics: { base: "/dashboard/analytics", all: "All stores" },
  labor: { base: "/dashboard/labor", all: "All stores" },
  cogs: { base: "/dashboard/cogs", all: navById("cogs").label },
}

/** Pages under those sections that are not a store's: their first word is not a store id. */
const NOT_A_STORE = new Set(["write-ups", "people", "reviews"])

export interface RailPage extends SubNavItem {
  /** The address to open, with the window (and store) being read. */
  to: string
}

/**
 * What the rail lists under an open section. Once a store is picked, Analytics,
 * COGS and Labor add "One store", that store's own page: the row of tabs that
 * held it is not drawn on the desk, and nothing else links there.
 */
export function railPages(id: NavId, pathname: string, scope: string): RailPage[] {
  const at = (href: string, params: URLSearchParams) => (params.size > 0 ? `${href}?${params}` : href)
  const params = new URLSearchParams(scope)
  const per = PER_STORE[id]
  const segment = per && pathname.startsWith(`${per.base}/`) ? pathname.slice(per.base.length + 1).split("/")[0] : null
  const inPath = segment && !NOT_A_STORE.has(segment) ? segment : null
  const store = per ? inPath || params.get("store") : null
  if (!per || !store) return (RAIL_PAGES[id] ?? []).map((p) => ({ ...p, to: at(p.href, params) }))

  // The store is in the path of its own page, and "all stores" must not keep it.
  const window = new URLSearchParams(params)
  window.delete("store")
  const rest = (RAIL_PAGES[id] ?? []).filter((p) => p.href !== per.base)
  const one = `${per.base}/${store}`
  return [
    { label: per.all, href: per.base, to: at(per.base, window) },
    ...rest.map((p) => ({ ...p, to: at(p.href, params) })),
    { label: "One store", href: one, to: at(one, window) },
  ]
}
