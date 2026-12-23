import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoice: {
      count: vi.fn(async () => 3),
      // Two reads: the ones in review (no store), and each store's newest.
      findMany: vi.fn(async (q: { where: { storeId?: { in: string[] } } }) => {
        const store = q.where.storeId?.in[0]
        const one = (id: string, vendorName: string, day: string, totalAmount: number) => ({
          id, vendorName, invoiceNumber: `N-${id}`, invoiceDate: new Date(`${day}T00:00:00Z`), emailReceivedAt: null,
          createdAt: new Date(`${day}T20:00:00Z`), totalAmount, isReturn: false, status: "MATCHED", store: null,
          _count: { lineItems: 1 }, lineItems: [{ productName: "HOUSE SAUCE", quantity: 1, unit: "CS", extendedPrice: totalAmount }],
        })
        if (!store) return [{ vendorName: "Sysco", invoiceNumber: "N1", totalAmount: 812.5 }]
        if (store === "s1") return []
        return [one("a", "Vitco", "2026-12-16", 952.71), one("b", "Premier", "2026-12-16", 583.5), one("c", "Sysco", "2026-12-15", 827.45)]
      }),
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
  return { ...actual, getPnlWindows: (...a: unknown[]) => pnlExecute(...a) }
})
const topExecute = vi.fn(async () => [
  { itemName: "Double Slider", category: "Burgers", qty: 412, revenue: 4120, avgPrice: 10 },
  { itemName: "Fries", category: "Sides", qty: 300, revenue: 1200, avgPrice: 4 },
])
vi.mock("@/lib/chat/tools/menu", () => ({ getTopMenuItems: { execute: (...a: unknown[]) => topExecute(...(a as [])) } }))
const invExecute = vi.fn()
// The brief reads inventory BY ACCOUNT (no session), so a background rebuild
// matches a foreground one: `(accountId, args)`.
vi.mock("@/lib/chat/tools/inventory", () => ({ loadInventoryStatus: (...a: unknown[]) => invExecute(...a) }))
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

/**
 * What `getPnlWindows` returns for the fixture: the daily statement, and each
 * window as the sum of its days (the real function computes each as one
 * period; `tests/lib/chat/tools/pnl-windows.test.ts` pins that). Each window's
 * combined total carries 0.5 of extra labor so a test can tell it was read
 * from the window, not re-added from the daily rows.
 */
function windowsResult(args: { from: string; to: string; windows: Array<{ key: string; from: string; to: string }> }) {
  const daily = pnlResult(args.from, args.to)
  const idxOf = (from: string, to: string) =>
    daily.periods.flatMap((p, i) => (p.startDate >= from && p.startDate <= to ? [i] : []))
  const totalsOf = (rows: PnLRow[], idx: number[], extraLabor = 0) => {
    const sliced = rows.map((r) => ({
      ...r,
      values: idx.map((i) => (r.code === "6200" && i === idx[0] ? r.values[i] - extraLabor : r.values[i])),
    }))
    return buildTotals({ rows: sliced, orderCount: 0, targetCogsPct: null, fixedCostsTotal: 0 })
  }
  const windows = Object.fromEntries(
    args.windows.map((w) => {
      const idx = idxOf(w.from, w.to)
      return [
        w.key,
        {
          from: w.from,
          to: w.to,
          totals: totalsOf(daily.rows, idx, 0.5),
          perStore: daily.perStore.map((s) => ({ storeId: s.storeId, storeName: s.storeName, totals: totalsOf(s.rows, idx) })),
        },
      ]
    }),
  )
  return { daily, windows }
}

