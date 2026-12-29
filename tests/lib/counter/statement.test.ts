/**
 * The statement reduction's contract.
 *
 * `src/lib/counter/statement.ts` is the ONE place a Counter surface turns
 * `getAllStoresPnL` into the cascade an owner reads — gross, commissions,
 * food, labour, occupancy, other, bottom line. The Overview and the P&L both
 * print those dollars, so the thing these tests pin is not the arithmetic of
 * any single line but the SHAPE of the load: one call, one set of bounds, one
 * rollup, and a single store read OUT of the all-stores answer rather than
 * fetched again with bounds of its own.
 *
 * Note 60 — prime cost reading 56.2% on one page and 57.9% on the other — was
 * a formula difference, and `prime-cost.ts` closed that. These tests close the
 * two ways it could come back WITHOUT a formula difference: a second query with
 * different bounds, and a rollup that answers for a different set of stores.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// Imports `@/lib/prisma` at module load, which throws without a DATABASE_URL.
vi.mock("@/app/actions/store/pnl-actions", () => ({ getAllStoresPnL: vi.fn() }))

import { getAllStoresPnL } from "@/app/actions/store/pnl-actions"
import { PRIME_CEILING_PCT } from "@/lib/counter/prime-cost"
import { toQueryBounds, type DateRange } from "@/lib/counter/date-range"
import {
  granularityFor,
  loadComparisonStatement,
  loadStatement,
  loadWeekStatements,
  type Statement,
} from "@/lib/counter/statement"

const mockPnL = vi.mocked(getAllStoresPnL)

/* ── Fixtures ─────────────────────────────────────────────────────────── */

/** Two daily buckets, 2026-08-18 → 2026-08-19. */
const range: DateRange = { start: new Date(2026, 7, 18), end: new Date(2026, 7, 19) }

function rows() {
  return [
    { code: "TOTAL_SALES", label: "Total Sales", values: [4000, 3468], percents: [1, 1] },
    { code: "6100", label: "Cost of Goods Sold", values: [-1200, -1000], percents: [-0.3, -0.288] },
    { code: "6200", label: "Labor", values: [-1000, -900], percents: [-0.25, -0.26] },
  ]
}

const periods = [
  { label: "Tue Aug 18", startDate: range.start, endDate: range.start, days: 1, isPartial: false },
  { label: "Wed Aug 19", startDate: range.end, endDate: range.end, days: 1, isPartial: false },
]

/**
 * One store's KPIs, exactly the shape `getAllStoresPnL` publishes.
 *
 * `fixedCosts` is labour + rent + towels + cleaning + custom, which is why
 * `otherOperating` is the remainder and not a field of its own.
 */
function kpis(over: Partial<Record<string, number>> = {}) {
  const base = {
    grossSales: 7468,
    netAfterCommissions: 7000,
    fixedCosts: 2600, // 1900 labour + 500 rent + 200 of towels/cleaning
    bottomLine: 2200, // 7468 − 468 commissions − 2200 cogs − 2600 fixed
    marginPct: 2200 / 7468,
    cogsValue: 2200,
    cogsPct: 2200 / 7468,
    laborValue: 1900,
    laborPct: 1900 / 7468,
    rentValue: 500,
    rentPct: 500 / 7468,
  }
  return { ...base, ...over }
}

function store(id: string, name: string, over: Partial<Record<string, number>> = {}) {
  return {
    storeId: id,
    storeName: name,
    ...kpis(over),
    channelMix: [],
    fixedCostsConfigured: true,
    rows: rows(),
    // This store's own periods. Scaled off its own KPIs so a per-store read is
    // distinguishable from the account-wide `perPeriod` at a glance.
    perPeriod: [kpis(over), kpis(over)],
  }
}

function rollup(over: Record<string, unknown> = {}) {
  return {
    storeCount: 1,
    combined: kpis(),
    perStore: [store("holly", "Hollywood")],
    consolidatedRows: rows(),
    periods,
    ...over,
  }
}

function load(over: Partial<Parameters<typeof loadStatement>[0]> = {}): Promise<Statement> {
  return loadStatement({ range, storeId: null, ...over })
}

