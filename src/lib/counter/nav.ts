import { FOOD_COST } from "@/lib/counter/words"
import { phoneHref } from "@/lib/phone-routes"

/**
 * The eighteen destinations the rail reaches, declared once.
 *
 * Note 24: "A rail item is a decision, not an inventory." The pre-Counter
 * dashboard had thirty-two entries, which is a table of contents rather than
 * navigation. Eighteen still fits in one glance without scrolling.
 *
 * Pages that absorbed another page keep it as a VIEW rather than a rail item —
 * Menu holds Items, Profit and Mix; COGS holds theoretical-vs-actual — so this
 * list is destinations, not screens. And a per-store page is the store
 * switcher's destination, not a rail item of its own (note 25).
 *
 * ## Why "The week ahead" is a rail item and not only an Alerts view
 *
 * It is BOTH, deliberately, and that is a departure from the prototype worth
 * stating rather than leaving for someone to "fix" back.
 *
 * The prototype folds the two together — line 2256, "Alerts + Decisions →
 * Needs you" — and `ALERT_TABS` keeps that fold: `/dashboard/decisions` is
 * still reachable as the "This week" tab beside "Now". The fold is right about
 * the pages being siblings and wrong about what it costs to find the second
 * one. Needs you answers "what broke"; the week ahead answers "what do I do
 * about the next seven days", which is the question the owner opens this
 * product to ask and the only page that ranks ML output by dollars. A
 * destination reachable only by first landing on a different page and noticing
 * a segmented control is a destination most readers never learn exists — and
 * this one had not been opened once.
 *
 * The tab stays because a reader who IS on Alerts should be able to cross over
 * without going back to the rail. Two doors to one room, which `isActive`
 * handles: the rail item lights on `/dashboard/decisions` and the tab marks
 * itself `aria-current` on the same path, so they agree.
 */

export type NavId =
  | "overview" | "ask" | "needs-you" | "checks" | "shop" | "decisions" | "orders"
  | "analytics" | "pnl" | "cogs" | "labor"
  | "menu" | "recipes" | "screens"
  | "invoices" | "count" | "ingredients" | "vendors"
  | "stores" | "settings" | "monitoring" | "developer" | "people"

export interface NavItem {
  id: NavId
  /** The page's one name: the rail, the phone's More and the page titles read it here. */
  label: string
  /** One plain line on what is there, as the phone's More prints it. */
  detail: string
  href: string
  /** lucide icon name, resolved by the Rail so this module stays render-free. */
  icon: string
  /**
   * When true, only an exact path match lights this item. Overview owns
   * `/dashboard` itself; without this a prefix match would light all seventeen.
   */
  exact?: boolean
  /**
   * Other route prefixes that light this item. Inventory owns the past-counts
   * pages under `/dashboard/operations/inventory/` since "Stock on hand" left
   * the rail: those pages are Inventory's, and the rail should say so.
   */
  also?: readonly string[]
}

export interface NavGroup {
  caption: string
  items: NavItem[]
}

/*
 * Three of these hrefs pointed at routes that have never existed, and because
 * the rail renders on every Counter page they were 404s reachable from all 22
 * of them. Verified live, not inferred:
 *
 *   /dashboard/needs-you  404  →  /dashboard/alerts
 *   /dashboard/inventory  404  →  /dashboard/operations/inventory
 *   /dashboard/vendors    404  →  /dashboard/operations/vendors
 *
 * The LABELS were right and stay. "Needs you" is the prototype's own rail name
 * for `P.alerts` (prototype line 2256: "Alerts + Decisions → Needs you"), so
 * the id, the label and the bell are what it intended; only the destination
 * was wrong. Inventory and Vendors both live one level deeper than the rail
 * assumed, under `/dashboard/operations/`.
 *
 * An href here is not checked by anything — `npm run tokens` reads Counter
 * design rules, not route existence, and a `<Link>` to a missing route is
 * valid TypeScript. The check is `scripts/counter-lint.ts`' job only if
 * somebody teaches it; until then, changing one of these means loading it.
 */
