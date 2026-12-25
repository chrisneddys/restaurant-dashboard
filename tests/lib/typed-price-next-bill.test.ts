// A typed price gives way to the next bill, never to one the owner already had.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    canonicalIngredient: { findUnique: vi.fn(), update: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    ingredientSkuMatch: { findMany: vi.fn(async () => []) },
  },
}))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))

import { prisma } from "@/lib/prisma"
import { recomputeCanonicalCost } from "@/lib/ingredient-cost"

const bill = (day: string) => ({
  id: day, sku: null, lineNumber: 1, quantity: 1, unit: "lb", packSize: null, unitSize: null, unitSizeUom: "lb",
  unitPrice: 5, extendedPrice: 5,
  invoice: { invoiceDate: new Date(`${day}T00:00:00Z`), vendorName: "Sysco", status: "MATCHED", reviewReasons: null },
})
const item = (costSource: string) => ({
  id: "c", recipeUnit: "lb", costPerRecipeUnit: 9, costLocked: false, costSource,
  costUpdatedAt: new Date("2026-12-22T18:49:00Z"), _count: { recipeIngredients: 1 },
})

beforeEach(() => vi.clearAllMocks())

describe("recomputeCanonicalCost over a typed price", () => {
  it.each([
    ["manual", "2026-12-22", "unchanged"],
    ["manual", "2026-12-23", "updated"],
    ["invoice", "2026-12-01", "updated"],
  ])("%s price, bill of %s: %s", async (source, day, status) => {
    vi.mocked(prisma.canonicalIngredient.findUnique).mockResolvedValue(item(source) as never)
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([bill(day)] as never)
    expect((await recomputeCanonicalCost("c")).status).toBe(status)
    expect(prisma.canonicalIngredient.update).toHaveBeenCalledTimes(status === "updated" ? 1 : 0)
  })

  it("lets an old bill price a row whose unit was set with no price", async () => {
    vi.mocked(prisma.canonicalIngredient.findUnique).mockResolvedValue({ ...item("manual"), costPerRecipeUnit: null } as never)
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([bill("2026-12-01")] as never)
    expect((await recomputeCanonicalCost("c")).status).toBe("updated")
  })

  it("does not let an undated bill hide a later one", async () => {
    vi.mocked(prisma.canonicalIngredient.findUnique).mockResolvedValue(item("manual") as never)
    const undated = { ...bill("2026-12-01"), invoice: { ...bill("2026-12-01").invoice, invoiceDate: null } }
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([undated, bill("2026-12-24")] as never)
    expect((await recomputeCanonicalCost("c")).status).toBe("updated")
  })
})