beforeEach(() => {
  vi.clearAllMocks()
  mockPnL.mockResolvedValue(rollup() as never)
})

/* ── Granularity ──────────────────────────────────────────────────────── */

describe("granularityFor", () => {
  const span = (days: number): DateRange => ({
    start: new Date(2026, 0, 1),
    end: new Date(2026, 0, days),
  })

  it("buckets a month or less by day", () => {
    expect(granularityFor(span(1))).toBe("daily")
    expect(granularityFor(span(31))).toBe("daily")
  })

  it("buckets up to four months by week", () => {
    expect(granularityFor(span(32))).toBe("weekly")
    expect(granularityFor(span(123))).toBe("weekly")
  })

  it("buckets anything longer by month", () => {
    expect(granularityFor(span(124))).toBe("monthly")
  })
})

/* ── One call, one set of bounds ──────────────────────────────────────── */

describe("loadStatement — the shape of the load", () => {
  it("asks the rollup exactly once, whatever the scope", async () => {
    await load()
    expect(mockPnL).toHaveBeenCalledTimes(1)

    vi.clearAllMocks()
    mockPnL.mockResolvedValue(rollup() as never)
    await load({ storeId: "holly" })
    // The single-store figure is READ OUT of the all-stores answer. A second
    // call here is the bounds difference note 60 came back through.
    expect(mockPnL).toHaveBeenCalledTimes(1)
  })

  it("passes the range's own inclusive query bounds", async () => {
    await load()
    const bounds = toQueryBounds(range)
    expect(mockPnL).toHaveBeenCalledWith({
      startDate: bounds.startDate,
      endDate: bounds.endDate,
      granularity: "daily",
    })
  })

  it("states Monday-to-Sunday periods for a weekly load, the weeks `loadWeekStatements` uses", async () => {
    // 2026-01-01 (Thu) → 2026-02-28 (Sat): 59 days, so "weekly".
    const wide = { start: new Date(2026, 0, 1), end: new Date(2026, 1, 28) }
    await load({ range: wide })
    const arg = mockPnL.mock.calls[0][0]
    expect(arg.granularity).toBe("weekly")
    const periods = arg.periods ?? []
    expect(periods.length).toBeGreaterThan(2)
    // The first bucket is clipped to the range; every later one starts on a
    // Monday, and every one but the last ends on a Sunday.
    expect(periods[0].startDate.getTime()).toBe(toQueryBounds(wide).startDate.getTime())
    for (const p of periods.slice(1)) expect(p.startDate.getUTCDay()).toBe(1)
    for (const p of periods.slice(0, -1)) expect(p.endDate.getUTCDay()).toBe(0)
  })

  it("leaves daily and monthly bucketing to the rollup", async () => {
    await load()
    expect(mockPnL.mock.calls[0][0].periods).toBeUndefined()
  })

  it("takes an explicit granularity over the one its own range implies", async () => {
    // This is what keeps a comparison window on the SELECTED range's buckets.
    // A four-week `weekday` window derives "weekly" from itself, and a weekly
    // comparison drawn against daily bars is a chart comparing two things.
    await load({ granularity: "daily", range: { start: new Date(2026, 0, 1), end: new Date(2026, 2, 1) } })
    expect(mockPnL).toHaveBeenCalledWith(expect.objectContaining({ granularity: "daily" }))
  })

  it("throws with the rollup's own message, so a refusal reaches the reader", async () => {
    mockPnL.mockResolvedValue({ error: "P&L is restricted to owners" } as never)
    await expect(load()).rejects.toThrow("P&L is restricted to owners")
  })

  it("counts the days of the range it was asked for", async () => {
    const s = await load()
    expect(s.days).toBe(2)
  })

  it("carries the rollup's own rows and periods through", async () => {
    const s = await load()
    expect(s.rows).toEqual(rollup().consolidatedRows)
    expect(s.periods).toEqual(periods)
  })
})

/* ── The cascade ──────────────────────────────────────────────────────── */

