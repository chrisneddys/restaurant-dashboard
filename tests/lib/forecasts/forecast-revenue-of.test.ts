import { afterEach, describe, expect, it, vi } from "vitest"
import { forecastRevenueOf } from "@/lib/forecasts/reconciliation-prefs"

const row = (over = {}) => ({
  predictedRevenue: 4014,
  p10: 3500,
  p90: 4500,
  reconciledRevenue: 3756,
  reconciledP10: 3300,
  reconciledP90: 4200,
  reconciledAt: new Date(),
  ...over,
})

afterEach(() => vi.unstubAllEnvs())

describe("forecastRevenueOf", () => {
  it("takes the adjusted figure and its own range while it is fresh", () => {
    expect(forecastRevenueOf(row())).toEqual({ revenue: 3756, p10: 3300, p90: 4200, adjusted: true })
  })

  it("falls back to the model's figure when the adjustment is missing or over two days old", () => {
    const raw = { revenue: 4014, p10: 3500, p90: 4500, adjusted: false }
    expect(forecastRevenueOf(row({ reconciledRevenue: null }))).toEqual(raw)
    expect(forecastRevenueOf(row({ reconciledAt: null }))).toEqual(raw)
    expect(forecastRevenueOf(row({ reconciledAt: new Date(Date.now() - 49 * 3_600_000) }))).toEqual(raw)
  })

  it("obeys the rollback switch", () => {
    vi.stubEnv("ML_USE_RECONCILED", "false")
    expect(forecastRevenueOf(row()).revenue).toBe(4014)
  })
})
