// "What you will run out of" reads To order's shelf, not one of its own: add-ons
// and moves in, what is already out first, over-ordered items left off.

import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({
  reads: new Map<string, { onHand: number | null; countedAt: Date | null; vendor: string | null; perDay: number | null }>(),
  out: [] as string[],
  over: [] as string[],
  forecast: new Map<string, { totalQty: number; meanPerDay: number; partial: boolean; days: Array<{ qty: number }> }>(),
  findMany: vi.fn(),
}))
vi.mock("@/lib/prisma", () => ({ prisma: { canonicalIngredient: { findMany: h.findMany }, vendorLeadTime: { findMany: vi.fn(async () => []) } } }))
vi.mock("@/lib/account-stores", () => ({ getAccountStoreRows: vi.fn(async () => []) }))
vi.mock("@/lib/inventory/store-inventory-context", () => ({ loadItemMappings: vi.fn(async () => []) }))
vi.mock("@/lib/counter/adapters/shown-units", () => ({
  loadPacks: vi.fn(async () => () => ({ unit: { one: "tomato", noun: "tomatoes", per: 1, whole: true }, box: null })),
}))
vi.mock("@/lib/counter/adapters/draft-orders", () => ({ loadStoreDraft: vi.fn(async () => ({ reads: h.reads })) }))
vi.mock("@/lib/counter/adapters/inventory-home", () => ({
  loadOrderBoard: vi.fn(async () => ({ stores: [{ id: "s1", vendors: [{ rows: h.out.map((id) => ({ id, out: true })) }] }] })),
}))
vi.mock("@/lib/counter/adapters/inventory-plain", () => ({ loadOverOrdered: vi.fn(async () => new Map([["s1", h.over.map((id) => ({ id, name: id }))]])) }))
vi.mock("@/lib/inventory/forecast-depletion", async (orig) => ({
  ...(await orig<object>()),
  readForecastRows: vi.fn(async () => []),
  computeForecastShapedDepletion: vi.fn(async () => h.forecast),
}))

import { loadRunOut, runOutSeries, weekShape } from "@/lib/counter/run-out"

const at = new Date("2026-12-20T20:00:00Z")
const read = (onHand: number | null, perDay: number | null) => ({ onHand, perDay, countedAt: at, vendor: "Sysco" })
const run = () => loadRunOut({ accountId: "acct", storeIds: ["s1"], asOf: new Date("2026-12-21T00:00:00Z") })

beforeEach(() => {
  h.reads = new Map([["tomato", read(20, 10)], ["beef", read(100, 10)], ["cups", read(500, null)]])
  h.out = []
  h.over = []
  h.forecast = new Map([["beef", { totalQty: 70, meanPerDay: 5, partial: false, days: Array.from({ length: 14 }, () => ({ qty: 5 })) }]])
  h.findMany.mockResolvedValue(["tomato", "beef", "cups"].map((id) => ({ id, name: id, recipeUnit: "each" })))
})

describe("loadRunOut", () => {
  it("lists an item only add-ons use, at the rate it really goes, and skips one nothing uses", async () => {
    const r = await run()
    expect(r.rows.map((x) => [x.name, x.forecastCoverDays])).toEqual([["Tomatoes", 2], ["Beef", 10]])
    expect(h.findMany.mock.calls[0][0].where).toEqual({ accountId: "acct" })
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

describe("runOutSeries", () => {
  it("keeps the real rate on an average open day and nothing on a closed one", () => {
    expect(runOutSeries(20, [0, 5, 15], [])).toEqual([0, 10, 30])
  })
  it("spreads an add-on by the store's week, or evenly with no forecast", () => {
    expect(runOutSeries(10, null, weekShape([[0, 5, 15], [0, 1, 3]]))).toEqual([0, 5, 15])
    expect(runOutSeries(10, null, [])!.slice(0, 2)).toEqual([10, 10])
  })
  it("falls back to the forecast, and is null when neither is known", () => {
    expect(runOutSeries(null, [1, 2], [])).toEqual([1, 2])
    expect(runOutSeries(null, null, [1, 1])).toBeNull()
  })
})
