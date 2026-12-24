/** Plain-English verb phrases for each tool. Used by the thinking
 * indicator so the owner sees "Searching invoices…" instead of the raw
 * tool name. Keep these short, lowercase, ledger-voice.
 *
 * Three forms:
 * - `running`: shown live with an ellipsis ("Reading invoices…")
 * - `done`: shown when listing the single tool used ("Read invoices")
 * - `short`: noun-only fragment used when joining multiple tools into
 *   a "Read · invoices · sales" line — keeps the prefix from repeating. */
export const TOOL_LABELS: Record<
  string,
  { running: string; done: string; short: string }
> = {
  /*
   * Everything below was unlabelled until 2026-08-27, when Ask began
   * printing its "Read" row on three Counter surfaces and the row came
   * out as `GETPNLSUMMARY` and `GETINVENTORYCOVERAGE`. Ruling K-R2 makes
   * that row the product's whole argument — an answer names what it read
   * — so a raw camelCase identifier there names nothing to an owner.
   * 36 of the 58 registered tools were missing; these are they.
   */
  getPnlSummary: {
    running: "Pulling the P&L",
    done: "Read the P&L",
    short: "P&L",
  },
  searchPnlHistory: {
    running: "Searching past P&L weeks",
    done: "Searched P&L history",
    short: "P&L history",
  },
  getMenuMargin: {
    running: "Working out menu margin",
    done: "Read menu margin",
    short: "menu margin",
  },
  getMenuEngineering: {
    running: "Reading which items to push",
    done: "Read which items to push",
    short: "items to push",
  },
  rankRecipes: {
    running: "Ranking recipes",
    done: "Ranked recipes",
    short: "recipe ranking",
  },
  listRecipesByCategory: {
    running: "Listing recipes by category",
    done: "Listed recipes",
    short: "recipes",
  },
  listRecipesByIngredient: {
    running: "Finding recipes using it",
    done: "Found recipes",
    short: "recipes",
  },
  simulatePriceChange: {
    running: "Working out the price change",
    done: "Worked out a price change",
    short: "price change",
  },
  getMenuItemElasticity: {
    running: "Reading how prices change sales",
    done: "Read how prices change sales",
    short: "price and sales",
  },
  getRevenueForecast: {
    running: "Reading expected sales",
    done: "Read expected sales",
    short: "expected sales",
  },
  getMenuItemForecast: {
    running: "Reading what should sell",
    done: "Read what should sell",
    short: "expected items",
  },
  getFoodCostForecast: {
    running: "Reading expected food cost",
    done: "Read expected food cost",
    short: "expected food cost",
  },
  getLaborActuals: {
    running: "Reading labor hours and cost",
    done: "Read labor hours and cost",
    short: "labor",
  },
  getCleaningChecks: {
    running: "Reading the store checks",
    done: "Read the store checks",
    short: "store checks",
  },
  getCrewAndSchedule: {
    running: "Reading the crew and schedule",
    done: "Read the crew and schedule",
    short: "crew schedule",
  },
  getPerson: {
    running: "Reading this person's shifts and checks",
    done: "Read their shifts and checks",
    short: "person",
  },
  findRecord: {
    running: "Searching the dashboard",
    done: "Searched the dashboard",
    short: "search",
  },
  getCountAndWaste: {
    running: "Reading inventory and waste",
    done: "Read inventory and waste",
    short: "inventory and waste",
  },
  getWeatherAndEvents: {
    running: "Reading weather and nearby events",
    done: "Read weather and nearby events",
    short: "weather & events",
  },
  getShopOrders: {
    running: "Reading the merch shop",
    done: "Read the merch shop",
    short: "shop",
  },
  queryData: {
    running: "Searching your records",
    done: "Searched your records",
    short: "your records",
  },
  getStoreSettings: {
    running: "Reading store settings",
    done: "Read store settings",
    short: "store settings",
  },
  getLaborStaffingForecast: {
    running: "Reading how many people to schedule",
    done: "Read how many people to schedule",
    short: "staff needed",
  },
  getCashPositionForecast: {
    running: "Working out cash ahead",
    done: "Worked out cash ahead",
    short: "cash ahead",
  },
  getOpenAnomalies: {
    running: "Looking for unusual days",
    done: "Looked for unusual days",
    short: "unusual days",
  },
  getLostSales: {
    running: "Reading lost sales",
    done: "Read lost sales",
    short: "lost sales",
  },
  getPromoRoi: {
    running: "Reading what promos brought in",
    done: "Read what promos brought in",
    short: "promos",
  },
  getLaunchTrajectory: {
    running: "Reading how the new item sells",
    done: "Read how the new item sells",
    short: "new items",
  },
  getChannelMix: {
    running: "Splitting sales by app",
    done: "Read sales by app",
    short: "sales by app",
  },
  getWasteRootCauses: {
    running: "Tracing waste causes",
    done: "Read waste causes",
    short: "waste causes",
  },
  getVendorReliability: {
    running: "Checking vendor reliability",
    done: "Read vendor reliability",
    short: "vendor reliability",
  },
  compareVendorPrices: {
    running: "Comparing vendor prices",
    done: "Compared vendor prices",
    short: "vendor prices",
  },
  listVendorLeadTimes: {
    running: "Reading delivery times",
    done: "Read delivery times",
    short: "delivery times",
  },
  getIngredientPrice: {
    running: "Reading the ingredient price",
    done: "Read the ingredient price",
    short: "ingredient price",
  },
  getIngredientPriceHistory: {
    running: "Tracing the price history",
    done: "Read price history",
    short: "price history",
  },
  searchCanonicalIngredients: {
    running: "Searching ingredients",
    done: "Searched ingredients",
    short: "ingredients",
  },
  listIngredientGaps: {
    running: "Finding unmatched ingredients",
    done: "Found unmatched ingredients",
    short: "unmatched ingredients",
  },
  getInventoryStatus: {
    running: "Reading inventory",
    done: "Read inventory",
    short: "inventory",
  },
  getInventoryCoverage: {
    running: "Checking which items have recipes",
    done: "Checked which items have recipes",
    short: "items with recipes",
  },
  listStockCounts: {
    running: "Listing past inventories",
    done: "Read past inventories",
    short: "past inventories",
  },
  getRecentInventoryAdjustments: {
    running: "Reading what was thrown out or returned",
    done: "Read what was thrown out or returned",
    short: "waste and returns",
  },
  getOrderById: {
    running: "Opening the order",
    done: "Read the order",
    short: "an order",
  },
  listOrdersByDay: {
    running: "Listing orders",
    done: "Read orders",
    short: "orders",
  },
  getOrderItemFrequency: {
    running: "Counting orders with this item",
    done: "Counted orders with this item",
    short: "orders with an item",
  },
  describeSchema: {
    running: "Checking what data we have",
    done: "Checked what data we have",
    short: "our data",
  },
  /*
   * Not a registered tool: the fast lane writes this part when it answers
   * from the business brief (`src/lib/chat/fast-lane/run.ts`), so the Read
   * row and the source chip name what it read in plain words.
   */
  readBusinessBrief: {
    running: "Reading the latest numbers",
    done: "Read the latest numbers",
    short: "latest numbers",
  },
  fileReturn: {
    running: "Writing the answer",
    done: "Wrote the answer",
    short: "the answer",
  },
  listStores: {
    running: "Finding the stores",
    done: "Found the stores",
    short: "stores",
  },
  getDailySales: {
    running: "Pulling sales totals",
    done: "Read sales totals",
    short: "sales",
  },
  getHourlyTrend: {
    running: "Reading sales by hour",
    done: "Read sales by hour",
    short: "sales by hour",
  },
  getPlatformBreakdown: {
    running: "Splitting sales by platform",
    done: "Read sales by platform",
    short: "sales by platform",
  },
  getCogsByItem: {
    running: "Reading food cost by item",
    done: "Read food cost by item",
    short: "food cost by item",
  },
  getMenuPrices: {
    running: "Looking up menu prices",
    done: "Read menu prices",
    short: "menu prices",
  },
  searchMenuItems: {
    running: "Searching the menu",
    done: "Searched the menu",
    short: "menu",
  },
  getIngredientPrices: {
    running: "Looking up ingredient cost",
    done: "Read ingredient cost",
    short: "ingredient cost",
  },
  searchInvoices: {
    running: "Searching invoices",
    done: "Searched invoices",
    short: "invoices",
  },
  sumInvoiceLines: {
    running: "Totalling invoice lines",
    done: "Totalled invoice lines",
    short: "invoice lines",
  },
  listInvoices: {
    running: "Reading your newest invoices",
    done: "Read your invoices",
    short: "your invoices",
  },
  getTopInvoices: {
    running: "Ranking invoices by amount",
    done: "Read top invoices",
    short: "top invoices",
  },
  getInvoiceSpend: {
    running: "Reading total invoice spend",
    done: "Read invoice spend",
    short: "invoice spend",
  },
  getItemSpend: {
    running: "Adding up what you spent on it",
    done: "Added up what you spent on it",
    short: "invoice lines",
  },
  getInvoiceById: {
    running: "Pulling the invoice",
    done: "Read invoice",
    short: "invoice",
  },
  searchRecipes: {
    running: "Searching recipes",
    done: "Searched recipes",
    short: "recipes",
  },
  getRecipeByName: {
    running: "Pulling the recipe",
    done: "Read recipe",
    short: "recipe",
  },
  getRecipeById: {
    running: "Pulling the recipe",
    done: "Read recipe",
    short: "recipe",
  },
  getMenuItemDetails: {
    running: "Reading the menu item",
    done: "Read menu item",
    short: "menu item",
  },
  getTopMenuItems: {
    running: "Ranking menu items",
    done: "Read top menu items",
    short: "top menu items",
  },
  getStoreBreakdown: {
    running: "Splitting sales by store",
    done: "Read sales by store",
    short: "sales by store",
  },
  getOperationalCosts: {
    running: "Reading fixed costs",
    done: "Read fixed costs",
    short: "fixed costs",
  },
  getRefunds: {
    running: "Reading refunds",
    done: "Read refunds",
    short: "refunds",
  },
  getRatings: {
    running: "Reading guest reviews",
    done: "Read guest reviews",
    short: "guest reviews",
  },
  getAlerts: {
    running: "Checking alerts",
    done: "Checked alerts",
    short: "alerts",
  },
  getForecastQuality: {
    running: "Checking how close our forecasts were",
    done: "Checked how close our forecasts were",
    short: "forecast check",
  },
  compareSales: {
    running: "Comparing periods",
    done: "Compared periods",
    short: "period comparison",
  },
}

export function labelFor(
  toolName: string,
): { running: string; done: string; short: string } {
  return (
    TOOL_LABELS[toolName] ?? {
      running: "Reading your records",
      done: "Read your records",
      short: "your records",
    }
  )
}
