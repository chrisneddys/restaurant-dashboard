/**
 * The phone's four tabs, the CNE AI key beside them, and which one is lit on
 * every route.
 *
 * ## Four words and a key (owner, 2026-12-20)
 *
 * The approved bar is a floating pill: Today, Inventory, Invoices and More,
 * each an icon over its word, and at the right the "CNE AI" key. Ask is no
 * longer a word tab — the key is how a reader reaches it, and on the Ask page
 * the same key closes it again. So `PHONE_TABS` holds four destinations and
 * Ask lives beside them as `PHONE_ASK_HREF`; `activePhoneTab` still answers
 * `"ask"` for an Ask route, so no tab is lit there. `MTabs` decides ask
 * mode with `isPhoneAskPath`, which is the narrower question: `/m/chat` (a
 * redirect shim) belongs to Ask but does not fold the bar.
 *
 * ## Why a table and not a prefix rule
 *
 * Every prototype page declares `tab: '<k>'` on itself, and the assignment is
 * NOT derivable from the URL. Three routes under `/dashboard/operations`
 * light three different tabs:
 *
 *     /operations                    -> more
 *     /operations/inventory          -> count
 *     /operations/vendors            -> invoices
 *
 * and Analytics, P&L, COGS, Labor and Product mix all light TODAY even though
 * none of them is the overview. "Today" is the tab for reading the business,
 * not for one page. A prefix-per-tab rule cannot express that, so this is the
 * design's own table, transcribed, with the deepest prefix winning.
 */

/** The four word tabs. Ask is not one of them; see `PhoneDestination`. */
export type PhoneTabId = "today" | "count" | "invoices" | "more"

/** Where a route belongs: one of the tabs, or Ask (the key). */
export type PhoneDestination = PhoneTabId | "ask"

export interface PhoneTab {
  id: PhoneTabId
  label: string
  href: string
  /** Which of the bar's four glyphs `MTabs` draws over the word. */
  icon: "grid" | "box" | "doc" | "more"
}

export const PHONE_TABS: readonly PhoneTab[] = [
  { id: "today", label: "Today", href: "/m", icon: "grid" },
  { id: "count", label: "Inventory", href: "/m/count", icon: "box" },
  { id: "invoices", label: "Invoices", href: "/m/invoices", icon: "doc" },
  { id: "more", label: "More", href: "/m/more", icon: "more" },
] as const

/** The phone Ask page: where the CNE AI key goes from every other page. */
export const PHONE_ASK_HREF = "/m/ask"

/** Where the key returns to when Ask was opened with no page behind it. */
export const PHONE_HOME_HREF = "/m"

/**
 * Whether the bar is in ask mode: the phone Ask page and everything under it
 * (a thread is `/m/ask/<id>`). Only the phone route — a desk path never is,
 * so the desk's narrow-width bar (`.ct-deskbar`) always shows its tabs.
 */
export function isPhoneAskPath(pathname: string): boolean {
  return pathname === PHONE_ASK_HREF || pathname.startsWith(`${PHONE_ASK_HREF}/`)
}

/**
 * Every route this phone has, against the tab the prototype lights on it.
 *
 * Order is irrelevant — `activePhoneTab` takes the LONGEST match — so these
 * are grouped by tab to read as the design's own list rather than as a router.
 * A route absent from here falls to `today`, which is what the prototype does
 * for its two doors (`forbidden` and `notfound` both declare `tab: 'today'`).
 */
const TAB_OF: readonly (readonly [string, PhoneDestination])[] = [
  // today — the overview and everything that reads the business
  ["/m", "today"],
  ["/m/alerts", "today"],
  ["/m/decisions", "today"],
  ["/m/orders", "today"],
  ["/m/analytics", "today"],
  ["/m/pnl", "today"],
  ["/m/cogs", "today"],
  ["/m/labor", "today"],
  ["/m/menu-profit", "today"],
  ["/m/product-mix", "today"],

  // ask — not a tab any more, but still a destination: the CNE AI key's
  ["/m/ask", "ask"],
  // The editorial chat is the same job on an older surface, and until it is
  // rebuilt a reader who lands there should see which tab they are on.
  ["/m/chat", "ask"],

  // count — the three inventory routes, and nothing else
  ["/m/operations/inventory", "count"],
  ["/m/count", "count"],

  // invoices — money coming IN as paperwork: bills, what they bought, who sold it
  ["/m/invoices", "invoices"],
  ["/m/ingredients", "invoices"],
  ["/m/operations/vendors", "invoices"],

  // more — the catalogue, the admin surfaces, and the More sheet itself
  ["/m/more", "more"],
  ["/m/menu", "more"],
  ["/m/recipes", "more"],
  ["/m/operations", "more"],
  ["/m/operations/packaging", "more"],
  ["/m/operations/product-usage", "more"],
  ["/m/stores", "more"],
  ["/m/settings", "more"],
  ["/m/monitoring", "more"],
  ["/m/developer", "more"],
] as const

/**
 * Which tab is lit, by deepest matching prefix.
 *
 * A destination stays lit for its children, for `nav.ts`' reason: the route IS
 * the hierarchy, so `/m/invoices/I28517` is still Invoices. Deepest-wins is
 * what lets `/m/operations/inventory` be Count while `/m/operations` above it
 * is More.
 */
export function activePhoneTab(pathname: string): PhoneDestination {
  let best: PhoneDestination = "today"
  let bestLength = -1
  for (const [prefix, tab] of TAB_OF) {
    if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue
    if (prefix.length <= bestLength) continue
    best = tab
    bestLength = prefix.length
  }
  return best
}
