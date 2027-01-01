// "What you will run out of" reads To order's shelf, not one of its own: add-ons
// and moves in, what is already out first, over-ordered items left off.

import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  reads: new Map<string, { onHand: number | null; countedAt: Date | null; vendor: string | null; perDay: number | null; notBuying?: true }>(),
  out: [] as string[],
  over: [] as string[],
  way: [] as string[],
  low: [] as string[],
  forecast: new Map<string, { totalQty: number; meanPerDay: number; partial: boolean; days: Array<{ qty: number }> }>(),
  findMany: vi.fn(),
  ahead: 7,
}))
vi.mock("@/lib/prisma", () => ({ prisma: { canonicalIngredient: { findMany: h.findMany }, vendorLeadTime: { findMany: vi.fn(async () => []) } } }))
vi.mock("@/lib/account-stores", () => ({ getAccountStoreRows: vi.fn(async () => []) }))
vi.mock("@/lib/inventory/store-inventory-context", () => ({ loadItemMappings: vi.fn(async () => []) }))
vi.mock("@/lib/counter/adapters/shown-units", () => ({
  loadPacks: vi.fn(async () => () => ({ unit: { one: "tomato", noun: "tomatoes", per: 1, whole: true }, box: null })),
}))
vi.mock("@/lib/counter/adapters/draft-orders", () => ({ loadStoreDraft: vi.fn(async () => ({ reads: h.reads })) }))
vi.mock("@/lib/counter/adapters/inventory-home", () => ({
  loadOrderBoard: vi.fn(async () => ({ stores: [{ id: "s1", vendors: [{ rows: [...h.out.map((id) => ({ id, out: true, urgent: true })), ...h.low.map((id) => ({ id, urgent: true }))] }] }] })),
}))
vi.mock("@/lib/counter/adapters/inventory-plain", () => ({ loadOverOrdered: vi.fn(async () => new Map([["s1", h.over.map((id) => ({ id, name: id }))]])) }))
vi.mock("@/lib/counter/adapters/sent-orders", () => ({ loadOnTheWay: vi.fn(async () => new Map([["s1", new Map(h.way.map((id) => [id, { vendor: "Sysco", sent: "Tue, Dec 22" }]))]])) }))
vi.mock("@/lib/inventory/forecast-depletion", async (orig) => ({
  ...(await orig<object>()),
  readForecastRows: vi.fn(async () => Array.from({ length: h.ahead }, (_, d) => ({ storeId: "s1", forecastDate: new Date(Date.UTC(2026, 11, 21 + d)) }))),
  computeForecastShapedDepletion: vi.fn(async () => h.forecast),
}))

import { loadRunOut, runOutSeries, todayLeft, weekShape } from "@/lib/counter/run-out"

const at = new Date("2026-12-20T20:00:00Z")
const read = (onHand: number | null, perDay: number | null) => ({ onHand, perDay, countedAt: at, vendor: "Sysco" })
const asOf = new Date("2026-12-21T00:00:00Z")
// 6am in LA: the whole day is still to sell.
const run = (now = new Date("2026-12-21T14:00:00Z")) => loadRunOut({ accountId: "acct", storeIds: ["s1"], asOf, now })

beforeEach(() => {
  h.reads = new Map([["tomato", read(20, 10)], ["beef", read(100, 10)], ["cups", read(500, null)]])
  h.out = []
  h.over = []
  h.way = []
  h.low = []
  h.forecast = new Map([["beef", { totalQty: 35, meanPerDay: 2.5, partial: false, days: Array.from({ length: 14 }, (_, d) => ({ qty: d < 7 ? 5 : 0 })) }]])
  h.findMany.mockResolvedValue(["tomato", "beef", "cups"].map((id) => ({ id, name: id, recipeUnit: "each" })))
})

