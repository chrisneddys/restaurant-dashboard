import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoice: {
      count: vi.fn(async () => 3),
      findMany: vi.fn(async () => [{ vendorName: "Sysco", invoiceNumber: "N1", totalAmount: 812.5 }]),
    },
  },
}))
vi.mock("@/lib/account-stores", () => ({
  getAccountStores: vi.fn(async () => [
    { id: "s1", name: "Hollywood" },
    { id: "s2", name: "Glendale" },
  ]),
}))
const pnlExecute = vi.fn()
vi.mock("@/lib/chat/tools/pnl", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chat/tools/pnl")>()
  return { ...actual, getPnlSummary: { ...actual.getPnlSummary, execute: (...a: unknown[]) => pnlExecute(...a) } }
})
const topExecute = vi.fn(async () => [
  { itemName: "Double Slider", category: "Burgers", qty: 412, revenue: 4120, avgPrice: 10 },
  { itemName: "Fries", category: "Sides", qty: 300, revenue: 1200, avgPrice: 4 },
])
vi.mock("@/lib/chat/tools/menu", () => ({ getTopMenuItems: { execute: (...a: unknown[]) => topExecute(...(a as [])) } }))
const invExecute = vi.fn()
// The brief reads inventory BY ACCOUNT (no session), so a background rebuild
// matches a foreground one: `(accountId, args)`.
vi.mock("@/lib/chat/tools/inventory", () => ({ getInventoryStatusForAccount: (...a: unknown[]) => invExecute(...a) }))
vi.mock("@/lib/chat/tools/checks", () => ({
  getCleaningChecks: {
    execute: vi.fn(async () => ({
      from: "2026-12-16",
      to: "2026-12-17",
      stores: [{ storeId: "s1", storeName: "Hollywood", onTimePct: 92, counts: { on_time: 11, late: 1, partial: 0, missed: 0, open: 1, closed: 0 }, problems: [], flagged: [] }],
    })),
  },
}))
vi.mock("@/lib/chat/tools/crew", () => ({
  getCrewAndSchedule: { execute: vi.fn(async () => { throw new Error("harri down") }) },
}))
vi.mock("@/lib/chat/tools/weather-events", () => ({
  getWeatherAndEvents: { execute: vi.fn(async () => ({ from: "", to: "", eventsFeed: "connected", stores: [] })) },
}))
vi.mock("@/lib/counter/adapters/elapsed-compare", () => ({
  loadElapsedCompare: vi.fn(async () => ({
    state: "today",
    throughHour: 12,
    label: "the same time last Wednesday",
    against: "so far today (through noon), vs the same time last Wednesday",
    note: "",
    current: 2100,
    prior: 2000,
    perStore: {},
  })),
}))
vi.mock("@/lib/counter/adapters/prices", () => ({
  loadPrices: vi.fn(async () => ({
    movers: [
      { name: "ground beef", unit: "lb", latest: 4.62, median: 4.2, move: 0.1, latestAt: new Date("2026-12-12T00:00:00Z"), spike: false },
      { name: "spiked", unit: "lb", latest: 40, median: 4, move: 9, latestAt: new Date("2026-12-13T00:00:00Z"), spike: true },
    ],
    held: [],
    unpriceable: 0,
    totalCanonicals: 10,
  })),
}))

import { buildBusinessBrief, briefCalendar } from "@/lib/chat/brief/build"
import { buildTotals } from "@/lib/chat/tools/pnl"
import { checkBriefAnswer } from "@/lib/chat/verify-numbers"
import type { PnLRow } from "@/lib/pnl"

const NOW = new Date("2026-12-16T20:00:00.000Z") // Wed Dec 16, noon in LA
const ctx = { accountId: "acct-A", ownerId: "u1", prisma: {} as never, activeTools: null }

function addDays(iso: string, n: number) {
  return new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10)
}

/** A daily P&L the way `getPnlSummary` returns it: day i sells 1000 + i. */
function pnlResult(from: string, to: string) {
  const periods: Array<{ label: string; startDate: string; endDate: string; days: number; isPartial: boolean }> = []
  for (let d = from; d <= to; d = addDays(d, 1)) periods.push({ label: d, startDate: d, endDate: d, days: 1, isPartial: false })
  const sales = periods.map((_, i) => 1000 + i)
  const row = (code: string, values: number[]): PnLRow => ({ code, label: code, values, percents: values.map(() => 0) })
  const rows = [
    row("TOTAL_SALES", sales),
    row("6100", sales.map((s) => -0.3 * s)),
    row("6200", sales.map((s) => -0.25 * s)),
    row("AFTER_FIXED", sales.map((s) => 0.1 * s)),
  ]
  return {
    scope: { storeCount: 2, storeNames: ["Hollywood", "Glendale"], dateFrom: from, dateTo: to, granularity: "daily" },
    rows,
    periods,
    totals: {},
    channelMix: [],
    perStore: [
      { storeId: "s1", storeName: "Hollywood", rows: rows.map((r) => ({ ...r, values: r.values.map((v) => v / 2) })), totals: {}, channelMix: [] },
      { storeId: "s2", storeName: "Glendale", rows: rows.map((r) => ({ ...r, values: r.values.map((v) => v / 2) })), totals: {}, channelMix: [] },
    ],
    caveats: ["Labor for Glendale: actual for 5/7 days, budgeted estimate for remainder."],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  pnlExecute.mockImplementation(async (args: { dateRange: { from: string; to: string } }) => pnlResult(args.dateRange.from, args.dateRange.to))
  invExecute.mockImplementation(async (_accountId: string, { storeId }: { storeId: string }) => ({
    storeId,
    storeName: storeId === "s1" ? "Hollywood" : "Glendale",
    asOf: NOW.toISOString(),
    totalIngredients: 40,
    reorderNow: storeId === "s1" ? 2 : 0,
    reorderSoon: 3,
    rows: storeId === "s1" ? [{ ingredientName: "buns", status: "reorder_now" }] : [],
  }))
})