export const NAV_GROUPS: readonly NavGroup[] = [
  {
    caption: "Today",
    items: [
      { id: "overview", label: "Overview", detail: "How every store is doing", href: "/dashboard", icon: "LayoutDashboard", exact: true },
      { id: "ask", label: "Ask", detail: "Questions, answered from your records", href: "/dashboard/ask", icon: "MessageSquare" },
      { id: "needs-you", label: "Needs you", detail: "What needs a look, and since when", href: "/dashboard/alerts", icon: "Bell" },
      { id: "checks", label: "Store checks", detail: "Today, history, checklists, crew and PINs", href: "/dashboard/checks", icon: "ClipboardCheck" },
      { id: "shop", label: "Shop", detail: "Merch orders, products, pickup", href: "/dashboard/shop", icon: "ShoppingBag" },
      { id: "decisions", label: "The week ahead", detail: "What to decide for the next seven days", href: "/dashboard/decisions", icon: "CalendarCheck" },
      { id: "orders", label: "Orders", detail: "Every order, by where it came from", href: "/dashboard/orders", icon: "Receipt" },
    ],
  },
  {
    caption: "Money",
    items: [
      { id: "analytics", label: "Analytics", detail: "Sales by app, hour and day", href: "/dashboard/analytics", icon: "ChartLine" },
      { id: "pnl", label: "P&L", detail: "What came in, what went out, what was kept", href: "/dashboard/pnl", icon: "Wallet" },
      { id: "cogs", label: FOOD_COST, detail: "What the food in sold dishes cost", href: "/dashboard/cogs", icon: "Coins", also: ["/dashboard/operations/product-usage"] },
      { id: "labor", label: "Labor", detail: "Hours, cost and share of sales", href: "/dashboard/labor", icon: "Users" },
    ],
  },
  {
    caption: "Menu",
    items: [
      { id: "menu", label: "Menu", detail: "Every dish and what it earns", href: "/dashboard/menu", icon: "BookOpen", also: ["/dashboard/menu-profit", "/dashboard/product-mix"] },
      { id: "recipes", label: "Recipes", detail: "What each dish is made of", href: "/dashboard/recipes", icon: "ChefHat" },
      { id: "screens", label: "Screens", detail: "TV menu boards, playlists, images", href: "/dashboard/screens", icon: "Tv" },
    ],
  },
  {
    caption: "Stock and suppliers",
    items: [
      { id: "invoices", label: "Invoices", detail: "What to check, and what prices did", href: "/dashboard/invoices", icon: "FileText" },
      // "Stock on hand" used to sit under this as a second rail item reading
      // the same inventories. It is gone: `/dashboard/operations/inventory`
      // now redirects to Inventory's Items tab (`src/proxy.ts`), and its
      // past-inventories pages are reached from Items and Missing.
      { id: "count", label: "Inventory", detail: "What you have, what to order, waste", href: "/dashboard/count", icon: "ClipboardList", also: ["/dashboard/operations/inventory"] },
      { id: "ingredients", label: "Ingredients", detail: "What you buy and what it costs", href: "/dashboard/ingredients", icon: "Carrot" },
      { id: "vendors", label: "Vendors", detail: "Who sells it, and for how much", href: "/dashboard/operations/vendors", icon: "Truck", also: ["/dashboard/operations/packaging"] },
    ],
  },
  {
    caption: "Admin",
    items: [
      { id: "stores", label: "Stores", detail: "Rent, app fees, food cost targets", href: "/dashboard/stores", icon: "Store" },
      { id: "settings", label: "Settings", detail: "Your account, notifications, sign-ins", href: "/dashboard/settings", icon: "Settings2" },
      { id: "monitoring", label: "Monitoring", detail: "Whether everything is running", href: "/dashboard/admin/monitoring", icon: "Activity" },
      // The developer portal: what the app is connected to and where its
      // keys are. Under `/dashboard/admin`, so `nav-access.ts` hides it from
      // an owner by the same rule that hides Monitoring.
      { id: "developer", label: "Developer", detail: "Connections, keys, new computer", href: "/dashboard/admin/developer", icon: "Network" },
      { id: "people", label: "People", detail: "Who can sign in, and invites", href: "/dashboard/admin/people", icon: "UserPlus" },
    ],
  },
] as const