describe("loadRunOut", () => {
  it("lists an item only add-ons use, at the rate it really goes, and skips one nothing uses", async () => {
    const r = await run()
    expect(r.rows.map((x) => [x.name, x.forecastCoverDays])).toEqual([["Tomatoes", 2], ["Beef", 10]])
    expect(h.findMany.mock.calls[0][0].where).toEqual({ accountId: "acct" })
  })

  it("leaves out an item the store is not buying for now (#582)", async () => {
    h.reads.set("tomato", { ...read(0, 10), notBuying: true })
    expect((await run()).rows.map((x) => x.name)).toEqual(["Beef"])
  })

  it("does not read the days past the forecast's last one as closed", async () => {
    h.reads.set("beef", read(75, 10))
    expect((await run()).rows.find((x) => x.name === "Beef")!.forecastCoverDays).toBeCloseTo(7.5)
  })

  it("only takes what is left of today, since today's sales are already off", async () => {
    h.reads.set("tomato", read(8, 10))
    // 5pm: half the day's trade left, 5 today and 3 of tomorrow's 10.
    const row = (await run(new Date("2026-12-22T01:00:00Z"))).rows[0]!
    expect(row.forecastCoverDays).toBeCloseTo(0.8)
    expect(row.outLabel).toBe("Tuesday at open")
  })

  it("puts an item that is already out first, to order now", async () => {
    h.reads.set("beef", read(0, 10))
    const r = await run()
    expect(r.rows[0]).toMatchObject({ name: "Beef", out: true, outLabel: "Out now", tag: "Order now", forecastCoverDays: 0 })
    expect(r.rows[0]!.qty).not.toBe("")
  })

  it("lists one below zero only where To order calls it out", async () => {
    h.reads.set("beef", read(-30, 10))
    expect((await run()).rows.map((x) => x.name)).toEqual(["Tomatoes"])
    h.out = ["beef"]
    expect((await run()).rows[0]).toMatchObject({ name: "Beef", out: true })
  })

  it("leaves off what To order leaves off as over-ordered, unless it is out", async () => {
    h.over = ["beef", "tomato"]
    h.reads.set("tomato", read(0, 10))
    expect((await run()).rows.map((x) => x.name)).toEqual(["Tomatoes"])
  })
})

it("brings an over-ordered item back once To order says it runs low", async () => {
  h.over = ["beef", "tomato"]
  h.low = ["tomato"]
  expect((await run()).rows.map((x) => x.name)).toEqual(["Tomatoes"])
})

it("leaves off an item whose order is on the way, even one that is out", async () => {
  h.way = ["tomato"]
  h.reads.set("tomato", read(0, 10))
  expect((await run()).rows.map((x) => x.name)).toEqual(["Beef"])
})

describe("runOutSeries", () => {
  it("adds up to the real rate over the week, with nothing on a closed day", () => {
    expect(runOutSeries(20, [0, 5, 15, 0], [], 4)).toEqual({ perDay: 20, series: [0, 20, 60, 0] })
  })
  it("repeats the same weekday past the forecast, or an average day", () => {
    const s = runOutSeries(10, [0, 5, 10, 5, 5, 5, 5, 0, 0], [], 7)!.series
    expect(s[7]).toBe(0)
    expect(s[8]).toBeCloseTo(s[1]!)
    expect(runOutSeries(10, [5, 15, 0], [], 2)!.series).toEqual([5, 15, 10])
  })
  it("spreads an add-on by the store's week, or evenly with no forecast", () => {
    expect(runOutSeries(10, null, weekShape([[0, 5, 15, 0], [0, 1, 3, 0]], 4), 4)!.series).toEqual([0, 10, 30, 0])
    expect(runOutSeries(10, null, [], 0)!.series.slice(0, 2)).toEqual([10, 10])
  })
  it("falls back to the forecast, and is null when neither is known", () => {
    expect(runOutSeries(null, [1, 3], [], 2)).toEqual({ perDay: 2, series: [1, 3] })
    expect(runOutSeries(null, null, [1, 1], 2)).toBeNull()
  })
})

it("todayLeft is the share of the trading day to come, and all of any other day", () => {
  expect(todayLeft(asOf, new Date("2026-12-21T14:00:00Z"))).toBe(1)
  expect(todayLeft(asOf, new Date("2026-12-22T01:00:00Z"))).toBe(0.5)
  expect(todayLeft(asOf, new Date("2026-12-22T14:00:00Z"))).toBe(1)
})
