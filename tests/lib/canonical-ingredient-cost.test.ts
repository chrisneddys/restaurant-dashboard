// getCanonicalIngredientCost — the invoice→ingredient price resolver used by
// every recipe cost walk. Pins the store-scoped query preference with
// cross-store fallback, the spike-guard integration (rejected newest line →
// older price chosen + costGuardTriggered), and the asOf date clamp.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    canonicalIngredient: { findUnique: vi.fn() },
    invoiceLineItem: { findMany: vi.fn(), findFirst: vi.fn() },
    ingredientSkuMatch: { findMany: vi.fn() },
    ingredientAlias: { findMany: vi.fn() },
  },
}))
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

import { prisma } from "@/lib/prisma"
import { getCanonicalIngredientCost } from "@/lib/canonical-ingredients"

const CANONICAL_ID = "can-1"

/** Canonical with no stored cost → forces the period-matched invoice path.
 * recipeUnit null keeps resolveLineUnitCost on the raw extendedPrice/quantity
 * path so line costs in tests are literal. */
const bareCanonical = {
  recipeUnit: null,
  costPerRecipeUnit: null,
  costSource: null,
  costUpdatedAt: null,
}

let lineSeq = 0
function line(unitCost: number, invoiceDate: string) {
  lineSeq++
  return {
    id: `line-${lineSeq}`,
    invoiceId: `inv-${lineSeq}`,
    sku: null,
    productName: "Beef Patty",
    quantity: 1,
    unit: "lb",
    packSize: null,
    unitSize: null,
    unitSizeUom: null,
    unitPrice: unitCost,
    extendedPrice: unitCost, // quantity 1 → raw cost = extendedPrice
    lineNumber: 1,
    invoice: { invoiceDate: new Date(invoiceDate), vendorName: "Sysco", status: "MATCHED", reviewReasons: null },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  lineSeq = 0
  vi.mocked(prisma.canonicalIngredient.findUnique).mockResolvedValue(bareCanonical as never)
  vi.mocked(prisma.ingredientAlias.findMany).mockResolvedValue([] as never)
})

describe("getCanonicalIngredientCost — store scoping", () => {
  it("prefers this store's own invoice lines and skips the cross-store query when they exist", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([
      line(4.5, "2026-07-18"),
    ] as never)

    const result = await getCanonicalIngredientCost(CANONICAL_ID, undefined, {
      storeId: "store-1",
    })

    expect(result?.unitCost).toBe(4.5)
    expect(prisma.invoiceLineItem.findMany).toHaveBeenCalledTimes(1)
    const where = vi.mocked(prisma.invoiceLineItem.findMany).mock.calls[0][0]?.where
    expect(where?.invoice).toMatchObject({ storeId: "store-1" })
  })

  it("falls back to cross-store lines when the store-scoped query is empty", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany)
      .mockResolvedValueOnce([] as never) // store-scoped: nothing
      .mockResolvedValueOnce([line(3.25, "2026-07-15")] as never) // cross-store

    const result = await getCanonicalIngredientCost(CANONICAL_ID, undefined, {
      storeId: "store-new",
    })

    expect(result?.unitCost).toBe(3.25)
    expect(prisma.invoiceLineItem.findMany).toHaveBeenCalledTimes(2)
    const secondWhere = vi.mocked(prisma.invoiceLineItem.findMany).mock.calls[1][0]?.where
    // No asOf, no store scope — but still only verified invoices.
    expect(secondWhere?.invoice).toEqual({ status: { in: ["MATCHED", "APPROVED"] } })
  })

  it("clamps the invoice window to asOf in both queries", async () => {
    const asOf = new Date("2026-07-01T00:00:00Z")
    vi.mocked(prisma.invoiceLineItem.findMany)
      .mockResolvedValueOnce([] as never)
      .mockResolvedValueOnce([line(2.0, "2026-06-28")] as never)

    await getCanonicalIngredientCost(CANONICAL_ID, asOf, { storeId: "store-1" })

    const calls = vi.mocked(prisma.invoiceLineItem.findMany).mock.calls
    expect(calls[0][0]?.where?.invoice).toMatchObject({
      storeId: "store-1",
      invoiceDate: { lte: asOf },
    })
    expect(calls[1][0]?.where?.invoice).toMatchObject({ invoiceDate: { lte: asOf } })
  })
})

