import { describe, it, expect, vi, beforeEach } from "vitest"

// Imports @/lib/prisma at load, which throws without DATABASE_URL (CI).
vi.mock("@/lib/counter/adapters/elapsed-compare", () => ({ loadPartDay: vi.fn(async () => null) }))
vi.mock("@/lib/counter/adapters/checks-need", () => ({ loadChecksNeeds: vi.fn(async () => []) }))
vi.mock("@/lib/counter/labor-leaks", () => ({ loadTimeRecordsNeed: vi.fn(async () => null), loadLeakLedger: vi.fn() }))
vi.mock("@/app/actions/store/crud-actions", () => ({ getStores: vi.fn() }))
vi.mock("@/app/actions/store/pnl-actions", () => ({ getAllStoresPnL: vi.fn() }))
vi.mock("@/app/actions/invoice-actions", () => ({ getInvoiceSummary: vi.fn() }))
vi.mock("@/app/actions/splh-actions", () => ({ getSplhSeries: vi.fn() }))
vi.mock("@/app/actions/alerts/inbox-actions", () => ({ getAlertInbox: vi.fn() }))
vi.mock("@/app/actions/forecasts/revenue-forecast-actions", () => ({
  getRevenueForecast: vi.fn(),
}))
// Both of these import `@/lib/prisma` at module load; mocking them keeps the
// adapter importable without a DATABASE_URL, which is the same reason the
// adapter takes an accountId instead of fetching its own session.
vi.mock("@/app/actions/ratings/ratings-actions", () => ({ getRatingsSummary: vi.fn() }))
vi.mock("@/lib/counter/channel-mix", () => ({
  loadChannelMix: vi.fn(),
  // The per-store readings now come from ONE query that keeps the rows
  // partitioned, rather than N calls to loadChannelMix — see
  // `loadChannelMixByStore`. Mocked alongside its sibling so this suite keeps
  // asserting the SHAPE the section produces rather than how many round trips
  // it took to build it.
  loadChannelMixByStore: vi.fn(),
}))
vi.mock("@/lib/counter/targets", () => ({ loadStripTargets: vi.fn() }))
/*
 * Both reach Prisma at MODULE LOAD (`@/lib/prisma` throws without
 * `DATABASE_URL`), which is why they are mocked at the module boundary rather
 * than stubbed per test: an unmocked import here does not fail one assertion,
 * it fails the whole file's import and reports "no tests".
 */
vi.mock("@/lib/counter/labor-week", () => ({ loadLaborWeek: vi.fn() }))
vi.mock("@/lib/counter/adapters/feed-health", () => ({ getFeedHealth: vi.fn() }))
/*
 * The Overview made plain reads the P&L adapter's own `plain` section, so its
 * money is the P&L's. Mocked at that boundary: the counts below are about the
 * Overview's own rollups, and the P&L adapter has its own suite.
 */
vi.mock("@/lib/counter/adapters/pnl", () => ({ getPnlSectionPromises: vi.fn() }))
/*
 * The saved wrappers (`./overview-reads`) import the Redis cache, which reaches
 * Prisma at load. Passed straight through to the mocked reads here: what they
 * save is `tests/lib/counter/adapters/overview-reads.test.ts`'s business.
 */
vi.mock("@/lib/counter/adapters/overview-reads", async () => {
  const { getAlertInbox } = await import("@/app/actions/alerts/inbox-actions")
  const { getRatingsSummary } = await import("@/app/actions/ratings/ratings-actions")
  const { loadTimeRecordsNeed } = await import("@/lib/counter/labor-leaks")
  return {
    savedAlertInbox: ({ storeId }: { storeId: string | null }) => getAlertInbox({ storeId }),
    savedRatingsSummary: ({ storeId }: { storeId: string | null }) => getRatingsSummary({ storeId }),
    savedTimeRecordsNeed: (input: Parameters<typeof loadTimeRecordsNeed>[0]) => loadTimeRecordsNeed(input),
  }
})

import { getStores } from "@/app/actions/store/crud-actions"
import { getAllStoresPnL } from "@/app/actions/store/pnl-actions"
import { getInvoiceSummary } from "@/app/actions/invoice-actions"
import { getSplhSeries } from "@/app/actions/splh-actions"
import { getAlertInbox } from "@/app/actions/alerts/inbox-actions"
import { getRevenueForecast } from "@/app/actions/forecasts/revenue-forecast-actions"
import { getRatingsSummary } from "@/app/actions/ratings/ratings-actions"
import { loadChannelMix, loadChannelMixByStore } from "@/lib/counter/channel-mix"
import { loadStripTargets } from "@/lib/counter/targets"
import { loadLaborWeek } from "@/lib/counter/labor-week"
import { getFeedHealth } from "@/lib/counter/adapters/feed-health"
import { getPnlSectionPromises } from "@/lib/counter/adapters/pnl"
import { ready as readySection } from "@/lib/counter/section-data"
import { plainFixture } from "../../../app/fixtures/pnl-plain"
import { toQueryBounds, trailingWeeks } from "@/lib/counter/date-range"
import { PRIME_CEILING_PCT } from "@/lib/counter/prime-cost"
import { dataOf, hasData } from "@/lib/counter/section-data"
import {
  getOverviewSections,
  type OverviewSections,
  type StripCell,
} from "@/lib/counter/adapters/overview"

/* ── Fixtures ─────────────────────────────────────────────────────────── */