describe("loadStatement — the lines", () => {
  it("reads commissions as gross less net-after-commissions, positive", async () => {
    const s = await load()
    expect(s.commissions).toBe(468)
  })

  it("takes occupancy from the rollup's own rent line", async () => {
    const s = await load()
    expect(s.occupancy).toBe(500)
  })

  it("takes other operating as the remainder of fixed costs after labour and rent", async () => {
    const s = await load()
    expect(s.otherOperating).toBe(200)
  })

  it("clamps other operating at zero rather than printing -$0.00", async () => {
    // fixedCosts is labour + rent + the rest, summed period by period. When
    // there IS no rest, the remainder is a float subtraction of two numbers
    // that are equal in theory and 1e-12 apart in practice — and a cascade of
    // positive subtractions renders that as "-$0.00".
    const drifted = kpis({ fixedCosts: 1900 + 500 - 1e-12 })
    mockPnL.mockResolvedValue(rollup({ combined: drifted, perStore: [store("holly", "Hollywood")] }) as never)
    const s = await load()
    expect(s.otherOperating).toBe(0)
    expect(Object.is(s.otherOperating, -0)).toBe(false)
  })

  it("subtracts to the bottom line the rollup states — the five lines and the sixth agree", async () => {
    const s = await load()
    const cascade =
      s.grossSales - s.commissions - s.cogsValue - s.laborValue - s.occupancy - s.otherOperating
    expect(cascade).toBeCloseTo(s.bottomLine, 6)
  })
})

/* ── marginPct ────────────────────────────────────────────────────────── */

describe("loadStatement — marginPct", () => {
  it("passes the rollup's margin through when there are sales", async () => {
    const s = await load()
    expect(s.marginPct).toBeCloseTo(2200 / 7468, 10)
  })

  it("is null with no sales, never 0", async () => {
    // Zero reads as break-even — a pre-open store spending on fit-out with no
    // revenue would print "0.0% margin", which is a score rather than an
    // absence. `format.ts` prints null as an em-dash.
    const flat = kpis({ grossSales: 0, netAfterCommissions: 0, marginPct: 0, bottomLine: -400 })
    mockPnL.mockResolvedValue(rollup({ combined: flat, perStore: [store("holly", "Hollywood", flat)] }) as never)
    const s = await load()
    expect(s.marginPct).toBeNull()
    expect(s.perStore[0].marginPct).toBeNull()
  })

  it("is null when the denominator is negative, for the same reason", async () => {
    // A range of pure refunds divides by a negative and prints a large
    // positive margin, which reads as a triumph. Same rule `primeCost` states.
    const refunds = kpis({ grossSales: -300, netAfterCommissions: -300, marginPct: 1.5, bottomLine: -450 })
    mockPnL.mockResolvedValue(rollup({ combined: refunds }) as never)
    const s = await load()
    expect(s.marginPct).toBeNull()
  })
})

/* ── Scoping ──────────────────────────────────────────────────────────── */