beforeEach(() => {
  vi.clearAllMocks()
  pnlExecute.mockImplementation(async (_ctx: unknown, args: Parameters<typeof windowsResult>[0]) => windowsResult(args))
  invExecute.mockImplementation(async (_accountId: string, stores: Array<{ id: string; name: string }>) =>
    stores.map((s) => ({
      storeId: s.id,
      storeName: s.name,
      // Glendale has never been counted: unknown, not zero.
      lastCount: s.id === "s1" ? { day: "Sun, Dec 13", ago: "3 days ago" } : null,
      toOrderNow: s.id === "s1" ? 1 : null,
      toOrderSoon: s.id === "s1" ? 3 : null,
      items: s.id === "s1" ? [{ itemId: "buns", item: "Buns", state: "Order today", order: "2 cases", vendor: "Sysco" }] : [],
      moreItems: 0,
    })),
  )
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
  it("names each store's newest invoices, today's included, and an answer from them checks out", async () => {
    pnlExecute.mockImplementation(async (_c: unknown, a: Parameters<typeof windowsResult>[0]) => windowsResult(a))
    invExecute.mockResolvedValue([])
    const brief = await buildBusinessBrief({ ctx, now: NOW, stamp: "t", asOf: null })
    expect(brief.text).toContain("Hollywood: no invoices on record.")
    expect(brief.text).toContain("- Vitco #N-a, Wed Dec 16, $952.71; mostly HOUSE SAUCE")
    expect(brief.text).toContain("2 invoices are dated Wed Dec 16, together $1,536.21.")
    const filed = {
      verdict: "Glendale's latest invoices are two from today.", department: "Costs", scope: "Glendale",
      figures: [{ value: "$952.71", label: "Vitco" }, { value: "$583.50", label: "Premier" }], followUps: [], show: [],
    }
    expect(checkBriefAnswer(brief, filed as never, "Together they come to $1,536.21. Before them, Sysco at $827.45.").unchecked).toEqual([])
    expect(checkBriefAnswer(brief, filed as never, "Together they come to $1,999.99.").unchecked).toEqual(["$1,999.99"])
  })

  it("loads the P&L ONCE and reads every window off that load, as its own period", async () => {
    const brief = await buildBusinessBrief({ ctx, now: NOW, stamp: "s", asOf: "2026-12-17T19:00:00.000Z" })
    expect(pnlExecute).toHaveBeenCalledTimes(1)
    const [passedCtx, args] = pnlExecute.mock.calls[0]
    expect(passedCtx.accountId).toBe("acct-A")
    expect(args).toMatchObject({ from: "2026-10-19", to: "2026-12-16" })
    const keys = (args.windows as Array<{ key: string; from: string; to: string }>).map((w) => w.key)
    expect(keys).toEqual(expect.arrayContaining(["yesterday", "sameDayLastWeek", "weekToDate", "sameDaysLastWeek", "lastWeek", "weekBefore", "week:2026-10-19", "week:2026-12-07"]))
    expect(args.windows.find((w: { key: string }) => w.key === "weekToDate")).toMatchObject({ from: "2026-12-14", to: "2026-12-15" })

    const full = pnlResult("2026-10-19", "2026-12-16")
    const idx = (d: string) => full.periods.findIndex((p) => p.startDate === d)
    const y = brief.facts.windows.yesterday
    expect(y.netSales).toBe(full.rows[0].values[idx("2026-12-15")])
    const wtd = brief.facts.windows.weekToDate
    expect(wtd.netSales).toBe(full.rows[0].values[idx("2026-12-14")] + full.rows[0].values[idx("2026-12-15")])
    // The window's own labor figure, not the daily rows added up again.
    const dailyLabor = 0.25 * (full.rows[0].values[idx("2026-12-14")] + full.rows[0].values[idx("2026-12-15")])
    expect(wtd.laborDollars).toBeCloseTo(dailyLabor + 0.5, 9)
    expect(brief.facts.weeks).toHaveLength(8)
    expect(brief.facts.weeks[0].from).toBe("2026-10-19")
    expect(brief.facts.weeks.at(-1)?.laborDollars).toBe(brief.facts.windows.lastWeek.laborDollars)
    expect(brief.facts.perStore.map((s) => s.storeName)).toEqual(["Hollywood", "Glendale"])
    expect(brief.facts.days.at(-1)?.date).toBe("2026-12-15")
  })

  it("says the range of 'this week so far' in words, so it can't be read as the Overview's week to date", async () => {
    const brief = await buildBusinessBrief({ ctx, now: NOW, stamp: "s", asOf: null })
    expect(brief.facts.windows.weekToDate.label).toMatch(/^This week so far, Mon to yesterday \(/)
    expect(brief.text).toContain("This week so far (Mon to yesterday) vs same days last week")
    const kept = brief.cards.find((c) => c.id === "kept-week")!
    expect(kept.label).toBe("Kept Mon to yesterday")
    // On a Tuesday the week so far is Monday alone.
    const tue = await buildBusinessBrief({ ctx, now: new Date("2026-12-15T20:00:00.000Z"), stamp: "s", asOf: null })
    expect(tue.cards.find((c) => c.id === "kept-week")!.label).toBe("Kept Monday")
  })

  it("scopes every other section to the account and survives a failing one", async () => {
    const brief = await buildBusinessBrief({ ctx, now: NOW, stamp: "s", asOf: null })
    // One read for every store, by account.
    expect(invExecute).toHaveBeenCalledTimes(1)
    expect(invExecute.mock.calls[0][0]).toBe("acct-A")
    expect(brief.text).toContain("Hollywood (counted Sun, Dec 13): 1 to order now, 3 soon. To order now: Buns (Order today, order 2 cases from Sysco)")
    expect(brief.text).toContain("Glendale: not counted yet")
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
    const check = checkBriefAnswer(brief, null, brief.text.replace(/^# BUSINESS BRIEF.*$/m, ""))
    // Text-only check: run the prose path by passing a filed return with a verdict.
    const prose = checkBriefAnswer(brief, { verdict: "x", department: "Sales", scope: "", figures: [], followUps: [], show: [] }, brief.text)
    expect(check.unchecked).toEqual([])
    expect(prose.unchecked).toEqual([])
  })
})
