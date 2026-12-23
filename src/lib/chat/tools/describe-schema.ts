// Phase 2 — Grounding: a meta-tool the model can call to self-discover what
// chat tools and data domains exist. Avoids the "I don't have access to that"
// false-negative when the system prompt happens to omit a tool.
//
// The catalog is hand-curated (rather than introspected from `chatTools`)
// because the model needs domain context, not just tool names — knowing
// `getCashPositionForecast` exists is useless without knowing it answers
// 14-day cash-flow questions and reads from the revenue-forecast pipeline.

import { z } from "zod"
import type { ChatTool } from "./types"
import { datasetCatalog } from "./query-data"

const params = z
  .object({
    domain: z
      .enum([
        "all",
        "stores",
        "sales",
        "orders",
        "menu",
        "recipes",
        "ingredients",
        "invoices",
        "cogs",
        "pnl",
        "labor",
        "inventory",
        "vendors",
        "forecasts",
        "anomalies",
        "elasticity",
        "ratings",
        "crew",
        "signals",
        "shop",
        "settings",
        "explore",
      ])
      .optional()
      .default("all")
      .describe("Restrict the catalog to one domain. 'all' returns everything."),
  })
  .strict()

type SchemaDomain = {
  domain: string
  summary: string
  tools: { name: string; useFor: string }[]
  notes?: string
}

