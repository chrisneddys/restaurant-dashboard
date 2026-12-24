import type { NavId } from "@/lib/counter/nav"

/**
 * One plain line on what each page holds, as the phone's More prints it. Beside
 * `nav.ts`, not in it: the menu loads on every screen and only More reads these.
 */
export const NAV_DETAIL: Record<NavId, string> = {
  overview: "How every store is doing",
  ask: "Questions, answered from your records",
  "needs-you": "What needs a look, and since when",
  checks: "Today, messages, history, checklists, crew and PINs",
  shop: "Merch orders, products, pickup",
  decisions: "What to decide for the next seven days",
  orders: "Every order, by where it came from",
  analytics: "Sales by app, hour and day",
  pnl: "What came in, what went out, what was kept",
  cogs: "What the food in sold dishes cost",
  labor: "Hours, cost and share of sales",
  menu: "Every dish and what it earns",
  recipes: "What each dish is made of",
  screens: "TV menu boards, playlists, images",
  invoices: "What to check, and what prices did",
  count: "What you have, what to order, waste",
  ingredients: "What you buy and what it costs",
  vendors: "Who sells it, and for how much",
  stores: "Rent, app fees, food cost targets",
  settings: "Your account, notifications, sign-ins",
  monitoring: "Whether everything is running",
  developer: "Connections, keys, new computer",
  people: "Who can sign in, and invites",
}