describe("loadStatement — scope", () => {
  const two = () =>
    rollup({
      storeCount: 2,
      combined: kpis({
        grossSales: 10000,
        netAfterCommissions: 9400,
        fixedCosts: 3400,
        bottomLine: 3200,
        marginPct: 3200 / 10000,
        cogsValue: 2600,
        cogsPct: 2600 / 10000,
        laborValue: 2500,
        laborPct: 2500 / 10000,
        rentValue: 700,
        rentPct: 700 / 10000,
      }),
      perStore: [
        store("holly", "Hollywood"),
        store("gln", "Glendale", {
          grossSales: 2532,
          netAfterCommissions: 2400,
          fixedCosts: 800,
          bottomLine: 1000,
          marginPct: 1000 / 2532,
          cogsValue: 400,
          cogsPct: 400 / 2532,
          laborValue: 600,
          laborPct: 600 / 2532,
          rentValue: 200,
          rentPct: 200 / 2532,
        }),
      ],
    })

  it("answers for the whole account when no store is selected", async () => {
    mockPnL.mockResolvedValue(two() as never)
    const s = await load()
    expect(s.grossSales).toBe(10000)
    expect(s.perStore.map((p) => p.storeId)).toEqual(["holly", "gln"])
    expect(s.storeNotFound).toBe(false)
  })

  it("reads a single store OUT of the all-stores answer, labour total included", async () => {
    // `getStorePnL` publishes no labour TOTAL — labour is one PnLRow among
    // twenty — so a single-store view that called it would have to re-derive
    // the figure the group total already has. This is why the scope is a
    // lookup rather than a second query.
    mockPnL.mockResolvedValue(two() as never)
    const s = await load({ storeId: "gln" })
    expect(s.grossSales).toBe(2532)
    expect(s.laborValue).toBe(600)
    expect(s.cogsValue).toBe(400)
    expect(s.occupancy).toBe(200)
    expect(s.perStore.map((p) => p.storeId)).toEqual(["gln"])
    expect(s.storeNotFound).toBe(false)
  })

  it("takes the selected store's own rows, not the consolidated ones", async () => {
    const detail = [{ code: "TOTAL_SALES", label: "Total Sales", values: [1266, 1266], percents: [1, 1] }]
    const r = two()
    r.perStore[1] = { ...r.perStore[1], rows: detail }
    mockPnL.mockResolvedValue(r as never)
    const s = await load({ storeId: "gln" })
    expect(s.rows).toEqual(detail)
  })

  it("says so, rather than falling back to the account, when the store is not in the rollup", async () => {
    mockPnL.mockResolvedValue(two() as never)
    const s = await load({ storeId: "nobody" })
    expect(s.storeNotFound).toBe(true)
    expect(s.grossSales).toBe(0)
    expect(s.marginPct).toBeNull()
    expect(s.perStore).toEqual([])
  })


  it("publishes EVERY store on the account, unfiltered by the selection", async () => {
    // The P&L's "By store" section lists all three stores while the rest of
    // the page is scoped to one — the prototype prints Hollywood, Glendale and
    // Van Nuys in that table whatever the switcher says. `perStore` is the
    // selection and cannot answer that; `allStores` is the same rollup's whole
    // answer, off the SAME call, because a second query is how two sections of
    // one page start disagreeing about how many stores there are.
    mockPnL.mockResolvedValue(two() as never)
    const s = await load({ storeId: "gln" })
    expect(s.perStore.map((p) => p.storeId)).toEqual(["gln"])
    expect(s.allStores.map((p) => p.storeId)).toEqual(["holly", "gln"])
    expect(mockPnL).toHaveBeenCalledTimes(1)
  })

  it("still lists the account's stores when the selected store is not one of them", async () => {
    // The scope is `no_match` and its lines are zeroed, but "which stores does
    // this account have" is still answered — that is the section that tells a
    // reader what they CAN look at.
    mockPnL.mockResolvedValue(two() as never)
    const s = await load({ storeId: "nobody" })
    expect(s.storeNotFound).toBe(true)
    expect(s.perStore).toEqual([])
    expect(s.allStores.map((p) => p.storeId)).toEqual(["holly", "gln"])
  })

  it("gives every store in `allStores` its own prime cost, on its own denominator", async () => {
    mockPnL.mockResolvedValue(two() as never)
    const s = await load({ storeId: "holly" })
    const gln = s.allStores.find((p) => p.storeId === "gln")
    expect(gln?.prime.primeValue).toBe(1000)
    expect(gln?.prime.primePct).toBeCloseTo(39.5, 1)
  })

  it("sums its per-store lines to its own headline (note 39)", async () => {
    mockPnL.mockResolvedValue(two() as never)
    const s = await load()
    const sum = (f: (p: Statement["perStore"][number]) => number) =>
      s.perStore.reduce((t, p) => t + f(p), 0)
    expect(sum((p) => p.grossSales)).toBeCloseTo(s.grossSales, 6)
    expect(sum((p) => p.cogsValue)).toBeCloseTo(s.cogsValue, 6)
    expect(sum((p) => p.laborValue)).toBeCloseTo(s.laborValue, 6)
    expect(sum((p) => p.occupancy)).toBeCloseTo(s.occupancy, 6)
    expect(sum((p) => p.bottomLine)).toBeCloseTo(s.bottomLine, 6)
  })

  it("carries each store's fixed-cost configuration flag", async () => {
    const r = two()
    r.perStore[1] = { ...r.perStore[1], fixedCostsConfigured: false }
    mockPnL.mockResolvedValue(r as never)
    const s = await load()
    expect(s.perStore.map((p) => p.fixedCostsConfigured)).toEqual([true, false])
  })
})