const CATALOG: SchemaDomain[] = [
  {
    domain: "stores",
    summary: "Owner-scoped store directory. Always call listStores first to resolve names → ids.",
    tools: [{ name: "listStores", useFor: "name → id resolution; multi-store rollups" }],
  },
  {
    domain: "sales",
    summary: "Aggregated revenue from Otter daily/hourly summaries. Sums first-party + third-party.",
    tools: [
      { name: "getDailySales", useFor: "gross/net/fees/tax/tips/count by day, platform, or paymentMethod" },
      { name: "getHourlyTrend", useFor: "intraday trend by hour-of-day" },
      { name: "compareSales", useFor: "two-period A/B comparisons" },
      { name: "getPlatformBreakdown", useFor: "per-platform totals (DoorDash / UberEats / first-party)" },
      { name: "getStoreBreakdown", useFor: "side-by-side per-store totals" },
      { name: "getOperationalCosts", useFor: "fixed monthly costs (rent, salaried labor, towels, cleaning, other fixed-expense lines), commission rates and COGS target per store" },
      // Absent from this catalogue until 2026-09-19, while the prompt carried
      // a routing rule for it — so the one tool the model is sent here to
      // check for was the one it could not find. `tests/lib/chat/tools/
      // describe-schema.test.ts` now fails on any tool missing from here.
      { name: "getRefunds", useFor: "third-party refunds by platform over a date range" },
    ],
  },
  {
    domain: "orders",
    summary: "Order-level drilldown. Use sales tools for trend questions; orders tools for ticket-level questions.",
    tools: [
      { name: "getOrderById", useFor: "full detail for one order (line items, modifiers, totals)" },
      { name: "listOrdersByDay", useFor: "biggest tickets / orders over $X / orders by platform in a window" },
      { name: "getOrderItemFrequency", useFor: "how many distinct orders contained each item; basket-level signal" },
    ],
  },
  {
    domain: "menu",
    summary: "Menu items as Otter sees them — names, prices, categories.",
    tools: [
      { name: "getMenuPrices", useFor: "current sell prices" },
      { name: "searchMenuItems", useFor: "fuzzy text → menu item lookup (vector)" },
      { name: "getMenuItemDetails", useFor: "details for one item including category and history" },
      { name: "getTopMenuItems", useFor: "best-selling items by qty or revenue" },
    ],
  },
  {
    domain: "recipes",
    summary: "Owner-built recipes that map menu items to canonical ingredients with portions.",
    tools: [
      { name: "searchRecipes", useFor: "fuzzy text → recipe lookup (vector)" },
      { name: "getRecipeByName", useFor: "exact-name lookup" },
      { name: "getRecipeById", useFor: "lookup by id" },
      { name: "getMenuMargin", useFor: "per-item margin (price − recipe cost)" },
      { name: "rankRecipes", useFor: "top/bottom by margin or cost" },
      { name: "listRecipesByCategory", useFor: "browse by menu category" },
    ],
  },
  {
    domain: "ingredients",
    summary: "Canonical ingredient catalog (deduped across vendor SKUs).",
    tools: [
      { name: "getIngredientPrices", useFor: "current $/recipe-unit per ingredient" },
      { name: "searchCanonicalIngredients", useFor: "fuzzy text → canonical ingredient (vector)" },
      { name: "getIngredientPrice", useFor: "single ingredient current price" },
      { name: "getIngredientPriceHistory", useFor: "price-over-time (vendor switches, inflation)" },
      { name: "compareVendorPrices", useFor: "same ingredient across vendors" },
      { name: "listRecipesByIngredient", useFor: "which dishes use ingredient X" },
      { name: "listIngredientGaps", useFor: "ingredients used in recipes but missing canonical mapping" },
    ],
  },
  {
    domain: "invoices",
    summary: "Email-synced vendor invoices with line items.",
    tools: [
      { name: "listInvoices", useFor: "latest / most recent invoices, invoices in a period, what was on one" },
      { name: "searchInvoices", useFor: "fuzzy text → invoice line items (vector)" },
      { name: "getItemSpend", useFor: "total spent on one product or ingredient in a window" },
      { name: "sumInvoiceLines", useFor: "sum a hand-picked set of invoice lines" },
      { name: "getTopInvoices", useFor: "biggest invoices in a window" },
      { name: "getInvoiceSpend", useFor: "total spend by vendor / store / period" },
      { name: "getInvoiceById", useFor: "one invoice with all line items" },
    ],
  },
  {
    domain: "cogs",
    summary: "Daily costed-cogs rollup per menu item (uses recipe cost × sold qty).",
    tools: [{ name: "getCogsByItem", useFor: "per-item food cost over a window" }],
  },
  {
    domain: "pnl",
    summary: "Period P&L (revenue − COGS − labor − fixed). Live numbers come from getPnlSummary; historical narrative search from searchPnlHistory.",
    tools: [
      { name: "getPnlSummary", useFor: "current-period P&L by store and total" },
      { name: "searchPnlHistory", useFor: "vector search over weekly P&L narratives — 'when was margin last this bad?'" },
    ],
  },
  {
    domain: "labor",
    summary: "Labour actually worked, from Harri, and the store cleaning checks.",
    tools: [
      { name: "getLaborActuals", useFor: "hours worked vs scheduled, labour cost and % of Total Sales, sales per labour hour, overtime, cost by role, clock-in/out drift" },
      { name: "getCleaningChecks", useFor: "morning / Transition / evening cleaning checks: on time, late, missed, and items the crew flagged" },
    ],
  },
  {
    domain: "explore",
    summary:
      "Fallback when no lookup above fits: queryData counts, lists or groups raw rows. Never for sales, food cost, labour, commission or P&L totals.",
    tools: [{ name: "queryData", useFor: "counts, lists and groupings of raw rows from the datasets in notes" }],
    notes: datasetCatalog()
      .map((d) => `${d.dataset}${d.needsDateRange ? " (needs dateRange)" : ""}: ${d.about} Columns: ${d.columns}.`)
      .join(" | "),
  },
  {
    domain: "crew",
    summary: "Who works at each store and the published Harri schedule, including future days.",
    tools: [
      { name: "getCrewAndSchedule", useFor: "crew list per store; who is on which shift, position, start/end, scheduled hours, open slots" },
      { name: "getPerson", useFor: "one person: shifts, late or missed clock-ins, checks worked on, number of write-ups" },
      { name: "findRecord", useFor: "the invoice, vendor, item, person or order behind a name or number" },
    ],
    notes: "Names only (first name, last initial). No emails, phones or PINs exist in the result.",
  },
  {
    domain: "signals",
    summary: "Weather (past and ~14 days ahead) and nearby events per store and day — the forecasts' own inputs.",
    tools: [
      { name: "getWeatherAndEvents", useFor: "high/low °F, rain, conditions, wind; event counts, attendance, top events with venue" },
    ],
  },
  {
    domain: "shop",
    summary: "The merch shop on the website, read-only: sales, orders to ship, products and stock.",
    tools: [{ name: "getShopOrders", useFor: "merch sales by day, open orders, product stock" }],
  },
  {
    domain: "settings",
    summary: "Per-store settings the owner entered: commission rates, payroll tax, rent and fixed costs, lifecycle stage.",
    tools: [{ name: "getStoreSettings", useFor: "commission % by platform vs observed, payroll tax %, rent, fixed expenses, stage, COGS target" }],
  },
  {
    domain: "inventory",
    summary: "Physical inventory (on-hand, reorder status, counts, adjustments).",
    tools: [
      { name: "getInventoryStatus", useFor: "per-ingredient on-hand, days-of-cover, reorder status, lead time" },
      { name: "getInventoryCoverage", useFor: "what fraction of last-7d sales is mapped to costed recipes (caveat for food-cost answers)" },
      { name: "listStockCounts", useFor: "recent physical counts (status, when, line count)" },
      { name: "getRecentInventoryAdjustments", useFor: "logged theft / expiry / supplier-return / damage events" },
      { name: "getCountAndWaste", useFor: "the weekly Count & waste report: should-have vs counted, missing $ and extra $, waste log for the last 7 days" },
    ],
  },
  {
    domain: "vendors",
    summary: "Vendor lead times and reliability signals.",
    tools: [
      { name: "listVendorLeadTimes", useFor: "median delivery lead-days per vendor (raw cache)" },
      { name: "getVendorReliability", useFor: "composite 0-100 reliability score per vendor with lead-CV, price-volatility, monthly-CV" },
    ],
  },
  {
    domain: "forecasts",
    summary: "Forward-looking ML predictions from the nightly XGBoost pipeline. Read-only — chat never trains.",
    tools: [
      { name: "getRevenueForecast", useFor: "14-day daily revenue with p10/p50/p90 prediction intervals" },
      { name: "getMenuItemForecast", useFor: "per-item demand for the next 7-14 days" },
      { name: "getFoodCostForecast", useFor: "blended food cost % over the next 7-14 days (revenue × demand × recipe cost)" },
      { name: "getLaborStaffingForecast", useFor: "recommended staff per hour next 7-14 days (budgeted, NOT actuals)" },
      { name: "getCashPositionForecast", useFor: "14-day delta cash flow (inflow − payables − fixed). Returns delta, not absolute balance" },
      { name: "getLostSales", useFor: "86'd-item windows with estimated lost revenue" },
      { name: "getMenuEngineering", useFor: "Star/Plowhorse/Puzzle/Dog quadrant classifier" },
      { name: "getPromoRoi", useFor: "inferred-promo days with lift vs same-weekday baseline" },
      { name: "getLaunchTrajectory", useFor: "newly-launched menu items + 90-day projection (linear, no ramp)" },
      { name: "getChannelMix", useFor: "per-platform net-rate + shift simulation (X% migration what-if)" },
      { name: "getForecastQuality", useFor: "measured accuracy of the forecasts — WAPE/MAPE/bias, interval coverage, and the seasonal-naive baseline the model has to beat" },
    ],
    notes: "A store at lifecycleStage 'pre_open' is never forecast, and a 'warming_up' one gets a borrowed prior. Check the store's lifecycle stage before reporting a forecast as missing.",
  },
  {
    domain: "anomalies",
    summary: "Z-score deviation events and waste root-cause clustering.",
    tools: [
      { name: "getOpenAnomalies", useFor: "open z-score events (revenue, menu-item, ingredient, labor, refunds)" },
      { name: "getAlerts", useFor: "the whole alert inbox across all five detectors — anomalies, ingredient price deltas, labour variance, quantity spikes, new products — plus whether delivery is muted" },
      { name: "getWasteRootCauses", useFor: "(store, ingredient) waste-residual cluster labels (theft_or_unrecorded, expiry_driven, etc.)" },
    ],
  },
  {
    domain: "elasticity",
    summary: "Price elasticity per menu item — fitted nightly. Use to answer 'what if I raised the price?'.",
    tools: [
      { name: "getMenuItemElasticity", useFor: "list fitted curves per item with confidence (R², sample size, price-point count)" },
      { name: "simulatePriceChange", useFor: "what-if: predicted daily qty + revenue at a hypothetical new price" },
    ],
    notes: "Linear fit. Extrapolating beyond ±25% of meanPrice is directional only.",
  },
  {
    domain: "ratings",
    summary:
      "Guest star ratings and review text from the delivery platforms. The only source here for what a customer SAID, as opposed to what they bought.",
    tools: [
      { name: "getRatings", useFor: "view='summary' for count / mean / 1-5 distribution / per-platform and per-store split; view='reviews' for the review text itself, worst first, with the items each guest ordered" },
    ],
    notes: "Third-party platforms only — there is no first-party review feed. The sync is not guaranteed fresh; check latestReviewAt before calling a quiet window good news.",
  },
]

