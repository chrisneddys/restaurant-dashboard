// loadStoreInventoryContext reads sales day by day only from the oldest LAST
// count (or the lookback, whichever is earlier) and sums older sales per item.
import { describe, it, expect, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    recipe: { findMany: vi.fn(async () => []) },
    otterItemMapping: { findMany: vi.fn(async () => []) },
    otterMenuItem: { findMany: vi.fn(async () => []), groupBy: vi.fn(async () => []) },
    stockCountLine: { findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn(async () => []) },
    inventoryAdjustment: { findMany: vi.fn(async () => []) },
  },
}))

import { prisma } from "@/lib/prisma"
import { loadStoreInventoryContext } from "@/lib/inventory/store-inventory-context"

const asOf = new Date("2026-11-20T12:00:00.000Z")
const at = (d: string) => new Date(`${d}T09:00:00.000Z`)
const countLine = (id: string, d: string) => ({
  canonicalIngredientId: id,
  qtyInRecipeUnit: 1,
  stockCount: { countedAt: at(d) },
})

describe("loadStoreInventoryContext sales cutoff", () => {
  it("starts at the oldest last count, ignoring older counts of the same item", async () => {
    // Newest first, as the query orders them. Beef's last count is 11-15
    // (its 09-01 count is superseded); cheese's is 10-20.
    vi.mocked(prisma.stockCountLine.findMany).mockResolvedValue([
      countLine("beef", "2026-11-15"),
      countLine("cheese", "2026-10-20"),
      countLine("beef", "2026-09-01"),
    ] as never)
    const ctx = await loadStoreInventoryContext({ storeId: "s1", accountId: "a1", asOf })
    // No later than the count's day (it was finished before the 4 am turnover, so 10-19).
    const from = new Date("2026-10-19T00:00:00.000Z")
    expect(ctx.salesCutoff).toEqual(from)
    const recent = vi.mocked(prisma.otterMenuItem.findMany).mock.calls[0][0] as { where: { date: unknown } }
    expect(recent.where.date).toEqual({ gt: from, lte: asOf })
    const before = vi.mocked(prisma.otterMenuItem.groupBy).mock.calls[0][0] as unknown as { where: { date: unknown } }
    expect(before.where.date).toEqual({ lte: from })
  })

  it("starts at the lookback when every last count is newer", async () => {
    vi.mocked(prisma.otterMenuItem.findMany).mockClear()
    vi.mocked(prisma.stockCountLine.findMany).mockResolvedValue([countLine("beef", "2026-11-18")] as never)
    const ctx = await loadStoreInventoryContext({ storeId: "s1", accountId: "a1", asOf, lookbackDays: 14 })
    expect(ctx.salesCutoff).toEqual(new Date(asOf.getTime() - 14 * 86_400_000))
  })
})

describe("loadStoreInventoryContext earliestStart", () => {
  it("reads sales from no later than the caller's earliest start (draft orders' skip)", async () => {
    vi.mocked(prisma.stockCountLine.findMany).mockResolvedValue([countLine("beef", "2026-11-18")] as never)
    const ctx = await loadStoreInventoryContext({ storeId: "s1", accountId: "a1", asOf, earliestStart: new Date(0) })
    expect(ctx.salesCutoff).toEqual(new Date(0))
  })
})

describe("loadStoreInventoryContext asOf", () => {
  // The store's rows are read once per render without a date and cut to each
  // context's `asOf` in JS. Anything after `asOf` must stay out, exactly as the
  // `lte: asOf` filters kept it out when every context read its own.
  it("leaves out counts, deliveries and adjustments after asOf", async () => {
    vi.mocked(prisma.stockCountLine.findMany).mockResolvedValue([
      countLine("beef", "2026-11-25"), // after asOf: not the last count yet
      countLine("beef", "2026-11-10"),
    ] as never)
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([
      { canonicalIngredientId: "beef", quantity: 2, unit: "lb", invoice: { invoiceDate: at("2026-11-12") } },
      { canonicalIngredientId: "beef", quantity: 9, unit: "lb", invoice: { invoiceDate: at("2026-11-21") } },
      { canonicalIngredientId: "beef", quantity: 5, unit: "lb", invoice: { invoiceDate: null } },
    ] as never)
    vi.mocked(prisma.inventoryAdjustment.findMany).mockResolvedValue([
      { canonicalIngredientId: "beef", qty: -1, occurredAt: at("2026-11-13") },
      { canonicalIngredientId: "beef", qty: -4, occurredAt: at("2026-11-22") },
    ] as never)
    const ctx = await loadStoreInventoryContext({ storeId: "s1", accountId: "a1", asOf })
    expect(ctx.lastCountByIngredient.get("beef")?.countedAt).toEqual(at("2026-11-10"))
    expect(ctx.deliveriesByIngredient.get("beef")?.map((d) => d.quantity)).toEqual([2])
    expect(ctx.adjustmentsByIngredient.get("beef")?.map((a) => a.qty)).toEqual([-1])
    // The reads themselves carry no date: one read serves every asOf.
    const lines = vi.mocked(prisma.stockCountLine.findMany).mock.calls.at(-1)![0] as { where: { stockCount: Record<string, unknown> } }
    expect(lines.where.stockCount).not.toHaveProperty("countedAt")
  })
})