const ALL = NAV_GROUPS.flatMap((g) => g.items)

export function navById(id: NavId): NavItem {
  const item = ALL.find((i) => i.id === id)
  // Throwing rather than returning undefined: a missing destination is a
  // programming error, and a silent undefined renders an unlabelled rail row.
  if (!item) throw new Error(`unknown nav id: ${id}`)
  return item
}

/**
 * A destination stays lit for its own children, because the route IS the
 * hierarchy (note 48): `/dashboard/invoices/I28517` is still Invoices, which
 * is where the breadcrumb and the phone's back button come from.
 */
export function isActive(item: NavItem, pathname: string): boolean {
  if (item.exact) return pathname === item.href
  const under = (base: string) => pathname === base || pathname.startsWith(`${base}/`)
  return under(item.href) || (item.also ?? []).some(under)
}

/**
 * The eight monitoring tabs, in the prototype's own order.
 *
 * `VIEWS.monitoring` (prototype line 8129): "Eight tabs, because the app runs
 * eight. Bridge first, because it is the one that answers 'is anything broken'
 * without being read." The prototype draws them with `viewTabs()` as a `.seg`
 * in `.phactions` — page chrome, beside the date control, on every tab.
 *
 * They were a TABLE on the hub until now ("The other pages", six rows of a
 * label and a sentence), which is why the hub rendered a `.sec`, a
 * `.sec__head` and a `.tbl` the design does not have. A table of links is a
 * page telling you where else to go; a segmented control is the place you
 * already are. The design chose the second, and the sentences it drops were
 * never on the screen it was drawn for.
 *
 * NOT `NavItem`s and not in `NAV_GROUPS`: a monitoring tab is not a rail
 * destination (note 24 — the rail is seventeen items and "a monitoring tab is
 * not a destination", prototype line 2207). `Monitoring` itself is the rail
 * item; these are what it opens onto.
 *
 * The labels are the prototype's, not the page titles: `.seg button` is
 * 11px mono at .08em tracking and eight of them share one row, so "Infra"
 * fits where "Infrastructure" wraps the control onto a second line.
 */
export interface SubNavItem {
  label: string
  href: string
  /** Other paths this tab is lit on: pages reached from it that are not tabs themselves. */
  also?: readonly string[]
}

/**
 * `P.usage`'s three tabs — `seg: ['Usage','Menu item costs','Vendor prices']`.
 *
 * The prototype's `seg` navigates NOWHERE. It is a display-only control, which
 * is why `P.usage.desk()` stacks all three views onto one page and comments
 * that "a tab label with nothing behind it is the same broken promise as a
 * shortcut that opens nothing".
 *
 * Ours are three real routes, and two of them were already built before this
 * page was: menu item costs is `/dashboard/menu-profit`, and vendor prices —
 * "the same item, every vendor that sells it" — is the vendor page's basket.
 * So the product-usage page declines to rebuild either (see its client) and
 * carries this instead. The promise the labels make is kept by going there,
 * rather than by computing the same figures a second time under a heading.
 */
export const USAGE_TABS: readonly SubNavItem[] = [
  { label: "Usage", href: "/dashboard/operations/product-usage" },
  { label: "Menu item costs", href: "/dashboard/menu-profit" },
  { label: "Vendor prices", href: "/dashboard/operations/vendors" },
] as const

/** Store checks — five tabs over one feature. See `src/lib/checks/`. */
export const CHECKS_TABS: readonly SubNavItem[] = [
  { label: "Today", href: "/dashboard/checks" },
  { label: "History", href: "/dashboard/checks/history", also: ["/dashboard/checks/task"] },
  { label: "Checks report", href: "/dashboard/checks/report" },
  { label: "Checklists", href: "/dashboard/checks/checklists" },
  { label: "Crew & PINs", href: "/dashboard/checks/crew" },
  { label: "Links & email", href: "/dashboard/checks/posters" },
] as const

