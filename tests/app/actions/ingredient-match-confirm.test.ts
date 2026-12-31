// Regression cover for the vendor-spelling bug: confirming a (vendor, sku)
// match on one invoice template must key and backfill by vendorMatchKey, not
// by the raw string on the invoice that happened to be clicked.
//
// Live symptom this locks down: Vitco spells itself "Vitco Foodservice" on
// some invoices and "VITCO FOODSERVICE" on others. Keying on the raw name let
// the two spellings own contradictory mappings for SKU 15725, and left five
// caps-spelled 15726 lines unmatched for six weeks after 15726 was confirmed.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoiceLineItem: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
    ingredientSkuMatch: { upsert: vi.fn(), findMany: vi.fn() },
    canonicalIngredient: { create: vi.fn(), findFirst: vi.fn() },
    ingredientAlias: { upsert: vi.fn() },
    ingredientMatchDecision: { findMany: vi.fn(async () => []), updateMany: vi.fn() },
  },
}))
vi.mock("@/lib/auth-scope", () => ({
  getAuthScope: vi.fn(async () => ({ ownerId: "owner-1", accountId: "acct-A" })),
}))
vi.mock("@/lib/ingredient-cost", () => ({
  recomputeCanonicalCost: vi.fn(async () => ({ status: "unchanged" })),
  getLineItemBaseQty: vi.fn(() => null),
}))
vi.mock("@/lib/ingredient-embedding-sync", () => ({ syncCanonicalEmbedding: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { confirmSkuMatch } from "@/app/actions/ingredient-match-actions"

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.invoiceLineItem.findFirst).mockResolvedValue({
    id: "li-clicked",
    sku: "15726",
    productName: "HOUSE SAUCE BULK",
    unit: "CS",
    invoice: { vendorName: "VITCO FOODSERVICE", storeId: "store-1" },
  } as never)
  // The target canonical belongs to this account unless a test says otherwise.
  vi.mocked(prisma.canonicalIngredient.findFirst).mockResolvedValue({
    id: "canon-bulk",
  } as never)
  vi.mocked(prisma.ingredientSkuMatch.upsert).mockResolvedValue({} as never)
  vi.mocked(prisma.ingredientSkuMatch.findMany).mockResolvedValue([])
  vi.mocked(prisma.invoiceLineItem.updateMany).mockResolvedValue({ count: 0 } as never)
})

describe("confirmSkuMatch vendor identity", () => {
  it("ends the earlier \"not this item\" for that product", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([] as never)
    vi.mocked(prisma.ingredientMatchDecision.findMany).mockResolvedValueOnce([
      { id: "d1", vendorName: "Vitco Foodservice", sku: "15726", productName: "HOUSE SAUCE", canonicalIngredientId: "canon-bulk" },
      { id: "d2", vendorName: "Vitco Foodservice", sku: "99", productName: "CUPS", canonicalIngredientId: "canon-bulk" },
    ] as never)
    await confirmSkuMatch({ lineItemId: "li-clicked", canonicalIngredientId: "canon-bulk" })
    expect(prisma.ingredientMatchDecision.updateMany).toHaveBeenCalledWith({ where: { id: { in: ["d1"] }, accountId: "acct-A" }, data: { status: "LIFTED" } })
  })

  it("keys the learned match on vendorMatchKey and stores the display name", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([] as never)

    await confirmSkuMatch({ lineItemId: "li-clicked", canonicalIngredientId: "canon-bulk" })

    expect(prisma.ingredientSkuMatch.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          // The account key, not the owner key: another owner of the
          // account may already have taught this SKU.
          accountId_vendorKey_sku: {
            accountId: "acct-A",
            vendorKey: "vitco foodservice",
            sku: "15726",
          },
        },
        create: expect.objectContaining({
          vendorName: "Vitco Foodservice",
          vendorKey: "vitco foodservice",
        }),
      })
    )
  })

  it("backfills history across every spelling of the vendor, not just the clicked one", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([
      { id: "li-caps", invoice: { vendorName: "VITCO FOODSERVICE" } },
      { id: "li-mixed", invoice: { vendorName: "Vitco Foodservice" } },
      { id: "li-spaced", invoice: { vendorName: "Vitco Food Service" } },
      { id: "li-other", invoice: { vendorName: "Bear State Kitchen" } },
    ] as never)
    vi.mocked(prisma.invoiceLineItem.updateMany).mockResolvedValue({ count: 3 } as never)

    const result = await confirmSkuMatch({
      lineItemId: "li-clicked",
      canonicalIngredientId: "canon-bulk",
    })

    expect(prisma.invoiceLineItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ["li-caps", "li-mixed", "li-spaced"] } },
      data: expect.objectContaining({
        canonicalIngredientId: "canon-bulk",
        matchSource: "sku",
      }),
    })
    expect(result.backfilled).toBe(3)
  })

  it("does not issue an update when no history matches the vendor key", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([
      { id: "li-other", invoice: { vendorName: "Bear State Kitchen" } },
    ] as never)

    const result = await confirmSkuMatch({
      lineItemId: "li-clicked",
      canonicalIngredientId: "canon-bulk",
    })

    expect(prisma.invoiceLineItem.updateMany).not.toHaveBeenCalled()
    expect(result.backfilled).toBe(0)
  })
})


describe("confirmSkuMatch account boundary", () => {
  it("refuses a canonical ingredient belonging to another account", async () => {
    // The line item is already scoped by `invoice: { accountId }`, but the
    // canonical arrives from the caller. Unchecked, this call would point
    // our invoice lines and our SKU match at another account's ingredient.
    vi.mocked(prisma.canonicalIngredient.findFirst).mockResolvedValue(null as never)

    await expect(
      confirmSkuMatch({ lineItemId: "li-clicked", canonicalIngredientId: "canon-theirs" })
    ).rejects.toThrow("Ingredient not found")

    expect(prisma.ingredientSkuMatch.upsert).not.toHaveBeenCalled()
    expect(prisma.invoiceLineItem.updateMany).not.toHaveBeenCalled()
  })

  it("looks the canonical up within the caller's account", async () => {
    vi.mocked(prisma.invoiceLineItem.findMany).mockResolvedValue([] as never)

    await confirmSkuMatch({ lineItemId: "li-clicked", canonicalIngredientId: "canon-bulk" })

    expect(prisma.canonicalIngredient.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "canon-bulk", accountId: "acct-A" },
      })
    )
  })
})

describe("confirmSkuMatch on a bill with no store", () => {
  it("creates no ingredient when the line has no code and the bill has no store", async () => {
    vi.mocked(prisma.invoiceLineItem.findFirst).mockResolvedValue({
      id: "li-1", sku: null, productName: "PAPER BAG", unit: "CS",
      invoice: { vendorName: "KEVIDKO", storeId: null },
    } as never)
    await expect(
      confirmSkuMatch({ lineItemId: "li-1", newCanonical: { name: "Paper bag", defaultUnit: "each" } }),
    ).rejects.toThrow("no store assigned")
    expect(prisma.canonicalIngredient.create).not.toHaveBeenCalled()
  })
})
