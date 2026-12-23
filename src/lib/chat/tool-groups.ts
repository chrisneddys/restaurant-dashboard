import type { ChatToolName } from "./tools"

/**
 * Which tools a question can reach, decided by the page it was asked from.
 *
 * ## Why this exists
 *
 * Every turn used to carry all 58 tool schemas — measured at 21.9k input
 * tokens before the model had read the question — and `CHAT_ROUTING_MODEL` is
 * a reasoning model, so it planned across that whole menu on every question.
 * That is the largest single contributor to the 15–19s turn.
 *
 * The context sentence above the composer already knows the reader is looking
 * at P&L. It was prepended to the question as PROSE and nothing acted on it.
 * This module is the other half: the same context, read as a key, deciding
 * which schemas are worth sending.
 *
 * ## What this is not
 *
 * It is not a permission boundary. `chatTools` is still handed to `streamText`
 * whole, so every tool keeps its schema, its owner-scope wrapper and its
 * `execute`; `activeTools` only narrows what is OFFERED for a given turn.
 * Auth lives in the tools, exactly where it did.
 *
 * A page whose id is not in `NAV_TOOL_GROUPS` resolves to `null`, and `null`
 * means "send everything" — the behaviour before this file existed. Every
 * failure mode here degrades to slow, never to wrong.
 */

/** The ones that belong to every turn regardless of subject. */
const ALWAYS: readonly ChatToolName[] = [
  // How the answer becomes UI. A turn that cannot file its return renders
  // as loose prose, so this is never narrowed away.
  "fileReturn",
  // Cheap meta the model uses to resolve "which store" and "what exists"
  // before committing to a domain call.
  "listStores",
  "describeSchema",
  // The fallback for questions no dedicated lookup answers. On every turn so
  // a page that narrowed the menu can still answer "how many orders asked
  // for no onions"; its schema is small and its catalogue lives behind
  // describeSchema("explore").
  "queryData",
  // A bare name or number can be typed on any page.
  "findRecord",
]

/**
 * Domain groups, named for the department a reader would say they were in.
 *
 * A tool may appear in more than one group on purpose: `getCogsByItem` is a
 * COGS question on the COGS page and a recipe question on Recipes, and the
 * cost of listing it twice is one schema in one turn.
 */
export const TOOL_GROUPS = {
  sales: [
    "getDailySales",
    "getHourlyTrend",
    "compareSales",
    "getPlatformBreakdown",
    "getStoreBreakdown",
    "getChannelMix",
    "getRefunds",
  ],
  pnl: [
    "getPnlSummary",
    "searchPnlHistory",
    "getOperationalCosts",
    "getFoodCostForecast",
    "getCashPositionForecast",
  ],
  costs: [
    "getCogsByItem",
    "getIngredientPrices",
    "searchCanonicalIngredients",
    "getIngredientPrice",
    "getIngredientPriceHistory",
    "compareVendorPrices",
    "listRecipesByIngredient",
    "listIngredientGaps",
  ],
  invoices: [
    "listInvoices",
    "searchInvoices",
    "sumInvoiceLines",
    "getTopInvoices",
    "getInvoiceSpend",
    "getItemSpend",
    "getInvoiceById",
  ],
  menu: [
    "getMenuPrices",
    "searchMenuItems",
    "getMenuItemDetails",
    "getTopMenuItems",
    "getMenuMargin",
    "getMenuEngineering",
  ],
  recipes: [
    "searchRecipes",
    "getRecipeByName",
    "getRecipeById",
    "rankRecipes",
    "listRecipesByCategory",
    "getMenuMargin",
    "getCogsByItem",
  ],
  elasticity: ["getMenuItemElasticity", "simulatePriceChange"],
  inventory: [
    "getInventoryStatus",
    "getInventoryCoverage",
    "listStockCounts",
    "getRecentInventoryAdjustments",
    "getWasteRootCauses",
    "getCountAndWaste",
  ],
  vendors: ["listVendorLeadTimes", "getVendorReliability", "compareVendorPrices"],
  orders: ["getOrderById", "listOrdersByDay", "getOrderItemFrequency"],
  labor: ["getLaborActuals", "getLaborStaffingForecast", "getOperationalCosts", "getCrewAndSchedule", "getPerson"],
  /** The store cleaning checks and what the crew flagged on them. */
  checks: ["getCleaningChecks", "getPerson"],
  anomalies: ["getOpenAnomalies", "getAlerts", "getLostSales"],
  /**
   * Guest ratings. Its own group rather than a member of `sales`, because
   * "what are people saying about us" is a different question from "what did
   * we sell", and folding it into sales would put a review reader in every
   * revenue turn.
   */
  ratings: ["getRatings"],
  /** Weather and nearby events: "was it raining Saturday", "what's this weekend look like". */
  signals: ["getWeatherAndEvents"],
  /** The merch shop on the website. Not food sales, so not in `sales`. */
  shop: ["getShopOrders"],
  /** What the owner typed into each store's settings: rates, rent, stage. */
  settings: ["getStoreSettings"],
  /**
   * The 13 ML tools. Deliberately NOT unioned into every page: a question
   * about last week does not need the forecast menu, and this group is the
   * single largest. Phase 4 ("prediction, unprompted") is what routes a
   * forward-looking question here without the reader naming a tool.
   */
  forecasts: [
    "getRevenueForecast",
    "getMenuItemForecast",
    "getFoodCostForecast",
    "getLaborStaffingForecast",
    "getCashPositionForecast",
    "getLostSales",
    "getPromoRoi",
    "getLaunchTrajectory",
    "getChannelMix",
    "getMenuEngineering",
    "getVendorReliability",
    "getWasteRootCauses",
    "getForecastQuality",
  ],
} as const satisfies Record<string, readonly ChatToolName[]>