/**
 * Inventory has no sub-nav (layout C, owner-picked 2026-12-17).
 * `/dashboard/count` is a card per store, each opening that store's screen,
 * `/dashboard/count/store/<id>`, whose tabs are How it adds up, To order and
 * Past weeks.
 *
 * Pages that hang off the section and are not on the list: the inventory
 * itself (`/dashboard/count/walk`), "Sizes and list" (`/dashboard/count/setup`),
 * one item's page, and every past inventory (`PAST_COUNTS_HREF`). They carry
 * one way back, `INVENTORY_TABS`.
 *
 * The screens before it (This week, To order, Waste, Bought vs sold, Not
 * accounted for) and the tabs before those forward to a store's screen, or
 * the home without a store (`src/proxy.ts`).
 */
/** Every past inventory, open and finished, and each one line by line. Reached from Inventory's home. */
export const PAST_COUNTS_HREF = "/dashboard/operations/inventory/counts"

/** The way back to Inventory's home, for the pages that hang off the section. One link, not a tab bar. */
export const INVENTORY_BACK: SubNavItem = { label: "‹ Inventory", href: "/dashboard/count" }

/** Invoices — the worklist, the full list, and what the prices did. */
export const INVOICES_TABS: readonly SubNavItem[] = [
  { label: "This week", href: "/dashboard/invoices" },
  { label: "All invoices", href: "/dashboard/invoices/all" },
  { label: "Price changes", href: "/dashboard/invoices/prices" },
] as const

/** Shop — the chrisneddys.com merch desk. See `src/lib/shop/`. */
export const SHOP_TABS: readonly SubNavItem[] = [
  { label: "Today", href: "/dashboard/shop" },
  { label: "Orders", href: "/dashboard/shop/orders" },
  { label: "Products", href: "/dashboard/shop/products" },
  { label: "Customers", href: "/dashboard/shop/customers" },
  { label: "Settings", href: "/dashboard/shop/settings" },
] as const

export const MONITORING_TABS: readonly SubNavItem[] = [
  { label: "Summary", href: "/dashboard/admin/monitoring" },
  { label: "Usage", href: "/dashboard/admin/monitoring/usage" },
  { label: "Infra", href: "/dashboard/admin/monitoring/infrastructure" },
  { label: "People", href: "/dashboard/admin/monitoring/people" },
  { label: "Costs", href: "/dashboard/admin/monitoring/costs" },
  { label: "Model", href: "/dashboard/admin/monitoring/ml" },
  { label: "Ingredients", href: "/dashboard/admin/monitoring/ingredient-audit" },
  { label: "Activity", href: "/dashboard/admin/monitoring/activity" },
  { label: "Cache", href: "/dashboard/admin/monitoring/cache" },
  { label: "Agents", href: "/dashboard/admin/monitoring/agents" },
] as const

/**
 * The same eight on the phone, DERIVED rather than typed out again.
 *
 * The phone monitoring pages had no sub-navigation at all: seven of the eight
 * were reachable only by typing the URL, which
 * `e2e/mobile/reachability.spec.ts` reports as seven orphans behind one
 * missing bar. The desk has carried this control since the monitoring rebuild.
 *
 * Derived because two hand-written lists of the same eight labels in the same
 * order is a drift waiting to happen — rename a tab on the desk and the phone
 * keeps the old word. `src/proxy.ts` makes exactly this substitution when it
 * sends a phone off `/dashboard/admin/monitoring`, so the mapping is the
 * product's own rather than this file's invention.
 */
