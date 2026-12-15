// ML model health — busy-hours training/coverage/accuracy, the operator
// promotion gate, and external-signal (weather/events) freshness.

type BusyHoursRunRow = {
  storeId: string
  startedAt: Date
  completedAt: Date | null
  status: "RUNNING" | "SUCCEEDED" | "FAILED"
  mape: number | null
  mae: number | null
  sampleSize: number | null
  modelVersion: string | null
  errorMessage: string | null
}

type HarriCoverageRow = {
  storeId: string
  storeName: string
  daysWithLabor: number
  coveragePct: number
  lastSyncedAt: Date | null
  insufficient: boolean
}

type StaleBusyHoursForecastRow = {
  storeId: string
  storeName: string
  latestGeneratedAt: Date | null
  latestForecastDate: Date | null
  forecastRows: number
  stale: boolean
}

type BusyHoursAccuracy = {
  reconciledRows: number
  mape: number | null
  mae: number | null
}

type ExternalSignalCoverageSummary = {
  activeStores: number
  geocodedStores: number
  missingCoordinates: number
}

type ExternalSignalFreshnessRow = {
  storeId: string
  storeName: string
  weatherSyncedAt: Date | null
  eventSyncedAt: Date | null
  weatherRows: number
  eventRows: number
  rawEventRows: number
  radiusMiles: number | null
  radiusProvider: string | null
  radiusUpdatedAt: Date | null
  staleWeather: boolean
  staleEvents: boolean
  earliestWeatherDate: Date | null
  latestWeatherDate: Date | null
  earliestEventDate: Date | null
  latestEventDate: Date | null
}

type PromotedModelFlavorRow = {
  target: "REVENUE" | "BUSY_HOURS" | "MENU_ITEM" | "INVENTORY"
  modelVersion: string | null
  startedAt: Date
  mape: number | null
  mae: number | null
}