const range = { start: new Date(2026, 7, 18), end: new Date(2026, 7, 19) }
const accountId = "acct_1"
// Task 3c (A-R19): `toQueryBounds` now rebuilds the local calendar day as a
// UTC instant, so `range.start`'s raw local-midnight `Date` is no longer the
// same instant as the primary window's queried `startDate`. Tests below that
// need to tell the "primary" load apart from the "comparison" load by their
// bound must compare against THIS, not against `range.start` directly.
const primaryStart = toQueryBounds(range).startDate

/** Two daily buckets: $4,000 then $3,468. COGS $2,200, labour $1,900. */
function pnlRows() {
  return [
    { code: "TOTAL_SALES", label: "Total Sales", values: [4000, 3468], percents: [1, 1] },
    { code: "6100", label: "Cost of Goods Sold", values: [-1200, -1000], percents: [-0.3, -0.288] },
    { code: "6200", label: "Labor", values: [-1000, -900], percents: [-0.25, -0.26] },
  ]
}

function pnl(overrides: Record<string, unknown> = {}) {
  const kpis = {
    grossSales: 7468,
    netAfterCommissions: 7000,
    fixedCosts: 1900,
    bottomLine: 3368,
    marginPct: 0.45,
    cogsValue: 2200,
    cogsPct: 2200 / 7468,
    laborValue: 1900,
    laborPct: 1900 / 7468,
    rentValue: 0,
    rentPct: 0,
  }
  // Four entries because a `weekday` comparison asks for four windows, and
  // each one is a whole occurrence of this fixture's trade — see
  // `loadComparisonStatement`. The other comparisons read one.
  const perPeriod = [kpis, kpis, kpis, kpis]
  return {
    storeCount: 2,
    combined: kpis,
    perStore: [
      {
        storeId: "holly",
        storeName: "Hollywood",
        ...kpis,
        channelMix: [],
        fixedCostsConfigured: true,
        rows: pnlRows(),
        perPeriod,
      },
    ],
    perPeriod,
    consolidatedRows: pnlRows(),
    periods: [
      { label: "Tue Aug 18", startDate: range.start, endDate: range.start, days: 1, isPartial: false },
      { label: "Wed Aug 19", startDate: range.end, endDate: range.end, days: 1, isPartial: false },
    ],
    ...overrides,
  }
}

const HOLLY = {
  id: "holly",
  name: "Hollywood",
  lifecycleStage: "ready",
  openedAt: new Date(2024, 0, 1),
  fixedMonthlyRent: 12000,
  fixedMonthlyLabor: 40000,
  targetCogsPct: 28.5,
}
const GLENDALE = {
  id: "glendale",
  name: "Glendale",
  lifecycleStage: "pre_open",
  openedAt: null,
  fixedMonthlyRent: null,
  fixedMonthlyLabor: 30000,
  targetCogsPct: null,
}

function splhSeries() {
  return [
    {
      storeId: "holly",
      storeName: "Hollywood",
      blendedRate: 21.5,
      daysCovered: 2,
      daysMissingHours: 0,
      points: [
        { date: "2026-08-18", label: "Tue 18", weekday: 2, netSales: 4000, laborHours: 56, splh: 71.4, targetSplh: null, earnedHours: null, varianceHours: null, varianceDollars: null, status: "unknown" },
        { date: "2026-08-19", label: "Wed 19", weekday: 3, netSales: 3468, laborHours: 50, splh: 69.4, targetSplh: null, earnedHours: null, varianceHours: null, varianceDollars: null, status: "unknown" },
      ],
    },
  ]
}

const NO_TARGETS = {
  orders: null, ticket: null, foodCost: null,
  labor: null, prime: null, marketplaceFees: null,
}

const CHANNELS = [
  { channel: "house", net: 4000, orders: 160, commission: 0, ticket: 25 },
  { channel: "doordash", net: 2000, orders: 80, commission: 500, ticket: 25 },
  // No rate column exists for Grubhub. Task 1 carries the null through rather
  // than reporting a marketplace that works for free.
  { channel: "grubhub", net: 1468, orders: 60, commission: null, ticket: 24.47 },
]

const RATINGS = {
  windowDays: 30, stale: false, latestReviewAt: new Date(2026, 7, 24),
  count: 142, average: 4.62, lowCount: 1, distribution: [1, 0, 4, 30, 107],
  deltaVsPrior: null, byPlatform: [], recent: [],
}

const INVOICES = {
  totalSpend: 63203, invoiceCount: 34, avgInvoiceTotal: 1858.9,
  pendingReviewCount: 6, pendingReviewTotal: 2140, vendorCount: 12,
  spendByVendor: [], spendByCategory: [],
}

function inbox(alerts: unknown[] = []) {
  return {
    ok: true,
    data: {
      alerts,
      counts: { open: alerts.length, critical: 0, watch: 0, info: 0 },
      stores: [{ id: "holly", name: "Hollywood" }],
    },
  }
}

function alert(over: Record<string, unknown> = {}) {
  return {
    id: "a1", storeId: "holly", storeName: "Hollywood",
    source: "PRICE_DELTA", target: "INGREDIENT", targetId: "beef",
    severity: "CRITICAL", status: "OPEN",
    title: "Ground beef is up in three weeks", body: "$4.12 to $4.86 per lb",
    occurredOn: new Date(Date.UTC(2026, 7, 19)),
    detectedAt: new Date(), explanation: null,
    ...over,
  }
}

function forecast(days: unknown[]) {
  return {
    ok: true,
    data: {
      storeId: null, storeName: "All stores", generatedAt: new Date(),
      recentMape: 7.1, days, openedAt: null,
    },
  }
}