describe("getCanonicalIngredientCost — spike guard integration", () => {
  it("rejects a spiked newest line, returns the older sane price with costGuardTriggered", async () => {
    // Newest line is 81× the older median of 1.0 → guard rejects index 0.
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([
      line(81, "2026-07-19"),
      line(1.0, "2026-07-12"),
      line(1.1, "2026-07-05"),
      line(0.9, "2026-06-28"),
    ] as never)

    const result = await getCanonicalIngredientCost(CANONICAL_ID, undefined, {
      storeId: "store-1",
    })

    expect(result?.unitCost).toBe(1.0)
    expect(result?.costGuardTriggered).toBe(true)
    expect(result?.sourceLineItemId).toBe("line-2")
  })

  it("keeps the newest line and reports no guard trigger for ordinary price moves", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([
      line(3.0, "2026-07-19"),
      line(1.0, "2026-07-12"),
      line(1.1, "2026-07-05"),
    ] as never)

    const result = await getCanonicalIngredientCost(CANONICAL_ID, undefined, {
      storeId: "store-1",
    })

    expect(result?.unitCost).toBe(3.0)
    expect(result?.costGuardTriggered).toBe(false)
    expect(result?.source).toBe("invoice")
  })
})

describe("getCanonicalIngredientCost — a newer line that will not convert", () => {
  // Orange Fanta syrup, 2026-12-06: the newest bag-in-box line was read with no
  // "5 GAL", so it only priced as "$124.68 per CS". It was chosen over the
  // older per-gallon readings and the 2.5 fl oz recipe line booked $0.
  function syrupLine(id: string, invoiceDate: string, gallons: number | null) {
    return {
      ...line(124.68, invoiceDate),
      id,
      unit: "CS",
      packSize: 1,
      unitSize: gallons ?? 1,
      unitSizeUom: gallons ? "GAL" : null,
    }
  }

  it("prices from the older per-gallon line instead of the raw per-case reading", async () => {
    vi.mocked(prisma.canonicalIngredient.findUnique).mockResolvedValue({
      ...bareCanonical,
      recipeUnit: "gal",
    } as never)
    vi.mocked(prisma.ingredientSkuMatch.findMany).mockResolvedValue([])
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([
      syrupLine("newest-no-size", "2026-11-19", null),
      syrupLine("older-5-gal", "2026-11-05", 5),
    ] as never)

    const result = await getCanonicalIngredientCost(CANONICAL_ID, undefined, { storeId: "store-1" })

    expect(result?.unit).toBe("gal")
    expect(result?.unitCost).toBeCloseTo(24.936, 3)
    expect(result?.sourceLineItemId).toBe("older-5-gal")
    expect(result?.costGuardTriggered).toBe(false)
  })

  it("keeps the raw reading when no line in the window converts", async () => {
    vi.mocked(prisma.canonicalIngredient.findUnique).mockResolvedValue({
      ...bareCanonical,
      recipeUnit: "gal",
    } as never)
    vi.mocked(prisma.ingredientSkuMatch.findMany).mockResolvedValue([])
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([
      syrupLine("only-no-size", "2026-11-19", null),
    ] as never)

    const result = await getCanonicalIngredientCost(CANONICAL_ID, undefined, { storeId: "store-1" })

    expect(result?.unit).toBe("CS")
    expect(result?.unitCost).toBeCloseTo(124.68, 2)
  })
})

describe("getCanonicalIngredientCost — a price typed by hand", () => {
  // Typed Dec 22, 6 pm in LA, which is already Dec 23 in UTC.
  const typed = {
    recipeUnit: "lb",
    costPerRecipeUnit: 9,
    costSource: "manual",
    costUpdatedAt: new Date("2026-12-23T02:00:00Z"),
  }
  const day = (d: string) => new Date(`${d}T00:00:00Z`)
  beforeEach(() => {
    vi.mocked(prisma.canonicalIngredient.findUnique).mockResolvedValue(typed as never)
    vi.mocked(prisma.ingredientSkuMatch.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.invoiceLineItem.findFirst).mockResolvedValue(null as never)
  })
  const perPound = { ...line(5, "2026-12-01"), unitSizeUom: "lb" }

  it("prices the days before it off their own bills", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([perPound] as never)
    const r = await getCanonicalIngredientCost(CANONICAL_ID, day("2026-12-21"), { storeId: "s1" })
    expect(r).toMatchObject({ unitCost: 5, unit: "lb", source: "invoice" })
  })

  it("holds from the LA day it was typed", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([perPound] as never)
    for (const d of ["2026-12-22", "2026-12-23"]) {
      const r = await getCanonicalIngredientCost(CANONICAL_ID, day(d), { storeId: "s1" })
      expect(r).toMatchObject({ unitCost: 9, source: "manual" })
    }
    expect((await getCanonicalIngredientCost(CANONICAL_ID))?.unitCost).toBe(9)
  })

  it("stays the price of an earlier day when no bill reads in the recipe unit", async () => {
    // A $36 case must never become $36 a pound.
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([{ ...line(36, "2026-12-01"), unit: "CS" }] as never)
    const r = await getCanonicalIngredientCost(CANONICAL_ID, day("2026-12-21"), { storeId: "s1" })
    expect(r).toMatchObject({ unitCost: 9, source: "manual" })
  })
})