/**
 * The prototype's `VIEWS`, which is where most of this product's navigation
 * actually lives — and which we had built almost none of.
 *
 * `GROUPS` (the rail) holds sixteen destinations and ours matches it exactly.
 * Everything else the design draws is reached through a `.seg` bar on its
 * PARENT: "Pages that absorbed another page keep it as a view." So Needs you
 * is a view of Alerts, Product mix a view of Menu, Prices a view of
 * Ingredients, Packaging a view of Vendors, and Start a count a view of
 * Inventory.
 *
 * Without those bars the pages exist and nothing reaches them.
 * `e2e/desktop/reachability.spec.ts` counted nine such pages on the desk and
 * `e2e/mobile/reachability.spec.ts` nine on the phone, and every one of them
 * is a `VIEWS` entry we had not drawn. They are not missing pages; they are a
 * missing navigation.
 *
 * Ours are LINKS rather than the prototype's `data-view` buttons, for the
 * reason `SubNav` gives: our views are real routes, and a route you cannot
 * bookmark or open in a second tab is not a route.
 */
export const ALERT_TABS: readonly SubNavItem[] = [
  { label: "Now", href: "/dashboard/alerts" },
  { label: "Week ahead", href: "/dashboard/decisions" },
] as const

export const INGREDIENT_TABS: readonly SubNavItem[] = [
  { label: "Catalogue", href: "/dashboard/ingredients" },
  { label: "Ingredient prices", href: "/dashboard/ingredients/prices" },
] as const

export const VENDOR_TABS: readonly SubNavItem[] = [
  { label: "Vendors", href: "/dashboard/operations/vendors" },
  { label: "Packaging", href: "/dashboard/operations/packaging" },
] as const

/**
 * The past-inventory pages under `/dashboard/operations/inventory/` carry
 * Inventory's way back. They used to carry "On hand · Counts · Start a count",
 * a second family with a second way to start one; "Stock on hand" now
 * redirects to Inventory and "Start a count" to the inventory walk
 * (`src/proxy.ts`).
 */
export const INVENTORY_TABS: readonly SubNavItem[] = [INVENTORY_BACK]

/**
 * The Menu family's four views.
 *
 * Every label here is its destination's own name, shortened by dropping the
 * word "Menu" that the section already supplies: "Menu profit" → Profit,
 * "Product mix" → Mix, "Menu catalog" → Catalog.
 *
 * "Catalog" used to read "Items", which was not a shortening of anything — it
 * was a different noun for the same page. The Overview beneath this bar offers
 * a card titled "Catalog" pointing at the same route, and the route's own
 * `PageHead` says "Menu catalog", so one screen carried the tab, the card and
 * the heading calling one page three things, and clicking "Open catalog"
 * landed a reader on a page whose current tab had renamed itself.
 */
export const MENU_TABS: readonly SubNavItem[] = [
  { label: "Overview", href: "/dashboard/menu" },
  { label: "Items", href: "/dashboard/menu/items" },
  { label: "Catalog", href: "/dashboard/menu/catalog" },
  { label: "Add-ons", href: "/dashboard/menu/add-ons" },
  { label: "Profit", href: "/dashboard/menu-profit" },
  { label: "Mix", href: "/dashboard/product-mix" },
] as const

/**
 * The Menu hub's three destination cards read their name and their href from
 * here, so a card cannot point somewhere the tab bar does not go, or call it
 * something the tab bar does not call it.
 *
 * `menu-hub.ts` used to hold its own copies with a docblock claiming they were
 * "derived from nav.ts's own destinations rather than hardcoded here, so a
 * renamed route cannot leave this page pointing at a page that moved" — while
 * the hrefs directly under it were string literals. A comment asserting the
 * exact safety property the code did not have.
 */
export function menuTab(label: "Catalog" | "Profit" | "Mix"): SubNavItem {
  const found = MENU_TABS.find((t) => t.label === label)
  // Unreachable while the array above holds all three; typed as a total
  // function so callers do not each invent a fallback destination.
  if (!found) throw new Error(`MENU_TABS has no "${label}" tab`)
  return found
}

/** The same five bars on the phone. Derived, for the reason below. */
// Through `phoneHref`, not a string swap: a tab whose page is desk-only
// (Menu › Items) keeps its desk href rather than pointing at an `/m` route
// that does not exist.
const toPhone = (items: readonly SubNavItem[]): readonly SubNavItem[] =>
  items.map((t) => ({ label: t.label, href: phoneHref(t.href), ...(t.also ? { also: t.also.map(phoneHref) } : {}) }))

