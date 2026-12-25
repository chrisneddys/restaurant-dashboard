import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({
  jobRun: { findMany: vi.fn() },
  otterHourlySummary: { findMany: vi.fn() },
  forecastDailyRevenue: { findMany: vi.fn() },
  $queryRaw: vi.fn(),
}))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }))

import { readTodaySoFar } from "@/lib/counter/adapters/today-forecast-read"
import { readNightlyRevenueForecastDays, readRevenueForecastDays } from "@/lib/counter/adapters/decisions-forecast-reads"

// 6:30 pm on Dec 9 in Los Angeles: already Dec 10 in UTC.
const NOW = new Date("2026-12-10T02:30:00.000Z")
const SYNC = new Date("2026-12-10T02:00:00.000Z")

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] })
  vi.clearAllMocks()
  db.jobRun.findMany.mockResolvedValue([{ startedAt: SYNC, metadata: { windowDays: 2 } }])
  db.otterHourlySummary.findMany.mockResolvedValue(
    [12, 13, 14, 15, 16, 17].map((hour) => ({ storeId: "s1", hour, orderCount: 20, netSales: 200 })),
  )
  db.$queryRaw.mockResolvedValue(
    ["s1", "s2"].flatMap((storeId) =>
      Array.from({ length: 12 }, (_, i) => ({ storeId, hourBucket: i + 12, predictedOrders: 10 })),
    ),
  )
})
afterEach(() => vi.useRealTimers())

describe("readTodaySoFar", () => {
  it("reads the stores' own day, by account, and leaves out a store with no orders", async () => {
    const soFar = await readTodaySoFar("a1")
    expect(soFar?.day).toBe("2026-12-09")
    expect([...soFar!.byStore.keys()]).toEqual(["s1"])
    expect(soFar!.byStore.get("s1")!.left).toBeCloseTo(0.5)
    expect(db.otterHourlySummary.findMany.mock.calls[0]![0].where).toEqual({
      store: { accountId: "a1" },
      date: new Date("2026-12-09T00:00:00.000Z"),
    })
    expect(db.$queryRaw.mock.calls[0]![0].values).toEqual(["a1", "2026-12-09"])
  })

  it("has nothing to say before the day's first sync, or when a read fails", async () => {
    db.jobRun.findMany.mockResolvedValue([{ startedAt: new Date("2026-12-09T07:00:00.000Z"), metadata: null }])
    expect(await readTodaySoFar("a1")).toBeNull()
    db.jobRun.findMany.mockRejectedValue(new Error("down"))
    expect(await readTodaySoFar("a1")).toBeNull()
  })
})

describe("which sync counts", () => {
  it("passes over runs that did not read this account's orders for today", async () => {
    const later = new Date("2026-12-10T02:25:00.000Z")
    db.jobRun.findMany.mockResolvedValue([
      { startedAt: later, metadata: { skipped: "recent-success" } },
      { startedAt: later, metadata: { anchorDate: "2026-11-01" } },
      { startedAt: later, metadata: { accountId: "a2" } },
      { startedAt: SYNC, metadata: { accountId: "a1" } },
    ])
    expect((await readTodaySoFar("a1"))?.at).toEqual(SYNC)
  })
})

describe("readRevenueForecastDays", () => {
  const stored = ["2026-12-09", "2026-12-10"].map((d) => ({
    storeId: "s1",
    forecastDate: new Date(`${d}T00:00:00.000Z`),
    predictedRevenue: 1200,
    p10: null,
    p90: null,
    reconciledRevenue: null,
    reconciledAt: null,
  }))

  it("moves today's row and no other", async () => {
    db.forecastDailyRevenue.findMany.mockResolvedValue(stored)
    const rows = await readRevenueForecastDays({ accountId: "a1", storeIds: ["s1"], range: { first: "2026-12-09", last: "2026-12-10" } })
    // 1,200 sold, and half the day left at (180 + 120) / (180 + 60) of the morning.
    expect(rows[0]!.predictedRevenue).toBeCloseTo(1200 + 600 * 1.25)
    expect(rows[0]!.updated?.morning).toBe(1200)
    expect(rows[1]).toBe(stored[1])
  })

  it("leaves the nightly's own rows alone for food cost", async () => {
    db.forecastDailyRevenue.findMany.mockResolvedValue(stored)
    const range = { first: "2026-12-09", last: "2026-12-10" }
    expect(await readNightlyRevenueForecastDays({ accountId: "a1", storeIds: ["s1"], range })).toEqual(stored)
  })

  it("reads nothing more for a window without today", async () => {
    db.forecastDailyRevenue.findMany.mockResolvedValue([])
    await readRevenueForecastDays({ accountId: "a1", storeIds: ["s1"], range: { first: "2026-12-01", last: "2026-12-08" } })
    expect(db.jobRun.findMany).not.toHaveBeenCalled()
  })
})
