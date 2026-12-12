// Re-export shim — the monitoring queries were split into domain modules
// under ./queries/ (refactor-playbook run, 2026-06-12). Consumers keep this
// import path; new code may import the leaf modules directly.
// Dead exports getDbGrowth/getSyncRunsByDay (+ their point types) were
// dropped in the same change — zero consumers, recoverable from git.
// NOTE: no "use server" here — it would erase the re-exports at build time.

export {
  getSyncs,
  getSyncsByStore,
  getPendingOrderDetails,
  getStaleStores,
} from "./queries/sync-health"

export {
  getErrorCount24h,
  getErrorsByHour,
} from "./queries/errors"

// Every one of these takes an `accountId` as its first argument — see the
// header of `queries/ai-chat.ts` for why that is required rather than
// optional.
export {
  getAiCostByHour,
} from "./queries/ai-chat"

export {
  getRecentActivity,
  getLoginsByHour,
  getBridgeEvents,
} from "./queries/feeds"

export {
  getBusyHoursModelStatus,
  getExternalSignalStatus,
} from "./queries/ml-status"