export const PHONE_ALERT_TABS = toPhone(ALERT_TABS)
export const PHONE_INGREDIENT_TABS = toPhone(INGREDIENT_TABS)
export const PHONE_VENDOR_TABS = toPhone(VENDOR_TABS)
export const PHONE_INVENTORY_TABS = toPhone(INVENTORY_TABS)
export const PHONE_MENU_TABS = toPhone(MENU_TABS)

/**
 * The same three on the phone. `/m/operations/product-usage` had NO
 * sub-navigation at all while the desk has carried `USAGE_TABS` since the page
 * was built — so the promise those labels make ("menu item costs and vendor
 * prices are over there") was kept on one surface and dropped on the other,
 * and the phone's Product usage was a page with no way out but the back
 * button. All three destinations have a phone route.
 */
export const PHONE_USAGE_TABS = toPhone(USAGE_TABS)

/**
 * `VIEWS`'s "One store" tab, which cannot be a constant.
 *
 * The prototype's own note says why: "A per-store page is the store switcher's
 * destination, not a rail item: pick a store, then pick whether you want the
 * group or that store." So the tab's href carries the SELECTED store, and
 * until one is selected there is nothing for it to point at — it is absent
 * rather than dead, which is the same call `Table` makes about a row with no
 * destination.
 *
 * `store` is dropped from the carried query on both tabs and for opposite
 * reasons: on the group link because "All stores" that is filtered to one is
 * not all stores, and on the per-store link because the id is in the path and
 * two sources for one fact is how they come to disagree. Everything else —
 * the range, the comparison — travels, because the tab is a change of view
 * and not a change of window.
 */
export function storeViewTabs(
  base: string,
  storeId: string | null,
  search: string,
  extra: readonly SubNavItem[] = [],
  /*
   * What the GROUP tab is called, when "All stores" is not what the design
   * calls it. Three of the four store-view bars read "All stores" in the
   * prototype and one does not: `VIEWS.cogs` opens `['cost', 'Cost', 'cogs']`,
   * because that bar's other tab is "Theoretical vs actual" and the pair is a
   * choice between two ways of costing, not between two scopes. Ours said
   * "All stores" on it, which reads as a scope toggle next to a tab that is
   * not one.
   */
  groupLabel = "All stores",
): readonly SubNavItem[] {
  const params = new URLSearchParams(search)
  params.delete("store")
  const qs = params.toString()
  const q = qs ? `?${qs}` : ""
  return [
    { label: groupLabel, href: `${base}${q}` },
    ...extra.map((e) => ({ label: e.label, href: `${e.href}${q}` })),
    ...(storeId ? [{ label: "One store", href: `${base}/${storeId}${q}` }] : []),
  ]
}

/**
 * `VIEWS.stores` — "All stores | Store file | New store", which neither
 * surface drew.
 *
 * Not `storeViewTabs`: that helper's shape is group-then-extras-then-"One
 * store", and this bar puts the per-store tab in the MIDDLE and calls it
 * something else. The design's order is the sequence you use it in — see all
 * of them, open the one you picked, or add another.
 *
 * "Store file" is absent until a store is picked, for `storeViewTabs`' reason:
 * a tab whose destination does not exist yet is a chevron to nowhere. Nothing
 * is carried in the query — `P.stores` is `nodate`, so there is no window to
 * keep, and `?store=` is the selection the middle tab already spells out in
 * its path.
 */
export function storesViewTabs(base: string, storeId: string | null): readonly SubNavItem[] {
  return [
    { label: "All stores", href: base },
    ...(storeId ? [{ label: "Store file", href: `${base}/${storeId}` }] : []),
    { label: "New store", href: `${base}/new` },
  ]
}

export const PHONE_MONITORING_TABS: readonly SubNavItem[] = MONITORING_TABS.map(
  (t) => ({
    label: t.label,
    href: t.href.replace("/dashboard/admin/monitoring", "/m/monitoring"),
  }),
)
