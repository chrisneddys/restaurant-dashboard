/**
 * channelSeries / marketplaceDrift / commissionDrift / mixMove — the channel
 * mix off the statement that prints the headline (A-R1, A-R14).
 *
 * The fixture below is built from "The measured data" table in
 * docs/superpowers/plans/2026-08-27-counter-analytics-fidelity.md — the d7
 * window 2026-08-20 … 2026-08-26, Hollywood. That table gives each day's
 * channel shares to one decimal and the day's all-platform dollar total to
 * the nearest dollar; it does not give per-day cents. So each day's four
 * channel dollar figures are derived from its share row and its own day
 * total, then every channel's seven days are scaled by one constant factor so
 * the RANGE total matches the plan's own to-the-cent figure exactly (house
 * 15055.23, Uber 31659.20, DoorDash 19828.93, Grubhub 542.02). The scale
 * factors are all within 0.007% of 1 (Grubhub, the smallest band, is furthest
 * out at 1.7%), so this does not manufacture the range total — it distributes
 * a rounding remainder of a few cents a day across the real daily shape.
 * Commission is the plan's own published rates: Uber 21%, DoorDash 25%.
 */
import { describe, it, expect, vi } from "vitest"

// `statement.ts` imports `getAllStoresPnL`, which imports `@/lib/auth` →
// `@/lib/prisma` at MODULE LOAD — that throws without `DATABASE_URL`. This
// module is pure and never calls it; the mock only keeps the import graph
// from crashing at load time, same as `statement.test.ts`.
vi.mock("@/app/actions/store/pnl-actions", () => ({ getAllStoresPnL: vi.fn() }))

import type { PnLRow, Period } from "@/lib/pnl"
import type { Statement } from "@/lib/counter/statement"
import { CHANNELS } from "@/lib/counter/channels"
import {
  channelSeries,
  marketplaceDrift,
  commissionDrift,
  mixMove,
  type ChannelSeries,
} from "@/lib/counter/channel-series"

/* ── The measured window, 2026-08-20 … 2026-08-26 ────────────────────── */

const LABELS = [
  "2026-08-20",
  "2026-08-21",
  "2026-08-22",
  "2026-08-23",
  "2026-08-24",
  "2026-08-25",
  "2026-08-26",
]

const HOUSE = [2313.636904, 2120.027774, 2847.214089, 2854.141559, 1649.451861, 1694.288902, 1576.468911]
const UBER = [4324.664592, 4547.102761, 4638.65877, 5466.33505, 5358.149132, 3833.068698, 3491.220996]
const DOORDASH = [2215.675078, 3100.680267, 3124.362048, 3676.393255, 2948.917262, 2776.188565, 1986.713526]
const GRUBHUB = [43.726191, 116.831194, 41.919746, 106.968476, 9.824388, 74.1871, 148.562905]

// `computeStorePnL` writes these NEGATIVE: `uberGross.map(g => -(g * rate))`.
const UBER_COMMISSION = UBER.map((v) => -(v * 0.21))
const DOORDASH_COMMISSION = DOORDASH.map((v) => -(v * 0.25))

function periods(labels: string[]): Period[] {
  return labels.map((label) => ({
    label,
    startDate: new Date(label),
    endDate: new Date(label),
    days: 1,
    isPartial: false,
  }))
}

/** A `PnLRow[]` carrying exactly the codes `channel-series.ts` reads. */
function rows(over: Partial<Record<string, number[]>> = {}): PnLRow[] {
  const base: Record<string, number[]> = {
    "4010": HOUSE,
    "4011": HOUSE.map(() => 0),
    "4012": UBER,
    "4013": DOORDASH,
    "4014": GRUBHUB,
    COM_UBER: UBER_COMMISSION,
    COM_DD: DOORDASH_COMMISSION,
    ...over,
  }
  return Object.entries(base).map(([code, values]) => ({
    code,
    label: code,
    values,
    percents: values.map(() => 0),
  }))
}

function statement(over: {
  rows?: PnLRow[]
  labels?: string[]
} = {}): Statement {
  const labels = over.labels ?? LABELS
  return {
    rows: over.rows ?? rows(),
    periods: periods(labels),
  } as Statement
}

/** The four channels' daily sales as `loadChannelDays` returns them. */
function days(over: { labels?: string[] } = {}) {
  const labels = over.labels ?? LABELS
  const lines = { house: HOUSE, ubereats: UBER, doordash: DOORDASH, grubhub: GRUBHUB } as const
  return (Object.keys(lines) as Array<keyof typeof lines>).flatMap((channel) =>
    labels.map((day, i) => ({ day, channel, net: lines[channel][i] ?? 0 })),
  )
}

const band = (series: ChannelSeries, channel: string) =>
  series.bands.find((b) => b.channel === channel)!

