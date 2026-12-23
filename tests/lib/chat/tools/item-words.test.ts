/*
 * Ask names and prices an item as the Ingredients page does: cheese by the
 * sleeve, whatever the bill charged by, and a bill with no size left out.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/chat/owner-scope", () => ({ assertOwnerOwnsStores: vi.fn(async (_a: string, ids: string[] | null) => ids ?? ["s1"]) }))
vi.mock("@/lib/counter/adapters/shown-units", () => ({
  loadShownUnits: vi.fn(async () => (item: { name: string; recipeUnit: string }) =>
    /cheese/.test(item.name) ? { noun: "sleeves", one: "sleeve", per: 160, whole: false } : { noun: item.recipeUnit, one: item.recipeUnit, per: 1, whole: false }),
}))

import { compareVendorPrices, getIngredientPriceHistory, getIngredientPrices } from "@/lib/chat/tools/ingredients"
import { getRecentInventoryAdjustments } from "@/lib/chat/tools/inventory"
import { buildQuery, queryData } from "@/lib/chat/tools/query-data"
import { getRevenueForecast } from "@/lib/chat/tools/forecasts"
import type { ChatToolContext } from "@/lib/chat/tools/types"

const day = (d: string) => new Date(`${d}T00:00:00.000Z`)
const ctxWith = (prisma: object) => ({ accountId: "acct-A", ownerId: "u1", prisma, activeTools: null }) as unknown as ChatToolContext
const CHEESE = {
  id: "c1",
  name: "american cheese yellow 160",
  recipeUnit: "each",
  // One pound is 32 slices, so a 160-slice sleeve weighs 5 lb.
  skuMatches: [{ vendorKey: "x", sku: "1", conversionFactor: 32, fromUnit: "LB", toUnit: "each" }],
}
const line = (vendorName: string, d: string, unit: string, unitPrice: number, extra: object = {}) => ({
  sku: null, productName: "AMER CHS YEL 160", quantity: 5, unit, packSize: null, unitSize: null, unitSizeUom: null,
  unitPrice, extendedPrice: unitPrice * 5, canonicalIngredientId: "c1", invoice: { vendorName, invoiceDate: day(d) }, ...extra,
})

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-22T22:30:00Z"))
})
afterEach(() => vi.useRealTimers())

describe("prices over time", () => {
  const lines = [line("Premier Deli", "2026-12-01", "LB", 4), line("Premier Deli", "2026-12-08", "CS", 96), line("Premier Deli", "2026-12-15", "LB", 4.5)]
  const prisma = {
    canonicalIngredient: { findFirst: async () => CHEESE },
    invoiceLineItem: { findMany: async () => lines },
    ingredientSkuMatch: { findMany: async () => [] },
  }

  it("prices every bill by the sleeve and leaves out one with no size", async () => {
    const r = (await getIngredientPriceHistory.execute({ canonicalIngredientId: "c1", days: 180 }, ctxWith(prisma)))!
    expect(r).toMatchObject({ name: "American cheese", invoiceName: "american cheese yellow 160", unit: "sleeve", notConverted: 1 })
    // $4 a pound is 5 lb a sleeve: $20. $4.50 is $22.50.
    expect(r.rows.map((x) => x.unitPrice)).toEqual([20, null, 22.5])
    expect(r.rows[1].billed).toEqual({ price: 96, per: "case" })
    expect([r.minUnitPrice, r.maxUnitPrice]).toEqual([20, 22.5])
  })

  it("compares vendors in one unit, so a case price never beats a pound price", async () => {
    const r = (await compareVendorPrices.execute({ canonicalIngredientId: "c1", days: 180 }, ctxWith({
      ...prisma,
      invoiceLineItem: { findMany: async () => [...lines, line("Sysco", "2026-12-10", "LB", 3.8)] },
    })))!
    expect(r.unit).toBe("sleeve")
    expect(r.notConverted).toBe(1)
    expect(r.vendors.map((v) => [v.vendor, v.latestUnitPrice])).toEqual([["Sysco", 19], ["Premier Deli", 22.5]])
  })
})

it("finds an item by the name the app shows, though the bill calls it something else", async () => {
  const fries = { id: "f1", name: "lamb potato fry ss 1/4 stealth", defaultUnit: "lb", recipeUnit: "lb", costPerRecipeUnit: 2, costSource: "invoice" }
  const findMany = vi.fn(async (q: { where: { name?: unknown } }) => (q.where.name ? [] : [fries]))
  const r = await getIngredientPrices.execute({ query: "Fries", limit: 10 }, ctxWith({ canonicalIngredient: { findMany }, $queryRaw: async () => [] }))
  expect(r).toMatchObject([{ ingredient: "Fries", invoiceName: fries.name, currentCost: 2, unit: "lb" }])
})

describe("what was thrown out", () => {
  const entry = (qty: number) => ({
    storeId: "s1", occurredAt: day("2026-12-20"), qty, reason: "EXPIRY", note: null,
    canonicalIngredient: { id: "c1", name: CHEESE.name, recipeUnit: "each" }, createdByUser: { name: "Ana", email: null },
  })

  it("says 320 slices as 2 sleeves, and 3 slices as 3 slices", async () => {
    const r = await getRecentInventoryAdjustments.execute({ sinceDays: 30, limit: 25 }, ctxWith({ inventoryAdjustment: { findMany: async () => [entry(320), entry(3)] } }))
    expect(r.map((x) => [x.ingredientName, x.qty, x.unit])).toEqual([["American cheese", 2, "sleeves"], ["American cheese", 3, "slices"]])
  })

  it("does the same in the open lookup, and shortens the store", async () => {
    const rows = [{ store: "Chris N Eddys - Hollywood", ingredient: CHEESE.name, sum_quantity: 480, unit: "each" }]
    const tx = { $executeRawUnsafe: async () => 0, $queryRaw: async () => rows }
    const r = await queryData.execute(
      { dataset: "waste_log", groupBy: ["store", "ingredient", "unit"], aggregates: [{ fn: "sum", column: "quantity" }] },
      ctxWith({ $transaction: async (run: (t: unknown) => unknown) => run(tx), canonicalIngredient: { findMany: async () => [CHEESE] } }),
    )
    expect(r.rows).toEqual([{ store: "Hollywood", ingredient: "American cheese", invoiceName: CHEESE.name, sum_quantity: 3, unit: "sleeves" }])
  })

  it("finds a store by its short name or its full one", () => {
    const sql = (value: string) => buildQuery({ dataset: "invoices", filters: [{ column: "store", op: "eq", value }] }, { accountId: "a", storeIds: null, from: null, to: null })
    expect(sql("Chris N Eddys - Hollywood").values).toContain("Hollywood")
    expect(sql("Hollywood").sql).toContain("strpos(lower(s.\"name\"::text)")
  })
})

it("starts a forecast on the stores' own day in the evening, not on tomorrow", async () => {
  vi.setSystemTime(new Date("2026-12-23T03:00:00Z")) // Tue Dec 22, 7 pm in LA
  const findMany = vi.fn(async (_q: unknown) => [])
  await getRevenueForecast.execute({ horizonDays: 7, includeDrivers: false }, ctxWith({ forecastDailyRevenue: { findMany } }))
  expect(findMany.mock.calls[0][0]).toMatchObject({ where: { forecastDate: { gte: day("2026-12-22"), lt: day("2026-12-29") } } })
})