/** Everything green. Individual tests override one mock at a time. */
function happyPath() {
  vi.mocked(getStores).mockResolvedValue([HOLLY, GLENDALE] as never)
  vi.mocked(getAllStoresPnL).mockResolvedValue(pnl() as never)
  vi.mocked(getInvoiceSummary).mockResolvedValue(INVOICES as never)
  vi.mocked(getSplhSeries).mockResolvedValue(splhSeries() as never)
  vi.mocked(getAlertInbox).mockResolvedValue(inbox([alert()]) as never)
  vi.mocked(getRevenueForecast).mockResolvedValue(forecast([]) as never)
  vi.mocked(getRatingsSummary).mockResolvedValue(RATINGS as never)
  vi.mocked(loadChannelMix).mockResolvedValue(CHANNELS as never)
  // Every operational store reads the same fixture, which is what the N-call
  // version produced too.
  vi.mocked(loadChannelMixByStore).mockResolvedValue(
    new Map([
      ["holly", CHANNELS],
      ["glendale", CHANNELS],
    ]) as never,
  )
  vi.mocked(loadStripTargets).mockResolvedValue(NO_TARGETS as never)
  vi.mocked(getPnlSectionPromises).mockReturnValue({
    plain: Promise.resolve(readySection(PNL_PLAIN)),
  } as never)
  // No Harri rows is this database's actual state, and the state the SPLH
  // lead's `no_labor_synced` branch is for. A test that wants the schedule
  // half overrides it.
  vi.mocked(loadLaborWeek).mockResolvedValue({ days: [], roles: [], overtimeCost: 0 } as never)
  vi.mocked(getFeedHealth).mockResolvedValue([] as never)
}

const PNL_PLAIN = plainFixture(trailingWeeks(new Date(2026, 7, 19), 8), ["holly", "glendale"])

const load = (over: Partial<Parameters<typeof getOverviewSections>[0]> = {}) =>
  getOverviewSections({ range, storeId: null, accountId, ...over })

function cell(s: OverviewSections, label: string): StripCell | undefined {
  return hasData(s.strip) ? s.strip.data.find((c) => c.label === label) : undefined
}

/* ── Tests ────────────────────────────────────────────────────────────── */