describe("channelSeries", () => {
  it("totals each band across the range (assertion 1)", () => {
    const series = channelSeries(statement(), days())
    expect(band(series, "house").total).toBeCloseTo(15055.23, 2)
    expect(band(series, "ubereats").total).toBeCloseTo(31659.2, 2)
    expect(band(series, "doordash").total).toBeCloseTo(19828.93, 2)
    expect(band(series, "grubhub").total).toBeCloseTo(542.02, 2)
    expect(series.total).toBeCloseTo(67085.38, 2)
  })

  it("reads marketplaceShare as 77.6% (assertion 2)", () => {
    const series = channelSeries(statement(), days())
    expect(series.marketplaceShare).toBeCloseTo(77.6, 1)
  })

  it("reads commission, commissionPct and blendedPct (assertion 3)", () => {
    const series = channelSeries(statement(), days())
    expect(series.commission).toBeCloseTo(11605.66, 2)
    expect(series.commissionPct).toBeCloseTo(17.3, 1)
    expect(series.blendedPct).toBeCloseTo(22.3, 1)
  })

  it("reads commissionShares bucket by bucket against a hand-computed figure", () => {
    const series = channelSeries(statement(), days())

    // Bucket 0, by hand, from the fixture's own dollars:
    //   Uber commission     4324.664592 × 0.21 =  908.179564
    //   DoorDash commission 2215.675078 × 0.25 =  553.918770
    //   four-channel total  2313.636904 + 4324.664592 + 2215.675078 + 43.726191
    //                                          = 8897.702765
    //   (908.179564 + 553.918770) / 8897.702765 × 100 = 16.4325…%
    const uber0 = 4324.664592 * 0.21
    const dd0 = 2215.675078 * 0.25
    const total0 = 2313.636904 + 4324.664592 + 2215.675078 + 43.726191
    expect(series.commissionShares).toHaveLength(LABELS.length)
    expect(series.commissionShares[0]).toBeCloseTo(((uber0 + dd0) / total0) * 100, 6)
    expect(series.commissionShares[0]).toBeCloseTo(16.4325, 3)

    // Every entry is a positive percentage: the GL rows are stored negative and
    // the sign is flipped exactly once, never twice and never left alone.
    for (const share of series.commissionShares) expect(share).toBeGreaterThan(0)
  })

  it("reconciles commissionShares with the range totals it is a per-bucket reading of", () => {
    const series = channelSeries(statement(), days())
    const bucketTotals = LABELS.map((_, i) =>
      series.bands.reduce((acc, b) => acc + b.values[i], 0),
    )
    // Dollars back out of the shares, summed, is the range's own commission —
    // one quantity, read two ways.
    const dollars = series.commissionShares.reduce(
      (acc, share, i) => acc + (share / 100) * bucketTotals[i],
      0,
    )
    expect(dollars).toBeCloseTo(series.commission, 6)
    expect((dollars / series.total) * 100).toBeCloseTo(series.commissionPct, 6)
  })

  it("sums every bucket's four shares to 100 (assertion 4)", () => {
    const series = channelSeries(statement(), days())
    for (let i = 0; i < LABELS.length; i++) {
      const bucketSum = series.bands.reduce((acc, b) => acc + b.shares[i], 0)
      expect(bucketSum).toBeCloseTo(100, 2)
    }
  })

  it("returns bands in CHANNELS order even when the input rows are shuffled (assertion 5)", () => {
    const shuffled = [...rows()].reverse()
    const series = channelSeries(statement({ rows: shuffled }), days())
    expect(series.bands.map((b) => b.channel)).toEqual(CHANNELS.map((c) => c.id))
  })

  it("reports grubhub.commission as null, not 0 (assertion 6)", () => {
    const series = channelSeries(statement(), days())
    const grubhub = band(series, "grubhub")
    expect(grubhub.commission).toBeNull()
    expect(grubhub.commission).not.toBe(0)
  })

  it("reports house.commission as 0 (assertion 7)", () => {
    const series = channelSeries(statement(), days())
    expect(band(series, "house").commission).toBe(0)
  })

  it("never returns a negative commission — the stored GL rows are negative and the sign is flipped once", () => {
    const series = channelSeries(statement(), days())
    expect(band(series, "ubereats").commission).toBeGreaterThan(0)
    expect(band(series, "doordash").commission).toBeGreaterThan(0)
    expect(series.commission).toBeGreaterThan(0)
  })
})

