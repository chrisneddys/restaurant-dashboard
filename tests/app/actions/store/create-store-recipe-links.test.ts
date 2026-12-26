// A new store starts with the recipe links its account already made, so its
// toppings are not costed at $0 until someone links them again.

import { describe, it, expect, vi } from "vitest"

const tx = vi.hoisted(() => ({
  store: { create: vi.fn() },
  otterItemMapping: { findMany: vi.fn(), createMany: vi.fn() },
  otterSubItemMapping: { findMany: vi.fn(), createMany: vi.fn() },
}))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }))
vi.mock("@/lib/auth-scope", () => ({ getSession: async () => ({ user: { id: "u1", accountId: "acct-A", role: "OWNER" } }) }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/prisma", () => ({ prisma: { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) } }))

import { createStore } from "@/app/actions/store/crud-actions"

describe("createStore", () => {
  it("copies the account's own recipe links, newest first", async () => {
    tx.store.create.mockResolvedValue({ id: "new", name: "Burbank" })
    tx.otterItemMapping.findMany.mockResolvedValue([{ otterItemName: "Single Slider", skuId: null, recipeId: "r1" }])
    tx.otterSubItemMapping.findMany.mockResolvedValue([
      { skuId: "s1", otterSubItemName: "Add Tomato", recipeId: "r2" },
      { skuId: "s1", otterSubItemName: "Tomato", recipeId: "r-old" },
    ])
    const form = new FormData()
    form.set("name", "Burbank")

    expect(await createStore(form)).toMatchObject({ success: true, store: { id: "new" } })
    for (const m of [tx.otterItemMapping, tx.otterSubItemMapping]) {
      expect(m.findMany.mock.calls[0][0]).toMatchObject({
        where: { store: { accountId: "acct-A" }, recipe: { accountId: "acct-A" }, storeId: { not: "new" } },
        orderBy: { confirmedAt: "desc" },
      })
    }
    expect(tx.otterItemMapping.createMany).toHaveBeenCalledWith({
      data: [{ otterItemName: "Single Slider", skuId: null, recipeId: "r1", storeId: "new" }],
      skipDuplicates: true,
    })
    const addOns = tx.otterSubItemMapping.createMany.mock.calls[0][0]
    expect(addOns.skipDuplicates).toBe(true)
    expect(addOns.data[0]).toEqual({ skuId: "s1", otterSubItemName: "Add Tomato", recipeId: "r2", storeId: "new" })
  })
})