export type ToolGroupName = keyof typeof TOOL_GROUPS

/**
 * Nav id → the groups that page's questions actually reach.
 *
 * Unions rather than single groups, because the questions a reader asks on a
 * page cross departments the moment they are interesting: "is DoorDash eating
 * my margin?" is asked on Analytics and needs platform sales AND recipes.
 * That is risk #1 in the proposal, and a union is the mitigation.
 *
 * Keys are `NavId` values from `src/lib/counter/nav.ts`. They are ids, not
 * labels, so renaming "P&L" in the rail does not silently unroute it.
 */
export const NAV_TOOL_GROUPS: Record<string, readonly ToolGroupName[]> = {
  overview: ["sales", "anomalies", "pnl", "ratings", "signals"],
  analytics: ["sales", "orders", "menu", "ratings"],
  pnl: ["pnl", "costs", "invoices"],
  cogs: ["costs", "recipes", "invoices"],
  labor: ["labor", "pnl"],
  checks: ["checks", "labor"],
  menu: ["menu", "recipes", "elasticity", "ratings"],
  recipes: ["recipes", "costs", "menu"],
  invoices: ["invoices", "costs", "vendors"],
  inventory: ["inventory", "costs", "vendors"],
  count: ["inventory", "costs"],
  ingredients: ["costs", "vendors", "inventory"],
  vendors: ["vendors", "invoices", "costs"],
  orders: ["orders", "sales"],
  "needs-you": ["anomalies", "sales", "forecasts", "ratings"],
  stores: ["sales", "pnl", "settings"],
  shop: ["shop"],
}

/**
 * One line per group, for the classifier's prompt.
 *
 * Measured need, not decoration: given bare names the nano model has to guess
 * what "sales" or "costs" contains, and it guessed wrong on exactly the
 * question the proposal names as risk #1 — "is DoorDash eating my margin?"
 * routed to pnl+costs, leaving `getPlatformBreakdown` (in `sales`) out of the
 * turn. These lines name the figures each group can actually reach, so the
 * choice is a lookup rather than an inference about our vocabulary.
 */
export const GROUP_HINTS: Record<ToolGroupName, string> = {
  sales: "net sales by day/hour, per delivery platform (DoorDash, UberEats, Grubhub) or per store, channel mix, refunds",
  pnl: "the P&L itself — revenue vs plan, food cost %, prime cost, operating costs, cash position",
  costs: "COGS and ingredient prices — what an ingredient costs, price history, vendor price comparison",
  invoices: "supplier invoices and spend — what we bought, from whom, for how much",
  menu: "menu items and their prices, best sellers, item margin, menu engineering",
  recipes: "recipes and what a plate is made of, recipe cost, margin ranking by recipe",
  elasticity: "price what-ifs — what happens to demand and profit if a price changes",
  inventory: "on-hand stock, counts, coverage, waste and shrink, the weekly count & waste report (missing dollars)",
  vendors: "vendor reliability and delivery lead times",
  orders: "individual orders and order-level drilldown",
  labor: "labour hours and cost actually worked, labour %, overtime, cost by role, clock-in/out problems, future staffing, the crew list and who is on the schedule, anything about one named person",
  checks: "store cleaning checks (morning, Transition, evening) — on time, late, missed, items the crew flagged",
  anomalies:
    "open alerts and the alert inbox, things that need attention, price/labour/quantity warnings, lost sales",
  ratings:
    "guest star ratings and review TEXT from the delivery platforms -- what customers said, complaints, what a bad review mentioned",
  signals: "weather (past days and the next two weeks) and nearby events: games, concerts, festivals, attendance",
  shop: "the merch shop on the website: merch sales, shop orders to ship, product stock",
  settings: "store settings the owner typed in: commission % per platform, payroll tax, rent and fixed costs, store stage",
  forecasts: "anything FORWARD-LOOKING — what will happen next week/Saturday, predicted revenue, demand, promos",
}