/* ── Prime ────────────────────────────────────────────────────────────── */

describe("loadStatement — prime", () => {
  it("comes from prime-cost.ts, on the statement's own denominator", async () => {
    const s = await load()
    expect(s.prime.primeValue).toBe(2200 + 1900)
    expect(s.prime.ceilingPct).toBe(PRIME_CEILING_PCT)
    expect(s.prime.primePct).toBeCloseTo(54.9, 1)
  })

  it("gives every store its own, on that store's denominator", async () => {
    const s = await load()
    expect(s.perStore[0].prime.primeValue).toBe(4100)
  })

  it("withholds every percentage when there is no denominator", async () => {
    const flat = kpis({ grossSales: 0, netAfterCommissions: 0, marginPct: 0, cogsValue: 0, cogsPct: 0, laborValue: 0, laborPct: 0 })
    mockPnL.mockResolvedValue(rollup({ combined: flat }) as never)
    const s = await load()
    expect(s.prime.primePct).toBeNull()
    expect(s.prime.overCeiling).toBe(false)
  })
})

/* ── Trailing windows ─────────────────────────────────────────────────── */

/**
 * The eight-week table's scope, which is the second way note 60 could come
 * back without a formula difference.
 *
 * `loadWeekStatements` reads N windows off ONE rollup call. The rollup's
 * `perPeriod` answers for the whole account whatever store the caller asked
 * for — `getAllStoresPnL` takes no `storeId` — so reading it for a selected
 * store put a correct single-store cascade above an eight-week table summing
 * every store on the account. These pin that the selected store's own
 * `perStore[].perPeriod` is what a scoped read returns.
 */