export const describeSchema: ChatTool<
  typeof params,
  { domains: SchemaDomain[]; totalToolCount: number }
> = {
  name: "describeSchema",
  description:
    "Meta-tool: returns the catalog of data domains and tools available in this chat. Call when the user asks 'what can you do?', 'what data do you have?', or 'how do you know X?' — or when you're unsure whether a tool exists for a question. Domains: stores, sales, orders, menu, recipes, ingredients, invoices, cogs, pnl, inventory, vendors, forecasts, anomalies, elasticity, ratings.",
  parameters: params,
  async execute(args, ctx) {
    const byDomain =
      args.domain === "all" || !args.domain
        ? CATALOG
        : CATALOG.filter((d) => d.domain === args.domain)

    /*
     * ONLY WHAT THIS TURN CAN CALL.
     *
     * The prompt sends the model here before it is allowed to refuse, so a
     * catalogue that answers "yes, getInvoiceSpend exists" on a turn whose
     * menu does not carry it is worse than no catalogue: the model then
     * reaches for a schema it was never given. `tool-groups.ts` narrows a
     * Labor-page turn to nine tools; this is the same narrowing, told
     * straight. A domain left with no reachable tool is dropped whole rather
     * than shown empty.
     */
    const active = ctx.activeTools ? new Set(ctx.activeTools) : null
    const domains = active
      ? byDomain
          .map((d) => ({ ...d, tools: d.tools.filter((t) => active.has(t.name)) }))
          .filter((d) => d.tools.length > 0)
      : byDomain

    const totalToolCount = domains.reduce((acc, d) => acc + d.tools.length, 0)
    return { domains, totalToolCount }
  },
}