describe("getOverviewSections", () => {
  beforeEach(() => {
    vi.resetAllMocks()
    happyPath()
  })

  it("returns every section the page composes, named", async () => {
    const s = await load()
    for (const key of [
      "sales", "splh", "strip", "verdict", "moving", "needsYou",
      "salesChart", "splhChart", "stores", "comparison", "channels", "invoices",
      "ratings",
    ]) {
      expect(s[key as keyof OverviewSections]).toBeDefined()
    }
  })

  it("asks getSplhSeries for the SELECTED range, not a trailing window", async () => {
    await load()
    const [granularity, passedRange] = vi.mocked(getSplhSeries).mock.calls[0]
    expect(granularity).toBe("day")
    // `toQueryBounds` — UTC-anchored (task 3c): the end bound is 23:59:59
    // UTC on the last day, because a query filtering on local midnight drops
    // the whole of it.
    expect(passedRange).toEqual(toQueryBounds(range))
  })

  it("scopes sales per labour hour to the range and publishes no invented floor", async () => {
    const s = await load()
    expect(s.splh.status).toBe("ready")
    if (!hasData(s.splh)) throw new Error("splh")
    // (4000 + 3468) / (56 + 50) — total net over total hours, never the mean
    // of the daily ratios.
    expect(s.splh.data.value).toBeCloseTo(7468 / 106, 6)
    /*
     * The prototype's SPLH_FLOOR = 68.00 exists nowhere in the schema, so the
     * figure is never drawn against a target — `reference` is either null or a
     * BAND, and a band carries `lo`/`hi` and no `target`. That is the whole
     * distinction: a usual range describes the past, a floor would claim
     * somebody set one.
     */
    expect(s.splh.data.reference?.target).toBeUndefined()
    expect(s.splh.data.series).toEqual([71.4, 69.4])
    // The caption always opens with the hours the quotient was taken on.
    expect(s.splh.data.caption).toMatch(/^106 hours worked/)
  })

  it("never marks needsYou owed — getAlertInbox has been in the tree since F21", async () => {
    const s = await load()
    expect(s.needsYou.status).toBe("ready")
    if (!hasData(s.needsYou)) throw new Error("needsYou")
    expect(s.needsYou.data[0].title).toBe("Ground beef is up in three weeks")
    expect(s.needsYou.data[0].tone).toBe("bad")

    // An empty inbox is a real state — nothing needs you — not owed work.
    vi.mocked(getAlertInbox).mockResolvedValue(inbox([]) as never)
    expect((await load()).needsYou.status).toBe("empty")

    // And a refused inbox is a failure the reader must see, still not owed.
    vi.mocked(getAlertInbox).mockResolvedValue({ ok: false, error: "unauthorized" } as never)
    expect((await load()).needsYou.status).toBe("failed")
  })

  it("gives a pre-open store a card shape with no net-sales field at all", async () => {
    const s = await load()
    if (!hasData(s.stores)) throw new Error("stores")
    const glendale = s.stores.data.find((c) => c.id === "glendale")
    if (!glendale) throw new Error("glendale")
    expect(glendale.kind).toBe("pre_open")
    // Note 33: the em-dash table is what the design deleted. The union makes
    // the absence structural — there is no key to read, null or otherwise.
    expect("grossSales" in glendale).toBe(false)
    expect("orders" in glendale).toBe(false)
    expect("ticket" in glendale).toBe(false)
    expect("series" in glendale).toBe(false)
    if (glendale.kind !== "pre_open") throw new Error("kind")
    // What it DOES have: real, from the store's own file.
    expect(glendale.missingFromFile).toEqual(["Rent", "Food cost target", "Opening date"])
    expect(glendale.opensOn).toBeNull()

    const holly = s.stores.data.find((c) => c.id === "holly")
    if (holly?.kind !== "trading") throw new Error("holly")
    expect(holly.grossSales).toBe(7468)
    expect(holly.orders).toBe(300)
    // The P&L's bottom line, not sales less app fees.
    expect(holly.kept).toBe(3368)
  })

  it("gives a trading card its own channel rows, so its drawer is not a second query", async () => {
    const s = await load()
    if (!hasData(s.stores)) throw new Error("stores")
    const holly = s.stores.data.find((c) => c.id === "holly")
    if (holly?.kind !== "trading") throw new Error("holly")
    // The same readings the strip's orders and ticket came from — one call per
    // store, not one call per drawer.
    expect(holly.channels.map((c) => c.id)).toEqual(["house", "doordash", "grubhub"])
    // Task 8: commission and ticket now pass through from the mix's own
    // reading — store-rate × gross, not a trade-average constant.
    expect(holly.channels[0]).toEqual({ id: "house", net: 4000, orders: 160, commission: 0, ticket: 25 })
    expect(holly.channels[1]).toMatchObject({
      id: "doordash", net: 2000, orders: 80,
      commission: 500, ticket: 25,
    })
  })

  it("maps the lifecycle stage in ONE place, and a warming-up store still trades", async () => {
    const s = await load()
    if (!hasData(s.stores)) throw new Error("stores")
    const holly = s.stores.data.find((c) => c.id === "holly")
    if (holly?.kind !== "trading") throw new Error("holly")
    expect(holly.stage).toBe("trading")
  })

  it("renders a channel with zero orders as a null ticket, never $0.00", async () => {
    vi.mocked(loadChannelMix).mockResolvedValue([
      { channel: "house", net: 4000, orders: 160, commission: 0, ticket: 25 },
      { channel: "grubhub", net: 0, orders: 0, commission: null, ticket: null },
    ] as never)
    const s = await load()
    if (!hasData(s.channels)) throw new Error("channels")
    const grubhub = s.channels.data.find((c) => c.channel === "grubhub")
    expect(grubhub?.ticket).toBeNull()
    // And the null commission is carried through, not coalesced to a zero that
    // would claim Grubhub works for free.
    expect(grubhub?.commission).toBeNull()
  })

  it("keeps a figure with no published target free of a bullet reference", async () => {
    const s = await load()
    // Five of six publish nothing (Task 1 Step 4). A bullet asserts somebody
    // set this benchmark; nobody did.
    for (const label of ["Orders", "Average order", "Labor", "App fees"]) {
      const c = cell(s, label)
      expect(c, label).toBeDefined()
      expect(c?.reference?.target, label).toBeUndefined()
      expect(c?.reference?.lo, label).toBeUndefined()
    }
    // Food cost is bare too when the store has no plan set.
    expect(cell(s, "Food cost")?.reference?.target).toBeUndefined()

    // The one published reference the schema has turns exactly one bullet on.
    vi.mocked(loadStripTargets).mockResolvedValue({
      ...NO_TARGETS,
      foodCost: { kind: "target", value: 28.5, better: "low" },
    } as never)
    const withPlan = await load()
    expect(cell(withPlan, "Food cost")?.reference?.target).toBe(28.5)
    expect(cell(withPlan, "Orders")?.reference?.target).toBeUndefined()
  })

  it("prints a food-cost delta from plan the reader can derive from the rounded figure beside it", async () => {
    // cogsPct 0.2844 → unrounded 28.44 (28.439999999999998, floating-point
    // noise and all). Round once, at the figure: 28.4. The delta beside a
    // printed 28.4% must be 28.4 − 29.0 = −0.6, not a delta computed from the
    // unrounded 28.44.
    vi.mocked(getAllStoresPnL).mockResolvedValue(
      pnl({ combined: { ...pnl().combined, cogsValue: 2844, cogsPct: 2844 / 10000 } }) as never,
    )
    vi.mocked(loadStripTargets).mockResolvedValue({
      ...NO_TARGETS,
      foodCost: { kind: "target", value: 29.0, better: "low" },
    } as never)
    const s = await load()
    const food = cell(s, "Food cost")
    expect(food?.value).toBe("28.4%")
    expect(food?.delta).toBe("0.6 points under plan")
  })

  it("says 'on plan' when the rounded figure ties the plan", async () => {
    // cogsPct 0.2899 → unrounded 28.99, which rounds to the same 29.0% the
    // plan publishes. The unrounded delta (28.99 − 29.0 = −0.01) prints as
    // the nonsensical "-0.0" beside two figures that read identically;
    // derived from the rounded 29.0 the delta is a clean "0.0".
    vi.mocked(getAllStoresPnL).mockResolvedValue(
      pnl({ combined: { ...pnl().combined, cogsValue: 2899, cogsPct: 2899 / 10000 } }) as never,
    )
    vi.mocked(loadStripTargets).mockResolvedValue({
      ...NO_TARGETS,
      foodCost: { kind: "target", value: 29.0, better: "low" },
    } as never)
    const s = await load()
    const food = cell(s, "Food cost")
    expect(food?.value).toBe("29.0%")
    expect(food?.delta).toBe("on plan")
  })

  it("takes the prime cell's ceiling from primeCost, never from loadStripTargets", async () => {
    const s = await load()
    const prime = cell(s, "Food and labor")
    // `loadStripTargets` returned `prime: null` — and the cell is STILL judged,
    // because 60% is the trade's published benchmark and prime-cost.ts owns it.
    // If this ever reads `undefined`, somebody deleted PRIME_CEILING_PCT or
    // wired the cell to targets.ts. Read the module comment before "fixing" it.
    expect(prime?.reference?.target).toBe(PRIME_CEILING_PCT)
    expect(vi.mocked(loadStripTargets).mock.results.length).toBeGreaterThan(0)
  })

  it("names what the app-fees figure excludes rather than counting it at zero", async () => {
    const s = await load()
    const fees = cell(s, "App fees")
    /*
     * What the apps took, over the channels that publish a rate and no others:
     * $500 on DoorDash's own $2,000. Grubhub publishes no rate, so
     * it is out of BOTH sides of the quotient rather than folded in at a
     * commission of zero, which would be the claim that it works for free.
     */
    expect(fees?.delta).toBe("25.0% of app sales")
    expect(fees?.caption).toBe("not counting Grubhub")
    // App sales only: 500 / 2000, not 500 / 6000 with in-house folded in.
    expect(fees?.value).toBe("$500")
    // `.strip .band` is a 9px mono line with `white-space:nowrap` and a
    // six-track strip cell holds about 31 characters. A caption that
    // overflows its own cell is not a caption.
    expect((fees?.caption ?? "").length).toBeLessThanOrEqual(31)
  })

  it("draws the sales chart from the SAME rollup as the headline, bucket by bucket", async () => {
    const s = await load()
    if (!hasData(s.salesChart) || !hasData(s.sales)) throw new Error("chart")
    const bars = s.salesChart.data.series[0].data
    expect(bars).toEqual([4000, 3468])
    // Note 39: a total is the sum of the series drawn beside it.
    expect(bars.reduce<number>((t, v) => t + (v ?? 0), 0)).toBe(s.sales.data.grossSales)
  })

  it("draws no comparison line and claims no delta when the reader switched it off", async () => {
    const s = await load()
    expect(s.salesChart.status).toBe("ready")
    if (!hasData(s.salesChart) || !hasData(s.sales)) throw new Error("chart")
    expect(s.salesChart.data.series).toHaveLength(1)
    expect(s.sales.data.comparison).toBe("no comparison set")
    // ...and it says so in the MUTED tone, not the tone of a rise. `.headline
    // .d` / `.mhead .d` paint var(--good) unclassed, so "no comparison set"
    // unclassed is an absence rendered as good news.
    expect(s.sales.data.comparisonTone).toBe("is-flat")
    // The comparison rollup is never even queried.
    expect(vi.mocked(getAllStoresPnL)).toHaveBeenCalledTimes(1)
  })

  it("tones the head figure's delta, so a fall does not read as good news", async () => {
    // The defect this closes was visible in the browser on both surfaces: net
    // sales down 37.2% printed "▼ 37.2% vs the prior period" in var(--good).
    // The sheet gained the rule (an extractor CORRECTIONS entry); the tone
    // itself is a JUDGEMENT ABOUT THE FIGURE and is decided here, which is why
    // it is asserted here.
    const cmpAt = (previous: number) => {
      vi.mocked(getAllStoresPnL).mockImplementation(async (input) =>
        (input.startDate.getTime() < primaryStart.getTime()
          ? pnl({ combined: { ...pnl().combined, grossSales: previous } })
          : pnl()) as never,
      )
      return load({ comparisonId: "prev" })
    }

    // pnl()'s own gross sales is the "now" side; a bigger previous is a fall.
    const down = await cmpAt(20000)
    if (!hasData(down.sales)) throw new Error("down")
    expect(down.sales.data.comparison).toMatch(/^▼/)
    expect(down.sales.data.comparisonTone).toBe("is-down")

    const up = await cmpAt(1000)
    if (!hasData(up.sales)) throw new Error("up")
    expect(up.sales.data.comparison).toMatch(/^▲/)
    // A rise is the DEFAULT and carries no class — the prototype's own choice,
    // and the reason `DeltaTone` has no "is-up".
    expect(up.sales.data.comparisonTone).toBeUndefined()
  })

  it("reads the comparison off its own rollup when one is asked for", async () => {
    vi.mocked(getAllStoresPnL).mockImplementation(async (input) =>
      (input.startDate.getTime() < primaryStart.getTime()
        ? pnl({ combined: { ...pnl().combined, grossSales: 7000 } })
        : pnl()) as never,
    )
    const s = await load({ comparisonId: "prev" })
    expect(vi.mocked(getAllStoresPnL)).toHaveBeenCalledTimes(2)
    if (!hasData(s.sales) || !hasData(s.salesChart)) throw new Error("cmp")
    expect(s.sales.data.comparison).toBe("▲ 6.7% vs the prior period")
    expect(s.salesChart.data.series[1].dash).toBe(true)
  })

  it("builds the comparison table from the rollup it already loaded, not a second query", async () => {
    vi.mocked(getAllStoresPnL).mockImplementation(async (input) =>
      (input.startDate.getTime() < primaryStart.getTime()
        ? pnl({ combined: { ...pnl().combined, grossSales: 7000 } })
        : pnl()) as never,
    )
    const s = await load({ comparisonId: "prev" })
    if (!hasData(s.comparison)) throw new Error("comparison")
    expect(s.comparison.data.map((r) => r.figure)).toEqual([
      "Sales",
      "Food cost",
      "Labor",
      "Food and labor",
    ])
    const net = s.comparison.data[0]
    expect([net.now, net.then, net.change]).toEqual(["$7,468", "$7,000", "\u25b2 6.7%"])
    // Nothing was asked about the comparison window except the P&L: the
    // prototype's orders / ticket / SPLH rows would each be a second round
    // trip for a drawer that starts closed.
    expect(vi.mocked(loadChannelMix)).not.toHaveBeenCalledWith(
      expect.objectContaining({ range: expect.objectContaining({ end: expect.anything() }), comparison: true }),
    )
    expect(vi.mocked(getSplhSeries)).toHaveBeenCalledTimes(1)
  })

  it("marks a cost that went UP as the bad direction, and leaves one that fell alone", async () => {
    vi.mocked(getAllStoresPnL).mockImplementation(async (input) =>
      (input.startDate.getTime() < primaryStart.getTime()
        ? // Same sales, less COGS: this range's food cost is HIGHER.
          pnl({ combined: { ...pnl().combined, cogsValue: 1800, cogsPct: 1800 / 7468 } })
        : pnl()) as never,
    )
    const s = await load({ comparisonId: "prev" })
    if (!hasData(s.comparison)) throw new Error("comparison")
    const food = s.comparison.data.find((r) => r.figure === "Food cost")
    expect(food?.bad).toBe(true)
    expect(food?.change).toContain("pts")
  })

  it("drops the Food and Prime comparison rows when EITHER side has no food cost posted", async () => {
    // A side with sales and no COGS reads a 0.0% food cost: against a real
    // 29% the row printed a 29-point improvement nobody made.
    for (const missing of ["then", "now"] as const) {
      vi.mocked(getAllStoresPnL).mockImplementation(async (input) => {
        const isThen = input.startDate.getTime() < primaryStart.getTime()
        return (isThen === (missing === "then")
          ? pnl({ combined: { ...pnl().combined, cogsValue: 0, cogsPct: 0 } })
          : pnl()) as never
      })
      const s = await load({ comparisonId: "prev" })
      if (!hasData(s.comparison)) throw new Error("comparison")
      expect(s.comparison.data.map((r) => r.figure)).toEqual(["Sales", "Labor"])
    }
  })

  it("labels a partial food cost on the Food and Prime cells, in the plain page's words", async () => {
    vi.mocked(getAllStoresPnL).mockResolvedValue(
      pnl({ combined: { ...pnl().combined, cogsMissingDays: 1, uncostedSales: 7468 * 0.05 } }) as never,
    )
    const s = await load()
    expect(cell(s, "Food cost")?.caption).toContain("partial · 1 day with no food cost · 5% of sales not fully costed")
    expect(cell(s, "Food and labor")?.caption).toContain("partial · 1 day with no food cost")
  })

  it("divides the weekday comparison's four occurrences before reading them against one period", async () => {
    // `comparisonWindows("weekday")` returns FOUR windows, each the length of
    // the range, and the loader sums them — so a fixture answering $7,468 per
    // window is four occurrences of $7,468, and the divisor turns that back
    // into one. Undivided, every weekday comparison would report this range as
    // down 75%.
    //
    // The four used to be loaded as their contiguous HULL, one window 22 days
    // wide for a single day, with the same divisor applied to it.
    vi.mocked(getAllStoresPnL).mockImplementation(async () => pnl() as never)
    const s = await load({ comparisonId: "weekday" })
    if (!hasData(s.comparison)) throw new Error("comparison")
    const net = s.comparison.data[0]
    expect(net.then).toBe("$7,468")
    expect(net.change).toBe("flat")
  })

  it("has nothing to compare when the reader turned the comparison off", async () => {
    const s = await load()
    expect(s.comparison.status).toBe("empty")
  })

  it("reads guest ratings on their OWN window, not the page's range", async () => {
    const s = await load()
    if (!hasData(s.ratings)) throw new Error("ratings")
    // Pre-formatted here: a page never formats a number, and a star average
    // has no formatter in @/lib/counter/format.
    expect(s.ratings.data.average).toBe("4.6")
    expect(s.ratings.data.windowDays).toBe(30)
    // A review arrives days after the meal, so a one-day range would show an
    // empty tile about a restaurant with 142 reviews.
    expect(vi.mocked(getRatingsSummary)).toHaveBeenCalledWith({ storeId: null })
  })

  it("says the ratings tile is empty rather than printing a 0.0 nobody earned", async () => {
    vi.mocked(getRatingsSummary).mockResolvedValue({
      ...RATINGS, count: 0, average: null,
    } as never)
    const s = await load()
    expect(s.ratings.status).toBe("empty")
  })

  it("derives the verdict from a breach, and owes one when nothing is judged", async () => {
    // grossSales 7468, cogs 2200 + labour 1900 = 4100 → 54.9% prime, under the
    // 60% ceiling, and no other figure is judged.
    const s = await load()
    expect(s.verdict.status).toBe("ready")
    if (!hasData(s.verdict)) throw new Error("verdict")
    /*
     * "No schedule for these days", not "everything is inside its plan".
     *
     * `loadLaborWeek` is mocked to no days, so hours are posted (the SPLH
     * series has them) and no shift is published for the range. That is the
     * verdict reading the SCHEDULE first, which is the point of it: a
     * published schedule is a promise somebody made and therefore the only
     * thing on this page that can be broken. The same three-way answer the
     * Labor page gives, from the same `scheduleHeld` predicate.
     */
    expect(s.verdict.data.tone).toBe("warn")
    expect(s.verdict.data.headline).toBe("No schedule for these days")

    // Push food cost over a published plan and the sentence names THAT figure.
    vi.mocked(loadStripTargets).mockResolvedValue({
      ...NO_TARGETS,
      foodCost: { kind: "target", value: 20, better: "low" },
    } as never)
    const breached = await load()
    if (!hasData(breached.verdict)) throw new Error("breached")
    expect(breached.verdict.data.tone).toBe("bad")
    expect(breached.verdict.data.body).toContain("Food cost")
    expect(breached.verdict.data.action?.href).toBe("/dashboard/cogs")

    /*
     * With no sales there is no prime cost, nothing publishes anything else,
     * AND no hours are posted — so there is not even a schedule to report on.
     * That is the only state with no verdict to write, and it says what is
     * missing instead of printing a cheerful sentence with no evidence.
     *
     * The SPLH series has to be cleared too, and that is not test bookkeeping:
     * hours posted against no published shift IS a verdict ("no published
     * schedule"), so leaving them in would be asserting that the page owes a
     * sentence it can in fact write.
     */
    vi.mocked(loadStripTargets).mockResolvedValue(NO_TARGETS as never)
    vi.mocked(getSplhSeries).mockResolvedValue([] as never)
    vi.mocked(getAllStoresPnL).mockResolvedValue(
      pnl({ combined: { ...pnl().combined, grossSales: 0, laborValue: 0 } }) as never,
    )
    /*
     * A SALES verdict, not an owed one and not an empty one.
     *
     * Nothing is judged and no hours are posted, but sales still happened and
     * the comparison still says whether they were good — so there is a real
     * sentence to write, and it closes by naming the half that is missing.
     *
     * `not_computed` would claim the verdict is "designed, not yet built",
     * which is false: it is built and unfed. `empty("no_labor_synced")` was
     * the other attempt, and it printed the identical paragraph the SPLH lead
     * figure two columns away was already printing — one head block saying one
     * thing twice.
     */
    const owed = await load()
    expect(owed.verdict.status).toBe("ready")
    if (!hasData(owed.verdict)) throw new Error("owed")
    expect(owed.verdict.data.body).toContain("No labor hours have come in")
    // No labour means no schedule to be over, so nothing claims a breach.
    expect(owed.verdict.data.headline).not.toContain("schedule")
  })

  it("writes invoices as money lines, and does not guess the line the schema cannot answer", async () => {
    const s = await load()
    if (!hasData(s.invoices)) throw new Error("invoices")
    // The prototype's own order (line 4351): received, what reached COGS,
    // what is still held up.
    expect(s.invoices.data.map((l) => l.label)).toEqual([
      "Received",
      "Checked",
      "Needs a look",
    ])
    expect(s.invoices.data[0].value).toBe("34 · $63,203")
    expect(s.invoices.data[2].tone).toBe("warn")
    // `.moneyline.total` is the heavy closing line, and the prototype's is
    // "Does not reconcile" — the one figure of the four this schema cannot
    // answer, because `getInvoiceSummary` never surfaces
    // `Invoice.reviewReasons`. So no line wears it: a bold rule under a line
    // that is not the bottom line is a shape that claims something.
    expect(s.invoices.data.some((l) => l.total)).toBe(false)
    expect(s.invoices.data.some((l) => /reconcile/i.test(l.label))).toBe(false)
    expect(s.invoices.data.some((l) => /reconcile/i.test(l.label))).toBe(false)
  })

  it("leaves labour and prime out entirely rather than printing a 0.0% nobody earned", async () => {
    vi.mocked(getAllStoresPnL).mockResolvedValue(
      pnl({ combined: { ...pnl().combined, laborValue: 0, laborPct: 0 } }) as never,
    )
    const s = await load()
    expect(cell(s, "Labor")).toBeUndefined()
    expect(cell(s, "Food and labor")).toBeUndefined()
    // The figures that ARE known still render.
    expect(cell(s, "Food cost")).toBeDefined()
    expect(cell(s, "Orders")).toBeDefined()
  })

  it("leaves food and prime out entirely rather than printing a 0.0% nobody achieved", async () => {
    /*
     * The mirror of the labour case above, and the one that was missing.
     * `cogsValue: 0` over a range with sales is a range whose DailyCogsItem
     * rows have not materialised — `getAllStoresPnL` logs a warning on this
     * exact test — and it printed "Food cost 0.0%" with a green bullet, plus a
     * prime cost of labour alone sitting under the 60% ceiling.
     */
    vi.mocked(getAllStoresPnL).mockResolvedValue(
      pnl({ combined: { ...pnl().combined, cogsValue: 0, cogsPct: 0 } }) as never,
    )
    const s = await load()
    expect(cell(s, "Food cost")).toBeUndefined()
    expect(cell(s, "Food and labor")).toBeUndefined()
    // The figures that ARE known still render.
    expect(cell(s, "Labor")).toBeDefined()
    expect(cell(s, "Orders")).toBeDefined()
  })

  it("keeps prime out when EITHER half of it is missing, because it is their sum", async () => {
    vi.mocked(getAllStoresPnL).mockResolvedValue(
      pnl({ combined: { ...pnl().combined, cogsValue: 0, cogsPct: 0, laborValue: 0, laborPct: 0 } }) as never,
    )
    const s = await load()
    expect(cell(s, "Food and labor")).toBeUndefined()
  })

  it("fails ONE section without taking the others down", async () => {
    vi.mocked(loadChannelMix).mockRejectedValue(new Error("Otter sync timed out"))
    const s = await load()
    expect(s.channels.status).toBe("failed")
    if (s.channels.status !== "failed") throw new Error("channels")
    expect(s.channels.error).toBe("Otter sync timed out")

    // Every other section still resolved, and the strip kept the three cells
    // that never needed the channel rollup.
    expect(s.sales.status).toBe("ready")
    expect(s.splh.status).toBe("ready")
    expect(s.invoices.status).toBe("ready")
    expect(s.needsYou.status).toBe("ready")
    expect(s.strip.status).toBe("ready")
    expect(cell(s, "Food cost")).toBeDefined()
    expect(cell(s, "Orders")).toBeUndefined()
  })

  it("fails the sales family together when the one rollup they share fails", async () => {
    vi.mocked(getAllStoresPnL).mockResolvedValue({ error: "P&L is restricted to owners" } as never)
    const s = await load()
    for (const key of ["sales", "strip", "verdict", "moving", "salesChart"] as const) {
      expect(s[key].status, key).toBe("failed")
    }
    if (s.sales.status !== "failed") throw new Error("sales")
    expect(s.sales.error).toBe("P&L is restricted to owners")
    // And the sections that do not share it are untouched.
    expect(s.splh.status).toBe("ready")
    expect(s.channels.status).toBe("ready")
  })

  it("resolves a selected store from the rollup it already has, not a second query", async () => {
    const s = await load({ storeId: "holly" })
    expect(vi.mocked(getAllStoresPnL)).toHaveBeenCalledTimes(1)
    if (!hasData(s.stores)) throw new Error("stores")
    expect(s.stores.data.map((c) => c.id)).toEqual(["holly"])
    // And a storeId that is not an active store on this account resolves to
    // nothing rather than silently falling back to the whole account.
    const stranger = await load({ storeId: "someone-elses-store" })
    expect(stranger.sales.status).toBe("empty")
  })

  it("scopes every account-wide query by accountId", async () => {
    await load()
    expect(vi.mocked(loadStripTargets)).toHaveBeenCalledWith(null, accountId)
    for (const [arg] of vi.mocked(loadChannelMix).mock.calls) {
      expect(arg.accountId).toBe(accountId)
    }
    // The per-store read is account-scoped for the same reason, and is now a
    // single call rather than one per store.
    for (const [arg] of vi.mocked(loadChannelMixByStore).mock.calls) {
      expect(arg.accountId).toBe(accountId)
    }
  })
})

