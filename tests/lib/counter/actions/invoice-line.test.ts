// "Wrong ingredient? Change it": the whole product moves, what was learned is
// forgotten, and the wrong pair is kept as a standing "no".

import { beforeEach, expect, it, vi } from "vitest"

const h = vi.hoisted(() => {
  const tx = {
    invoiceLineItem: { updateMany: vi.fn() },
    ingredientSkuMatch: { deleteMany: vi.fn() },
    ingredientAlias: { deleteMany: vi.fn() },
    ingredientMatchDecision: { updateMany: vi.fn(), createMany: vi.fn() },
  }
  return {
    tx,
    role: "OWNER",
    line: null as unknown,
    prisma: {
      invoiceLineItem: { findFirst: vi.fn(), findMany: vi.fn() },
      canonicalIngredient: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
      $transaction: vi.fn(async (f: (t: unknown) => unknown) => f(tx)),
    },
    confirm: vi.fn(),
    recost: vi.fn(async (): Promise<unknown> => ({ status: "updated" })),
  }
})
vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: (r: string) => r === "OWNER" }))
vi.mock("@/lib/auth-scope", () => ({ getSession: vi.fn(async () => ({ user: { role: h.role, accountId: "a1" } })) }))
vi.mock("@/lib/cache/cached", () => ({ bustTags: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/ingredient-cost", () => ({ recomputeCanonicalCost: h.recost }))
vi.mock("@/app/actions/ingredient-match-actions", () => ({ confirmSkuMatch: h.confirm }))

import { changeLineIngredient } from "@/lib/counter/actions/invoice-line"

const line = { id: "l1", sku: "7064617", productName: "Cup 16oz", canonicalIngredientId: "lid", invoice: { vendorName: "Sysco Los Angeles", storeId: "s1" } }

beforeEach(() => {
  vi.clearAllMocks()
  h.role = "OWNER"
  h.prisma.invoiceLineItem.findFirst.mockResolvedValue(line)
  h.prisma.invoiceLineItem.findMany.mockResolvedValue([
    { id: "l1", productName: "Cup 16oz", invoice: { vendorName: "Sysco Los Angeles" } },
    { id: "l2", productName: "CUP 16 OZ", invoice: { vendorName: "SYSCO LOS ANGELES" } },
    { id: "l3", productName: "Other", invoice: { vendorName: "Vitco" } },
  ])
  h.prisma.canonicalIngredient.findFirst.mockResolvedValue({ id: "cup" })
  h.tx.invoiceLineItem.updateMany.mockResolvedValue({ count: 2 })
  h.confirm.mockResolvedValue({ backfilled: 2, canonicalIngredientId: "cup" })
})

it("moves every line of that vendor and item number, and remembers the wrong pair", async () => {
  expect(await changeLineIngredient({ lineId: "l1", itemId: "cup" })).toEqual({ ok: true, lines: 2 })
  expect(h.tx.invoiceLineItem.updateMany.mock.calls[0][0].where).toEqual({ id: { in: ["l1", "l2"] }, canonicalIngredientId: "lid", invoice: { accountId: "a1" } })
  expect(h.tx.ingredientSkuMatch.deleteMany.mock.calls[0][0].where).toMatchObject({ accountId: "a1", sku: "7064617", canonicalIngredientId: "lid" })
  const kept = h.tx.ingredientMatchDecision.createMany.mock.calls[0][0].data
  expect(kept.map((d: { productName: string; status: string }) => [d.productName, d.status])).toEqual([["Cup 16oz", "UNDONE"], ["CUP 16 OZ", "UNDONE"]])
  expect(h.confirm).toHaveBeenCalledWith({ lineItemId: "l1", canonicalIngredientId: "cup" })
  expect(h.recost).toHaveBeenCalledWith("lid")
})

it("only takes the link off when no ingredient is picked", async () => {
  expect(await changeLineIngredient({ lineId: "l1", itemId: null })).toEqual({ ok: true, lines: 2 })
  expect(h.confirm).not.toHaveBeenCalled()
})

it("clears the old item's price when that line was its only bill", async () => {
  h.recost.mockResolvedValueOnce({ status: "unchanged", reason: "no-match" })
  h.prisma.invoiceLineItem.findFirst.mockResolvedValueOnce(line).mockResolvedValueOnce(null)
  await changeLineIngredient({ lineId: "l1", itemId: null })
  expect(h.prisma.canonicalIngredient.updateMany.mock.calls[0][0]).toMatchObject({
    where: { id: "lid", accountId: "a1", costLocked: false, costSource: "invoice" },
    data: { costPerRecipeUnit: null },
  })
  h.prisma.canonicalIngredient.updateMany.mockClear()
  h.recost.mockResolvedValueOnce({ status: "unchanged", reason: "no-match" })
  await changeLineIngredient({ lineId: "l1", itemId: null })
  expect(h.prisma.canonicalIngredient.updateMany).not.toHaveBeenCalled()
})

it("refuses another account's line or ingredient, and a person who is not an owner", async () => {
  h.prisma.canonicalIngredient.findFirst.mockResolvedValueOnce(null)
  expect((await changeLineIngredient({ lineId: "l1", itemId: "theirs" })).ok).toBe(false)
  expect(h.prisma.canonicalIngredient.findFirst.mock.calls[0][0].where).toEqual({ id: "theirs", accountId: "a1" })
  h.prisma.invoiceLineItem.findFirst.mockResolvedValueOnce(null)
  expect((await changeLineIngredient({ lineId: "theirs", itemId: null })).ok).toBe(false)
  h.role = "MANAGER"
  expect((await changeLineIngredient({ lineId: "l1", itemId: null })).ok).toBe(false)
  expect(h.prisma.$transaction).not.toHaveBeenCalled()
})
