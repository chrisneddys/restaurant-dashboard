import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({ sub: vi.fn(), recipe: vi.fn(), create: vi.fn(), scope: vi.fn(), stores: vi.fn(), upsert: vi.fn() }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { otterOrderSubItem: { findFirst: m.sub }, recipe: { findFirst: m.recipe }, otterSubItemMapping: { createMany: m.create } } }))
vi.mock("@/lib/auth-scope", () => ({ getAuthScope: m.scope }))
vi.mock("@/lib/account-stores", () => ({ getAccountStores: m.stores }))
vi.mock("@/app/actions/recipe-actions", () => ({ upsertRecipe: m.upsert }))

import { setAddOnRecipe } from "@/lib/counter/actions/add-ons"

describe("setAddOnRecipe", () => {
  beforeEach(() => {
    for (const f of Object.values(m)) f.mockReset()
    m.scope.mockResolvedValue({ accountId: "acc" })
    m.stores.mockResolvedValue([{ id: "s1" }, { id: "s2" }])
    m.sub.mockResolvedValue({ name: "Light Salt" })
    m.recipe.mockResolvedValue(null)
    m.upsert.mockResolvedValue({ id: "new" })
  })

  it("ties the code to an account recipe at every store, never over one already set", async () => {
    m.recipe.mockResolvedValue({ id: "r1" })
    expect(await setAddOnRecipe("sku", { recipeId: "r1" })).toEqual({ ok: true, recipeId: "r1" })
    expect(m.recipe.mock.calls[0][0].where).toEqual({ id: "r1", accountId: "acc" })
    expect(m.create).toHaveBeenCalledWith({
      data: ["s1", "s2"].map((storeId) => ({ storeId, skuId: "sku", otterSubItemName: "Light Salt", recipeId: "r1" })),
      skipDuplicates: true,
    })
  })

  it("refuses another account's recipe, and a code this account never rang", async () => {
    expect((await setAddOnRecipe("sku", { recipeId: "theirs" })).ok).toBe(false)
    m.sub.mockResolvedValue(null)
    expect((await setAddOnRecipe("nope", { start: "nothing" })).ok).toBe(false)
    expect(m.create).not.toHaveBeenCalled()
  })

  it("writes a $0 recipe for one that costs nothing, and an open one to fill in", async () => {
    await setAddOnRecipe("sku", { start: "nothing" })
    expect(m.upsert.mock.calls[0][0]).toMatchObject({ itemName: "Mod: Light Salt", category: "Modifier", foodCostOverride: 0 })
    await setAddOnRecipe("sku", { start: "recipe" })
    expect(m.upsert.mock.calls[1][0].foodCostOverride).toBeNull()
  })

  it("never turns a recipe that already has a cost into a free one", async () => {
    m.recipe.mockResolvedValue({ id: "exists" })
    expect((await setAddOnRecipe("sku", { start: "nothing" })).ok).toBe(false)
    expect(m.upsert).not.toHaveBeenCalled()
  })
})
