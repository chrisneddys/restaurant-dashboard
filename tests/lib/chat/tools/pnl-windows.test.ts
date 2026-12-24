/*
 * The brief's P&L windows are the P&L page's figures, not sums of days.
 *
 * `computeStorePnL` charges no labor for a day with no sales and no Harri
 * reading when that day is its own period — but in a week with a reading on
 * any other day, the same closed day carries its share of the fixed labor
 * budget. The brief used to add seven daily statements into a week, so a
 * week with Christmas in it read $1,000 less labor and $1,000 more "kept" in
 * the chat than on the P&L page. `getPnlWindows` computes each window as one
 * period from the same load.
 */
import { describe, it, expect, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/chat/owner-scope", () => ({
  assertOwnerOwnsStores: vi.fn(async () => ["gln", "holly"]),
}))

/** $900 of wages every day the store opened; nothing on Christmas. */
const DAYS = ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-26", "2026-12-27"]
const laborFor = (storeId: string) => ({
  storeId,
  byDay: Object.fromEntries(DAYS.map((d) => [d, { amount: 900, wages: 900, source: "daily" as const }])),
  total: 900 * DAYS.length,
  payrollTaxRate: 0,
  days: DAYS,
  missingDays: [],
})
vi.mock("@/lib/counter/labor-cost", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/counter/labor-cost")>()
  return {
    ...actual,
    loadLaborCost: vi.fn(async () => ({ stores: { holly: laborFor("holly"), gln: laborFor("gln") } })),
  }
})
// Food cost with fractions of a cent, so a total added in a different order
// would differ in the last bits.
vi.mock("@/app/actions/store/pnl-actions", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/app/actions/store/pnl-actions")>()
  return {
    ...actual,
    loadDailyFoodCost: vi.fn(async () =>
      DAYS.flatMap((day, i) => [
        { storeId: "holly", day, cost: 1_210.1 + i * 0.37 },
        { storeId: "gln", day, cost: 980.33 + i * 0.29 },
      ]),
    ),
  }
})

import { getPnlSummary, getPnlWindows } from "@/lib/chat/tools/pnl"
import type { ChatToolContext } from "@/lib/chat/tools/types"

const store = (id: string, name: string) => ({
  id,
  name,
  // $1,000 a day at the average month (30.4375 days).
  fixedMonthlyLabor: 30_437.5,
  fixedMonthlyRent: 9_000,
  fixedMonthlyTowels: null,
  fixedMonthlyCleaning: null,
  uberCommissionRate: 0.21,
  doordashCommissionRate: 0.25,
  uberPickupCommissionRate: null,
  doordashPickupCommissionRate: null,
  grubhubCommissionRate: null,
  employerPayrollTaxRate: null,
  targetCogsPct: null,
})

function summary(storeId: string, day: string, gross: number) {
  return {
    storeId,
    date: new Date(`${day}T00:00:00.000Z`),
    platform: "css-pos",
    paymentMethod: "CARD",
    fpGrossSales: gross,
    tpGrossSales: null,
    fpTaxCollected: null,
    tpTaxCollected: null,
    fpDiscounts: null,
    tpDiscounts: null,
    fpServiceCharges: null,
    tpServiceCharges: null,
    tpRefundsAdjustments: null,
    fpOrderCount: 100,
    tpOrderCount: null,
  }
}

const findSummaries = vi.fn(async (args: { where: { date: { gte: Date; lte: Date } } }) =>
  DAYS.flatMap((d) => [summary("holly", d, 4_000), summary("gln", d, 3_000)]).filter(
    (s) => s.date >= args.where.date.gte && s.date <= args.where.date.lte,
  ),
)

const ctx: ChatToolContext = {
  ownerId: "u1",
  accountId: "acct-A",
  prisma: {
    store: { findMany: vi.fn(async () => [store("gln", "Glendale"), store("holly", "Hollywood")]) },
    otterDailySummary: { findMany: findSummaries },
    dailyCogsItem: { groupBy: vi.fn(async () => []) },
    storeFixedExpense: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn(async () => []),
  } as unknown as ChatToolContext["prisma"],
}

const WEEK = { key: "xmas", from: "2026-12-21", to: "2026-12-27" }

describe("getPnlWindows", () => {
  it("computes a week with a closed day (Dec 25) as the P&L page does, not as seven days added", async () => {
    const res = await getPnlWindows(ctx, { from: "2026-12-14", to: "2026-12-27", windows: [WEEK] })
    const week = res.windows.xmas

    // The P&L page's week: one period. December holds the whole week, so a
    // monthly call over it is a single period too — the same statement.
    const page = await getPnlSummary.execute(
      { dateRange: { from: WEEK.from, to: WEEK.to }, granularity: "monthly", comparePrevious: false },
      ctx,
    )
    expect(page.periods).toHaveLength(1)
    expect(week.totals.laborDollars).toBe(page.totals.laborDollars)
    expect(week.totals.bottomLine).toBe(page.totals.bottomLine)
    expect(week.totals.grossSales).toBe(page.totals.grossSales)
    expect(week.totals.cogsDollars).toBe(page.totals.cogsDollars)
    for (const s of page.perStore!) {
      const mine = week.perStore.find((x) => x.storeId === s.storeId)!.totals
      expect(mine.laborDollars).toBe(s.totals.laborDollars)
      expect(mine.bottomLine).toBe(s.totals.bottomLine)
    }

    // Christmas carries its day of fixed labor in the week: 6 × $900 + $1,000, per store.
    expect(week.totals.laborDollars).toBeCloseTo(2 * (6 * 900 + 1_000), 6)
    // ...which adding the daily statements does not: the closed day is $0 there.
    const laborRow = res.daily.rows.find((r) => r.code === "6200")!
    const days = res.daily.periods.map((p) => p.startDate)
    const dailySum = -days.reduce(
      (a, d, i) => a + (d >= WEEK.from && d <= WEEK.to ? laborRow.values[i] : 0),
      0,
    )
    expect(dailySum).toBeCloseTo(2 * 6 * 900, 6)
    expect(week.totals.laborDollars - dailySum).toBeCloseTo(2_000, 6)
  })

  it("adds all-stores food cost store by store, as the statement does", async () => {
    const res = await getPnlWindows(ctx, { from: "2026-12-14", to: "2026-12-27", windows: [WEEK] })
    const w = res.windows.xmas
    expect(w.totals.cogsDollars).toBe(w.perStore[0].totals.cogsDollars + w.perStore[1].totals.cogsDollars)
  })

  it("loads once for every window, and drops a window outside the loaded span", async () => {
    findSummaries.mockClear()
    const res = await getPnlWindows(ctx, {
      from: "2026-12-14",
      to: "2026-12-27",
      windows: [WEEK, { key: "day", from: "2026-12-26", to: "2026-12-26" }, { key: "outside", from: "2026-12-01", to: "2026-12-07" }],
    })
    expect(findSummaries).toHaveBeenCalledTimes(1)
    expect(Object.keys(res.windows).sort()).toEqual(["day", "xmas"])
    expect(res.windows.day.totals.laborDollars).toBeCloseTo(1_800, 6)
    expect(res.daily.periods).toHaveLength(14)
    expect(res.daily.perStore?.map((s) => s.storeName)).toEqual(["Glendale", "Hollywood"])
  })
})
