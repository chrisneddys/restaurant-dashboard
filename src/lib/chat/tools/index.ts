import { listStores } from "./list-stores"
import { compareSales, getDailySales, getHourlyTrend } from "./sales"
import { getPlatformBreakdown } from "./platforms"
import { getCogsByItem } from "./cogs"
import {
  getMenuItemDetails,
  getMenuPrices,
  getTopMenuItems,
  searchMenuItems,
} from "./menu"
import {
  compareVendorPrices,
  getIngredientPrice,
  getIngredientPriceHistory,
  getIngredientPrices,
  listIngredientGaps,
  listRecipesByIngredient,
  searchCanonicalIngredients,
} from "./ingredients"
import {
  getInvoiceById,
  getInvoiceSpend,
  getItemSpend,
  getTopInvoices,
  listInvoices,
  searchInvoices,
  sumInvoiceLines,
} from "./invoices"
import {
  getMenuMargin,
  getRecipeById,
  getRecipeByName,
  listRecipesByCategory,
  rankRecipes,
  searchRecipes,
} from "./recipes"
import { getOperationalCosts, getStoreBreakdown } from "./store-summary"
import { getRefunds } from "./refunds"
import { getRatings } from "./ratings"
import { getAlerts } from "./alerts"
import { getForecastQuality } from "./forecast-quality"
import { getPnlSummary } from "./pnl"
import { searchPnlHistory } from "./pnl-history"
import {
  getCashPositionForecastTool,
  getChannelMixTool,
  getFoodCostForecastTool,
  getLaborStaffingForecastTool,
  getLaunchTrajectoryTool,
  getLostSalesTool,
  getMenuEngineeringTool,
  getMenuItemForecast,
  getOpenAnomalies,
  getPromoRoiTool,
  getRevenueForecast,
  getVendorReliabilityTool,
  getWasteRootCausesTool,
} from "./forecasts"
import {
  getInventoryStatus,
  getInventoryCoverage,
  listStockCountsTool,
  getRecentInventoryAdjustments,
} from "./inventory"
import {
  getOrderById,
  listOrdersByDay,
  getOrderItemFrequency,
} from "./orders"
import { listVendorLeadTimes } from "./vendors"
import { getMenuItemElasticity, simulatePriceChange } from "./elasticity"
import { describeSchema } from "./describe-schema"
import { fileReturn } from "./file-return"
import { getLaborActuals } from "./labor"
import { getCleaningChecks } from "./checks"
import { getCrewAndSchedule } from "./crew"
import { findRecord, getPerson } from "./people"
import { getCountAndWaste } from "./count-waste"
import { getWeatherAndEvents } from "./weather-events"
import { getShopOrders } from "./shop"
import { getStoreSettings } from "./store-settings"
import { queryData } from "./query-data"

export type { ChatToolContext } from "./types"

/**
 * The complete chat tool surface. Every tool is owner-scoped via its own
 * resolveStoreIds / assertOwnerOwnsStores call — the route handler must
 * pass the authenticated owner's id in `ctx.ownerId`, never trust a value
 * from the model.
 */
export const chatTools = {
  // Meta
  listStores,
  describeSchema,
  // Presentation — files the answer for display, reads nothing
  fileReturn,
  // Sales
  getDailySales,
  getHourlyTrend,
  compareSales,
  // Platforms / per-store
  getPlatformBreakdown,
  getStoreBreakdown,
  getOperationalCosts,
  // Menu
  getMenuPrices,
  searchMenuItems,
  getMenuItemDetails,
  getTopMenuItems,
  // COGS / ingredients
  getCogsByItem,
  getIngredientPrices,
  searchCanonicalIngredients,
  getIngredientPrice,
  getIngredientPriceHistory,
  compareVendorPrices,
  listRecipesByIngredient,
  listIngredientGaps,
  // Invoices
  listInvoices,
  searchInvoices,
  sumInvoiceLines,
  getTopInvoices,
  getInvoiceSpend,
  getItemSpend,
  getInvoiceById,
  // Recipes
  searchRecipes,
  getRecipeByName,
  getRecipeById,
  getMenuMargin,
  rankRecipes,
  listRecipesByCategory,
  // Refunds
  getRefunds,
  // Guest ratings and review text
  getRatings,
  // The alert inbox (all five detector sources, wider than getOpenAnomalies)
  getAlerts,
  // Measured forecast accuracy + training-run status
  getForecastQuality,
  // P&L
  getPnlSummary,
  searchPnlHistory,
  // ML forecasts + anomalies
  getRevenueForecast,
  getMenuItemForecast,
  getOpenAnomalies,
  getFoodCostForecast: getFoodCostForecastTool,
  getLaborStaffingForecast: getLaborStaffingForecastTool,
  getMenuEngineering: getMenuEngineeringTool,
  getLostSales: getLostSalesTool,
  getCashPositionForecast: getCashPositionForecastTool,
  getVendorReliability: getVendorReliabilityTool,
  getPromoRoi: getPromoRoiTool,
  getLaunchTrajectory: getLaunchTrajectoryTool,
  getChannelMix: getChannelMixTool,
  getWasteRootCauses: getWasteRootCausesTool,
  // Labour actuals (Harri)
  getLaborActuals,
  // Store cleaning checks
  getCleaningChecks,
  // Crew list and the published Harri schedule
  getCrewAndSchedule,
  // One person: shifts, clock-ins, checks
  getPerson,
  // Any record by name or number
  findRecord,
  // Count & waste report and the waste log
  getCountAndWaste,
  // Weather and nearby events (the forecasts' own signals)
  getWeatherAndEvents,
  // The merch shop (website), read-only
  getShopOrders,
  // Per-store settings: commission rates, fixed costs, stage
  getStoreSettings,
  // Fallback: count / list / group raw rows from allowlisted datasets
  queryData,
  // Inventory
  getInventoryStatus,
  getInventoryCoverage,
  listStockCounts: listStockCountsTool,
  getRecentInventoryAdjustments,
  // Orders (drilldown)
  getOrderById,
  listOrdersByDay,
  getOrderItemFrequency,
  // Vendors
  listVendorLeadTimes,
  // Elasticity (price what-ifs)
  getMenuItemElasticity,
  simulatePriceChange,
} as const

export type ChatToolName = keyof typeof chatTools