describe("loadWeekStatements — scope", () => {
  const windows = [
    { start: new Date(2026, 7, 10), end: new Date(2026, 7, 16), days: 7, partial: false },
    { start: new Date(2026, 7, 17), end: new Date(2026, 7, 19), days: 3, partial: true },
  ]

  /** The account-wide answer, deliberately unlike either store's. */
  const accountPeriod = kpis({
    grossSales: 10000,
    netAfterCommissions: 9400,
    fixedCosts: 3400,
    bottomLine: 3200,
    marginPct: 3200 / 10000,
    cogsValue: 2600,
    cogsPct: 2600 / 10000,
    laborValue: 2500,
    laborPct: 2500 / 10000,
    rentValue: 700,
    rentPct: 700 / 10000,
  })

  const glendale = {
    grossSales: 2532,
    netAfterCommissions: 2400,
    fixedCosts: 800,
    bottomLine: 1000,
    marginPct: 1000 / 2532,
    cogsValue: 400,
    cogsPct: 400 / 2532,
    laborValue: 600,
    laborPct: 600 / 2532,
    rentValue: 200,
    rentPct: 200 / 2532,
  }

  const twoStoreWeeks = () =>
    rollup({
      storeCount: 2,
      perStore: [store("holly", "Hollywood"), store("gln", "Glendale", glendale)],
      perPeriod: [accountPeriod, accountPeriod],
    })

  beforeEach(() => {
    mockPnL.mockResolvedValue(twoStoreWeeks() as never)
  })

  it("reads the SELECTED store's periods, not the account's", async () => {
    const weeks = await loadWeekStatements(windows, "gln")
    expect(weeks).toHaveLength(2)
    for (const w of weeks) {
      expect(w.grossSales).toBe(2532)
      expect(w.cogsValue).toBe(400)
      expect(w.laborValue).toBe(600)
      expect(w.bottomLine).toBe(1000)
    }
  })

  it("prices prime cost on the selected store's own denominator", async () => {
    const [week] = await loadWeekStatements(windows, "gln")
    // 400 food + 600 labour over 2532 of sales — not 2600 + 2500 over 10000.
    expect(week.prime.primePct).toBeCloseTo(39.5, 1)
  })

  it("still answers for the account when no store is selected", async () => {
    const weeks = await loadWeekStatements(windows, null)
    expect(weeks[0].grossSales).toBe(10000)
    expect(weeks[0].cogsValue).toBe(2600)
  })

  it("reports a selected store the rollup has no row for, rather than widening", async () => {
    const weeks = await loadWeekStatements(windows, "nobody")
    expect(weeks.every((w) => w.storeNotFound)).toBe(true)
    expect(weeks.every((w) => w.grossSales === 0)).toBe(true)
  })

  it("adds up each store's own four weekdays, so a store is set against itself (#483)", async () => {
    mockPnL.mockResolvedValue(rollup({
      storeCount: 2,
      perStore: [
        { ...store("holly", "Hollywood"), perPeriod: Array(4).fill(kpis()) },
        { ...store("gln", "Glendale", glendale), perPeriod: [kpis(glendale), kpis(glendale), kpis(glendale), kpis({ ...glendale, grossSales: 3000 })] },
      ],
      perPeriod: Array(4).fill(accountPeriod),
    }) as never)
    const all = await loadComparisonStatement({ range: { start: range.end, end: range.end }, mode: "weekday", storeId: null })
    expect(all!.perStore.map((s) => [s.storeId, s.grossSales, s.cogsValue])).toEqual([["holly", 4 * 7468, 8800], ["gln", 3 * 2532 + 3000, 1600]])
    expect(all!.perStore[1].cogsPct).toBeCloseTo(1600 / (3 * 2532 + 3000))
    const one = await loadComparisonStatement({ range: { start: range.end, end: range.end }, mode: "weekday", storeId: "gln" })
    expect(one!.perStore.map((s) => s.storeId)).toEqual(["gln"])
    expect(one!.perStore[0].grossSales).toBe(one!.grossSales)
  })

  it("carries each window's own day count and makes one rollup call", async () => {
    const weeks = await loadWeekStatements(windows, "gln")
    expect(weeks.map((w) => w.days)).toEqual([7, 3])
    expect(mockPnL).toHaveBeenCalledTimes(1)
  })
})

describe("the cascade on a window that took in less than nothing", () => {
  /**
   * Heavy refunds can net a window below zero. Dividing by that denominator
   * inverts every ratio's sign: a cost reads as a credit. `marginPct` was
   * already withheld on `<= 0`; the two cost percentages beside it came
   * through unguarded and carried the flipped sign onto the statement.
   */
  const refunded = {
    grossSales: -2_000,
    netAfterCommissions: -2_000,
    bottomLine: -9_000,
    marginPct: -9_000 / -2_000, // 4.5 — the flip, as the rollup hands it over
    cogsValue: 3_000,
    cogsPct: 3_000 / -2_000,
    laborValue: 4_000,
    laborPct: 4_000 / -2_000,
  }

  it("withholds the margin and refuses the flipped cost percentages", async () => {
    mockPnL.mockResolvedValue(
      rollup({
        combined: kpis(refunded),
        perStore: [store("holly", "Hollywood", refunded)],
      }) as never,
    )
    const s = await load()
    expect(s.marginPct).toBeNull()
    // Not 4.5, and not −1.5 and −2.0: there is no revenue for these to be a
    // percentage of.
    expect(s.cogsPct).toBe(0)
    expect(s.laborPct).toBe(0)
  })

  it("still reports the dollars, which are real", async () => {
    mockPnL.mockResolvedValue(
      rollup({
        combined: kpis(refunded),
        perStore: [store("holly", "Hollywood", refunded)],
      }) as never,
    )
    const s = await load()
    expect(s.grossSales).toBe(-2_000)
    expect(s.cogsValue).toBe(3_000)
    expect(s.bottomLine).toBe(-9_000)
  })
})
