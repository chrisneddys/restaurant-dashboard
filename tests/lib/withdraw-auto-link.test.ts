// Taking an automatic link back: its lines, the later bills its learned code
// linked, the code itself, and a standing "no".

import { beforeEach, describe, expect, it, vi } from "vitest"

const { db } = vi.hoisted(() => {
  const db = {
    ingredientMatchDecision: { findFirst: vi.fn(), update: vi.fn() },
    invoiceLineItem: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    canonicalIngredient: { updateMany: vi.fn() },
    ingredientSkuMatch: { deleteMany: vi.fn() },
    ingredientAlias: { deleteMany: vi.fn() },
    $transaction: vi.fn(),
  }
  return { db }
})
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/ingredient-cost", () => ({ recomputeCanonicalCost: vi.fn() }))

import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { withdrawAutoLink } from "@/lib/withdraw-auto-link"

const decision = {
  id: "d1", sku: "7064617", vendorName: "Sysco", productName: "Cup Clear 16 OZ", canonicalIngredientId: "lid",
  linkedLineItemIds: ["l1"], createdAt: new Date("2026-12-23T14:01:00Z"),
}

beforeEach(() => {
  vi.clearAllMocks()
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db))
  db.ingredientMatchDecision.findFirst.mockResolvedValue(decision)
  vi.mocked(recomputeCanonicalCost).mockResolvedValue({ status: "updated" } as never)
  db.invoiceLineItem.updateMany.mockResolvedValue({ count: 2 })
})

describe("withdrawAutoLink", () => {
  it("unlinks its lines and the later bills its code linked", async () => {
    db.invoiceLineItem.findMany.mockResolvedValue([
      { id: "l2", invoice: { vendorName: "SYSCO" } },
      { id: "other-vendor", invoice: { vendorName: "KEVIDKO" } },
    ])
    expect(await withdrawAutoLink("acct", "d1")).toBe(2)
    expect(db.invoiceLineItem.findMany.mock.calls[0][0].where).toMatchObject({
      sku: "7064617", matchSource: "sku", matchedAt: { gte: decision.createdAt }, invoice: { accountId: "acct" },
    })
    expect(db.invoiceLineItem.updateMany.mock.calls[0][0].where).toMatchObject({
      id: { in: ["l1", "l2"] },
      canonicalIngredientId: "lid",
      invoice: { accountId: "acct" },
    })
    expect(db.ingredientSkuMatch.deleteMany.mock.calls[0][0].where).toMatchObject({ accountId: "acct", sku: "7064617", canonicalIngredientId: "lid" })
    expect(db.ingredientMatchDecision.update.mock.calls[0][0]).toMatchObject({ where: { id: "d1" }, data: { status: "UNDONE" } })
    expect(recomputeCanonicalCost).toHaveBeenCalledWith("lid")
  })

  it("forgets only its own stores' name when there is no code", async () => {
    db.ingredientMatchDecision.findFirst.mockResolvedValue({ ...decision, sku: null })
    db.invoiceLineItem.findMany
      .mockResolvedValueOnce([{ invoice: { storeId: "s1" } }, { invoice: { storeId: null } }])
      .mockResolvedValueOnce([{ id: "l9", invoice: { vendorName: "Sysco" } }])
    await withdrawAutoLink("acct", "d1")
    expect(db.invoiceLineItem.findMany.mock.calls[1][0].where).toMatchObject({ matchSource: "alias", invoice: { accountId: "acct", storeId: { in: ["s1"] } } })
    expect(db.invoiceLineItem.updateMany.mock.calls[0][0].where.id).toEqual({ in: ["l1", "l9"] })
    expect(db.ingredientSkuMatch.deleteMany).not.toHaveBeenCalled()
    expect(db.ingredientAlias.deleteMany.mock.calls[0][0].where).toMatchObject({ storeId: { in: ["s1"] }, store: { accountId: "acct" } })
  })

  it("clears a price that came only from the wrong bill", async () => {
    db.invoiceLineItem.findMany.mockResolvedValue([])
    db.invoiceLineItem.findFirst.mockResolvedValue(null)
    vi.mocked(recomputeCanonicalCost).mockResolvedValue({ status: "unchanged", reason: "no-match" } as never)
    await withdrawAutoLink("acct", "d1")
    expect(db.canonicalIngredient.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: "lid", accountId: "acct", costLocked: false, costSource: "invoice" },
      data: { costPerRecipeUnit: null },
    })
  })

  it("keeps the price while another bill, one not set aside, still carries the item", async () => {
    db.invoiceLineItem.findMany.mockResolvedValue([])
    db.invoiceLineItem.findFirst.mockResolvedValue({ id: "in-review" })
    vi.mocked(recomputeCanonicalCost).mockResolvedValue({ status: "unchanged", reason: "no-match" } as never)
    await withdrawAutoLink("acct", "d1")
    expect(db.invoiceLineItem.findFirst.mock.calls[0][0].where.invoice).toEqual({ accountId: "acct", status: { not: "REJECTED" } })
    expect(db.canonicalIngredient.updateMany).not.toHaveBeenCalled()
  })

  it("does nothing for a link that is not live on this account", async () => {
    db.ingredientMatchDecision.findFirst.mockResolvedValue(null)
    expect(await withdrawAutoLink("acct", "d1")).toBeNull()
    expect(db.$transaction).not.toHaveBeenCalled()
  })
})
