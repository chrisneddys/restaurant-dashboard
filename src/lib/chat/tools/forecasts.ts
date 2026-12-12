// Re-export shim — the forecast chat tools were split into domain modules
// under ./forecasts/ (refactor-playbook run, 2026-06-12). Consumers keep
// this import path; new code may import the leaf modules directly.
// NOTE: no "use server" here — it would erase the re-exports at build time.

export {
  getRevenueForecast,
  getMenuItemForecast,
  getOpenAnomalies,
} from "./forecasts/demand"

export {
  getFoodCostForecastTool,
  getLaborStaffingForecastTool,
  getMenuEngineeringTool,
} from "./forecasts/cost-margin"

export {
  getLostSalesTool,
  getPromoRoiTool,
  getLaunchTrajectoryTool,
} from "./forecasts/opportunities"

export {
  getCashPositionForecastTool,
  getVendorReliabilityTool,
  getChannelMixTool,
  getWasteRootCausesTool,
} from "./forecasts/operations"