describe("briefCalendar", () => {
  it("runs Monday weeks: this week so far, last week, and eight full weeks before this one", () => {
    const c = briefCalendar("2026-12-16")
    expect(c.weekStart).toBe("2026-12-14")
    expect(c.weekToDate).toEqual({ start: "2026-12-14", end: "2026-12-15" })
    expect(c.sameDaysLastWeek).toEqual({ start: "2026-12-07", end: "2026-12-08" })
    expect(c.lastWeek).toEqual({ start: "2026-12-07", end: "2026-12-13" })
    expect(c.weeks).toHaveLength(8)
    expect(c.loadFrom).toBe("2026-10-19")
  })

  it("has no week to date on a Monday", () => {
    const c = briefCalendar("2026-12-14")
    expect(c.weekToDate).toBeNull()
    expect(c.lastWeek).toEqual({ start: "2026-12-07", end: "2026-12-13" })
  })
})

describe("buildBusinessBrief", () => {
  it("loads the P&L ONCE, daily, and every window is the tool's own totals over that window's days", async () => {
    const brief = await buildBusinessBrief({ ctx, now: NOW, stamp: "s", asOf: "2026-12-17T19:00:00.000Z" })
    expect(pnlExecute).toHaveBeenCalledTimes(1)
    const [args, passedCtx] = pnlExecute.mock.calls[0]
    expect(args).toMatchObject({ dateRange: { from: "2026-10-19", to: "2026-12-16" }, granularity: "daily" })
    expect(passedCtx.accountId).toBe("acct-A")

    const full = pnlResult("2026-10-19", "2026-12-16")
    const idx = (d: string) => full.periods.findIndex((p) => p.startDate === d)
    const y = brief.facts.windows.yesterday
    expect(y.netSales).toBe(full.rows[0].values[idx("2026-12-15")])
    const wtd = brief.facts.windows.weekToDate
    expect(wtd.netSales).toBe(full.rows[0].values[idx("2026-12-14")] + full.rows[0].values[idx("2026-12-15")])
    // Same function as a call for that window alone would run.
    const sliced = full.rows.map((r) => ({ ...r, values: [r.values[idx("2026-12-14")], r.values[idx("2026-12-15")]] }))
    const t = buildTotals({ rows: sliced, orderCount: 0, targetCogsPct: null, fixedCostsTotal: 0 })
    expect(wtd).toMatchObject({ netSales: t.grossSales, kept: t.bottomLine, laborPct: t.laborPct, foodCostPct: t.cogsPct })
    expect(wtd.laborPct).toBeCloseTo(0.25)
    expect(brief.facts.weeks).toHaveLength(8)
    expect(brief.facts.weeks[0].from).toBe("2026-10-19")
    expect(brief.facts.perStore.map((s) => s.storeName)).toEqual(["Hollywood", "Glendale"])
    expect(brief.facts.days.at(-1)?.date).toBe("2026-12-15")
  })

  it("scopes every other section to the account and survives a failing one", async () => {
    const brief = await buildBusinessBrief({ ctx, now: NOW, stamp: "s", asOf: null })
    expect(invExecute).toHaveBeenCalledTimes(2)
    for (const call of invExecute.mock.calls) expect(call[0]).toBe("acct-A")
    expect(brief.unavailable).toEqual(["crew schedule"])
    expect(brief.text).toContain("NOT IN THIS BRIEF (failed to load, needMore for these): crew schedule.")
    expect(brief.facts.priceMovers.map((m) => m.name)).toEqual(["ground beef"])
    expect(brief.facts.today).toMatchObject({ netSalesSoFar: 2100, priorSameTime: 2000 })
  })

  it("gives the start screen three items in the contract's shape", async () => {
    const brief = await buildBusinessBrief({ ctx, now: NOW, stamp: "s", asOf: null })
    expect(brief.cards.map((c) => c.id)).toEqual(["sales-today", "kept-week", "inventory-low"])
    const today = brief.cards[0]
    expect(today).toMatchObject({ value: "$2,100", label: "Sales so far today", tone: "good" })
    expect(today.sub).toBe("+5.0% vs the same time last Wednesday")
    for (const c of brief.cards) {
      expect(Object.keys(c).sort()).toEqual(["id", "label", "question", "sub", "tone", "value"])
      expect(["good", "bad", "neutral"]).toContain(c.tone)
    }
  })

  it("renders a compact text whose every figure checks against its own facts", async () => {
    const brief = await buildBusinessBrief({ ctx, now: NOW, stamp: "s", asOf: null })
    // ~4 characters a token: well inside the 3-5k token target.
    expect(brief.text.length).toBeLessThan(20_000)
    expect(brief.text).toContain("## PICTURES you may show")
    expect(Object.keys(brief.pictures).sort()).toEqual(["days", "stores", "topSellers", "weeksKept", "weeksSales"])
    // The brief itself passes the answer check: nothing in it is a number its facts do not hold.
    const check = checkBriefAnswer(brief.facts, null, brief.text.replace(/^# BUSINESS BRIEF.*$/m, ""))
    // Text-only check: run the prose path by passing a filed return with a verdict.
    const prose = checkBriefAnswer(brief.facts, { verdict: "x", department: "Sales", scope: "", figures: [], followUps: [], show: [] }, brief.text)
    expect(check.unchecked).toEqual([])
    expect(prose.unchecked).toEqual([])
  })
})