/**
 * The words that name a department outright, whatever page they are typed on.
 *
 * A page's groups are a guess about what its readers ask, and it was used as
 * the whole menu: on the Overview, "what's the latest invoice in Glendale"
 * was sent without one invoice lookup, so the model had to improvise with
 * `queryData`. A named department is now ADDED to the page's groups. It can
 * only widen a turn, never take a lookup away, and it costs no model call.
 */
const GROUP_WORDS: ReadonlyArray<readonly [ToolGroupName, RegExp]> = [
  ["invoices", /\b(invoices?|bills?|vendors?|suppliers?|sysco|vitco|premier|boar'?s head|bought|buy(ing)?|purchas\w*|spen[dt]\b|spending|pay(ing)? for|paid|ground beef)/i],
  ["vendors", /\b(vendors?|suppliers?|lead times?|cheapest)\b/i],
  ["sales", /\b(sales|sold|sell|selling|revenue|doordash|uber|grubhub|delivery|refunds?|busiest|busy)\b/i],
  ["orders", /\b(orders?|tickets?|modifiers?|extra|on the side)\b/i],
  ["pnl", /\b(p&l|profit\w*|kept|keep|margins?|rent|break.?even|commissions?)\b/i],
  ["labor", /\b(labou?r|hours|overtime|staff\w*|crew|shifts?|schedul\w*|clock\w*|working|worked|works|who('?s| is| was)? (on|closing|opening|in)\b|clos(ed|es|ing)|open(ed|s|ing)|late|clocked|written up|write.?ups?)\b/i],
  ["inventory", /\b(inventory|stock|on hand|counts?|counted|(re)?order (today|soon|now|more)|(need|have|should|want) to (re)?order|what (do|should) (i|we) (re)?order|reorder|run(ning)? (out|low)|ran out|waste\w*|thr(ow|own|ew)( \w+)? (out|away)|missing|short on|left)\b/i],
  ["costs", /\b(costs?|food cost|cogs|ingredients?|prices?|go(ne|ing)? up|went up|pay(ing)? for|lettuce|tomato(es)?|cheese|beef|pattys?|patties|bread|rolls?|buns?|onions?)\b/i],
  ["recipes", /\b(recipes?|to make|made (of|with)|burgers?|sliders?|patties)\b/i],
  ["menu", /\b(menu|items?|top sellers?|best.?sell\w*|sells? (the )?best|burgers?|sliders?|shakes?|fries)\b/i],
  ["checks", /\b(checks?|checklists?|cleaning|cleaned|flagged|clos(ed|ing)|opening)\b/i],
  ["ratings", /\b(reviews?|ratings?|stars?|complain\w*|customers?|guests?)\b/i],
  ["signals", /\b(weather|rain\w*|hot|cold|events?|games?|concerts?)\b/i],
  ["shop", /\b(merch\w*|shop|t-?shirts?|hats?|hoodies?)\b/i],
  ["forecasts", /\b(forecast\w*|predict\w*|tonight|tomorrow|(this |the )?weekend|will\b.*\bbe|going to be|next (week|month|weekend|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i],
  ["anomalies", /\b(alerts?|wrong|weird|attention|needs? me)\b/i],
]

/** The departments a question names in so many words. */
export function groupsNamedIn(text: string): ToolGroupName[] {
  return GROUP_WORDS.filter(([, words]) => words.test(text)).map(([group]) => group)
}

/** Every tool name in every group, deduped — used to assert the map is total. */
export function toolsInGroups(groups: readonly ToolGroupName[]): ChatToolName[] {
  const seen = new Set<ChatToolName>(ALWAYS)
  for (const g of groups) for (const t of TOOL_GROUPS[g]) seen.add(t)
  return [...seen]
}

/**
 * The active set for a turn, or `null` for "all of them".
 *
 * `null` is returned for a page with no mapping (Settings, Monitoring), for
 * Ask itself when the reader arrived with no subject, and for a question that
 * names no department at all. In each case the page is no evidence of what is
 * being asked, so the classifier reads the question; until it does, the honest
 * answer is the full menu rather than a guessed department.
 */
export function activeToolsForPage(pageId: string | null, question = ""): ChatToolName[] | null {
  if (!pageId) return null
  const groups = NAV_TOOL_GROUPS[pageId]
  if (!groups || groups.length === 0) return null
  const named = groupsNamedIn(question)
  if (question.trim() && named.length === 0) return null
  return toolsInGroups([...groups, ...named])
}
