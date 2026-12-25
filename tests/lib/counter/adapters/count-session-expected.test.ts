// One past inventory's "Short or over" is Inventory's own missing figure: the
// item flow from the finished inventory before it, not the older estimate
// saved on its lines, which knew no add-ons and no moves between stores.

import { beforeEach, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ flows: vi.fn(), status: "COMPLETED", finished: [] as Array<{ id: string; storeId: string; flowAt: string }> }))
const line = (id: string, qty: number) => ({
  id: `l_${id}`, qtyInRecipeUnit: qty, nativeQty: qty, nativeUnit: "lb", estimatedQtyAtCount: 999, createdAt: new Date(), breakdown: null,
  canonicalIngredient: { id, name: id, recipeUnit: "lb", costPerRecipeUnit: 2 },
})
const lines = [line("beef", 80), line("salt", 5)]
vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockCount: {
      findMany: vi.fn(async () => [{ id: "c2", storeId: "s1", status: h.status, startedAt: new Date(), countedAt: new Date(), completedAt: new Date(), countedByUser: null, countedByCrewMember: null, lines }]),
      findFirst: vi.fn(async () => null),
    },
    stockCountLine: { findMany: vi.fn(async () => lines) },
    countItem: { findMany: vi.fn(async () => []) },
    canonicalIngredient: { findMany: vi.fn(async () => []) },
    ingredientModelState: { count: vi.fn(async () => 0) },
  },
}))
vi.mock("@/lib/account-stores", () => ({ getAccountStoreRows: vi.fn(async () => [{ id: "s1", name: "Hollywood" }]), getAccountStores: vi.fn(async () => []) }))
vi.mock("@/lib/counter/adapters/item-flow", () => ({ loadItemFlows: h.flows }))
vi.mock("@/lib/counter/adapters/inventory-plain", () => ({
  loadFinished: vi.fn(async () => h.finished),
  mark: (c: { id: string; flowAt: string }) => ({ countId: c.id, at: new Date(c.flowAt) }),
}))

import { getCountSessionSectionPromises } from "@/lib/counter/adapters/stock-counts"

const cell = async () => {
  const s = await getCountSessionSectionPromises({ countId: "c2", accountId: "a1" }).head
  if (s.status !== "ready") throw new Error(s.status)
  return s.data.cells.find((c) => c.label === "Short or over")!
}

beforeEach(() => {
  h.status = "COMPLETED"
  // Newest first, as `loadFinished` gives them, with a later one of this store's.
  h.finished = [
    { id: "c3", storeId: "s1", flowAt: "2026-12-21T06:00:00Z" },
    { id: "c2", storeId: "s1", flowAt: "2026-12-14T06:00:00Z" },
    { id: "other", storeId: "s2", flowAt: "2026-12-13T06:00:00Z" },
    { id: "c1", storeId: "s1", flowAt: "2026-12-07T06:00:00Z" },
  ]
  // beef: 10 lb short at $2. salt: no recipe uses it, so it can't be told.
  h.flows.mockReset().mockResolvedValue(new Map([["beef", { end: 80, short: 10 }], ["salt", { end: 5, short: null }]]))
})

it("is the flow's figure from the inventory before it, over the items the flow can tell", async () => {
  expect(await cell()).toMatchObject({ value: "$20", delta: "1 of 2 items compared" })
  expect(h.flows).toHaveBeenCalledWith({
    accountId: "a1", storeId: "s1",
    from: { countId: "c1", at: new Date("2026-12-07T06:00:00Z") }, to: { countId: "c2", at: new Date("2026-12-14T06:00:00Z") },
  })
})

it("has nothing to compare at the store's first inventory", async () => {
  h.finished = h.finished.slice(0, 3)
  expect((await cell()).value).toBe("—")
  expect(h.flows).not.toHaveBeenCalled()
})

it("keeps what was worked out while typing for one still open", async () => {
  h.status = "IN_PROGRESS"
  await cell()
  expect(h.flows).not.toHaveBeenCalled()
})