describe("the bands are what each channel sold after discounts and refunds", () => {
  it("adds up to Sales, not to the statement's before-discount lines", () => {
    // DoorDash: $9,600 on the menu, $1,400 of discounts and refunds. The
    // statement's own line is the $9,600; the band is the $8,200.
    const s = statement({
      labels: ["2026-08-20", "2026-08-21"],
      rows: rows({
        "4010": [1000, 1000],
        "4012": [0, 0],
        "4013": [4600, 5000],
        "4014": [0, 0],
        COM_UBER: [0, 0],
        COM_DD: [-1000, -1050],
      }),
    })
    const series = channelSeries(s, [
      { day: "2026-08-20", channel: "house", net: 1000 },
      { day: "2026-08-21", channel: "house", net: 1000 },
      { day: "2026-08-20", channel: "doordash", net: 4000 },
      { day: "2026-08-21", channel: "doordash", net: 4200 },
    ])
    expect(band(series, "doordash").total).toBe(8200)
    expect(series.total).toBe(10_200)
    expect(series.blendedPct).toBeCloseTo(25, 6)
  })

  it("puts each day in the bucket that holds it", () => {
    const s = {
      rows: [],
      periods: [
        { label: "w1", startDate: new Date("2026-08-17"), endDate: new Date("2026-08-23"), days: 7, isPartial: false },
        { label: "w2", startDate: new Date("2026-08-24"), endDate: new Date("2026-08-26"), days: 3, isPartial: true },
      ],
    } as unknown as Statement
    const series = channelSeries(s, [
      { day: "2026-08-17", channel: "house", net: 10 },
      { day: "2026-08-23", channel: "house", net: 20 },
      { day: "2026-08-24", channel: "house", net: 5 },
    ])
    expect(band(series, "house").values).toEqual([30, 5])
  })
})

describe("marketplaceDrift", () => {
  it("reads the seven-bucket window's thirds (assertion 8)", () => {
    const series = channelSeries(statement(), days())
    const drift = marketplaceDrift(series)
    expect(drift.enough).toBe(true)
    expect(drift.was).toBeCloseTo(76.4, 1)
    expect(drift.now).toBeCloseTo(79.0, 1)
    expect(drift.points).toBeCloseTo(2.6, 1)
  })
})

describe("mixMove", () => {
  it("reads the blended-rate drift and its dollar cost (assertion 9)", () => {
    const series = channelSeries(statement(), days())
    const move = mixMove(series)
    expect(move.enough).toBe(true)
    expect(move.ratePoints).toBeCloseTo(0.52, 2)
    expect(Math.round(move.cost)).toBe(348)
  })
})

describe("below three buckets (A-R10)", () => {
  it("returns enough:false from marketplaceDrift, commissionDrift and mixMove for a two-bucket range (assertion 10)", () => {
    const twoBucketRows = rows({
      "4010": [HOUSE[0], HOUSE[1]],
      "4011": [0, 0],
      "4012": [UBER[0], UBER[1]],
      "4013": [DOORDASH[0], DOORDASH[1]],
      "4014": [GRUBHUB[0], GRUBHUB[1]],
      COM_UBER: [UBER_COMMISSION[0], UBER_COMMISSION[1]],
      COM_DD: [DOORDASH_COMMISSION[0], DOORDASH_COMMISSION[1]],
    })
    const series = channelSeries(statement({ rows: twoBucketRows, labels: LABELS.slice(0, 2) }), days({ labels: LABELS.slice(0, 2) }))

    const marketplace = marketplaceDrift(series)
    const commission = commissionDrift(series)
    const move = mixMove(series)

    expect(marketplace.enough).toBe(false)
    expect(marketplace).toEqual({ enough: false, was: 0, now: 0, points: 0 })
    expect(commission.enough).toBe(false)
    expect(commission).toEqual({ enough: false, was: 0, now: 0, points: 0 })
    expect(move.enough).toBe(false)
    expect(move.rows).toEqual([])
    expect(move.ratePoints).toBe(0)
    expect(move.cost).toBe(0)
  })
})

describe("a bucket with zero sales on all four channels (assertion 11)", () => {
  it("yields a 0 share everywhere, never NaN", () => {
    const zeroLabels = [...LABELS, "2026-08-27"]
    const zeroRows = rows({
      "4010": [...HOUSE, 0],
      "4011": [...HOUSE.map(() => 0), 0],
      "4012": [...UBER, 0],
      "4013": [...DOORDASH, 0],
      "4014": [...GRUBHUB, 0],
      COM_UBER: [...UBER_COMMISSION, 0],
      COM_DD: [...DOORDASH_COMMISSION, 0],
    })
    const series = channelSeries(statement({ rows: zeroRows, labels: zeroLabels }), days({ labels: zeroLabels }))

    const lastBucket = zeroLabels.length - 1
    for (const b of series.bands) {
      expect(b.shares[lastBucket]).toBe(0)
    }
    // The bucket that sold nothing pays no commission, and `0` is the answer —
    // not `NaN` from a divide by an empty day.
    expect(series.commissionShares[lastBucket]).toBe(0)

    for (const b of series.bands) {
      for (const share of b.shares) expect(Number.isNaN(share)).toBe(false)
      for (const value of b.values) expect(Number.isNaN(value)).toBe(false)
    }
    for (const share of series.commissionShares) expect(Number.isNaN(share)).toBe(false)
    expect(Number.isNaN(series.total)).toBe(false)
    expect(Number.isNaN(series.marketplaceShare)).toBe(false)
    expect(Number.isNaN(series.commissionPct)).toBe(false)
  })
})