describe("the alert queue's days open", () => {
  /**
   * `Alert.occurredOn` is a `@db.Date`: UTC midnight encoding the LA BUSINESS
   * date. Flooring the clock to UTC midnight compared it against the UTC day,
   * and between 00:00 and 08:00 UTC — 4pm to midnight in Los Angeles, dinner
   * service — the UTC day is one ahead of the restaurant's. Every alert read a
   * day older than it was, right through every evening.
   */
  const duringDinner = new Date("2026-08-20T02:00:00.000Z") // 7pm Wed 19 Aug in LA

  it("says today for an alert raised on the business day it is still on", async () => {
    vi.mocked(getAlertInbox).mockResolvedValue(
      inbox([alert({ occurredOn: new Date(Date.UTC(2026, 7, 19)) })]) as never,
    )
    const s = await load({ today: duringDinner })
    expect(dataOf(s.needsYou)?.[0].lead).toBe("today")
  })

  it("counts whole business days for an older one", async () => {
    vi.mocked(getAlertInbox).mockResolvedValue(
      inbox([alert({ occurredOn: new Date(Date.UTC(2026, 7, 17)) })]) as never,
    )
    const s = await load({ today: duringDinner })
    expect(dataOf(s.needsYou)?.[0].lead).toBe("2")
    expect(dataOf(s.needsYou)?.[0].unit).toBe("days open")
  })

  it("reads the same before midnight UTC, when the two calendars agree", async () => {
    vi.mocked(getAlertInbox).mockResolvedValue(
      inbox([alert({ occurredOn: new Date(Date.UTC(2026, 7, 19)) })]) as never,
    )
    // 11am LA on the same Wednesday: UTC is still the 19th too.
    const s = await load({ today: new Date("2026-08-19T18:00:00.000Z") })
    expect(dataOf(s.needsYou)?.[0].lead).toBe("today")
  })

  it("builds the plain Overview from the P&L's own section, the store mix and the inbox", async () => {
    vi.mocked(getAlertInbox).mockResolvedValue(
      inbox([alert(), alert({ id: "a2", target: "MENU_ITEM" }), alert({ id: "a3", target: "MENU_ITEM" })]) as never,
    )
    const s = await load({ comparisonId: "prev" })
    expect(vi.mocked(getPnlSectionPromises)).toHaveBeenCalledWith(
      expect.objectContaining({ storeId: null, accountId, comparisonId: "prev" }),
    )
    const o = dataOf(s.plain)!
    expect(o.sales).toBe(PNL_PLAIN.sales)
    expect(o.kept).toBe(PNL_PLAIN.kept)
    // Counted from the stores that sold, which are the cards under it.
    expect(o.sentence.startsWith("Your two stores sold $84,102")).toBe(true)
    // Orders are the store's channel mix, summed: 160 + 80 + 60.
    expect(o.stores.find((x) => x.storeId === "holly")!.orders).toBe(300)
    expect(o.needs.filter((n) => n.key.startsWith("alerts-")).map((n) => n.what)).toEqual([
      "2 menu items sold far above or below normal",
      "1 ingredient alert",
    ])
  })

  it("names the single store the page is scoped to, and counts only its alerts", async () => {
    vi.mocked(getAlertInbox).mockResolvedValue(
      inbox([alert(), alert({ id: "a2", storeId: "glendale", target: "MENU_ITEM" })]) as never,
    )
    const s = await load({ storeId: "holly" })
    const o = dataOf(s.plain)!
    expect(o.sentence.startsWith("Hollywood sold")).toBe(true)
    expect(o.needs.filter((n) => n.key.startsWith("alerts-")).map((n) => n.what)).toEqual(["1 ingredient alert"])
  })
})
