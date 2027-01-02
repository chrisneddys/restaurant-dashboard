// Lettuce, tomato and onion are in no burger's own recipe: they are used
// through add-ons. Product usage left those out and called them bought and
// never used.

import { expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    canonicalIngredient: { findMany: vi.fn(async () => [{ id: "tomato", name: "tomato" }]) },
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      const text = strings.join(" ")
      if (text.includes("canonicalIngredientId") && text.includes("extendedPrice")) return [{ cid: "tomato", spend: "60" }]
      if (text.includes("lineCost")) return [{ d: new Date("2026-12-14T00:00:00Z"), v: "50" }]
      return []
    }),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn(async () => [{ id: "s1" }]) }))
vi.mock("@/lib/canonical-cost-batch", () => ({ batchCanonicalCosts: vi.fn(async () => new Map([["tomato", { unitCost: 0.4, unit: "each", yieldFactor: 0.8 }]])) }))
vi.mock("@/lib/recipe-cost", async (orig) => ({ ...(await orig<object>()), batchRecipeCosts: vi.fn(async () => new Map()) }))
const h = vi.hoisted(() => ({ use: vi.fn(), sold: vi.fn() }))
vi.mock("@/lib/counter/adapters/bought-vs-sold", () => ({ loadUseInputs: h.use, loadAddOnRows: h.sold }))

import { buildUseBook } from "@/lib/counter/bought-vs-sold"
import { loadUsage } from "@/lib/counter/adapters/product-usage"

it("counts what add-ons used of an ingredient, once per use, with its trim in the cost", async () => {
  const item = { ingredientId: "tomato", rawName: "tomato", name: "Tomato", unit: "each", cost: 0.5, layers: [] }
  const recipes = new Map([["add", { name: "Mod: Add Tomato", servingSize: 1, yieldUnit: null, lines: [{ quantity: 1, unit: "each", canonicalIngredientId: "tomato", componentRecipeId: null }] }]])
  h.use.mockResolvedValue({
    items: [item],
    boughtAs: new Map(),
    book: buildUseBook(recipes as never, [item] as never),
    itemRecipe: () => undefined,
    addOnRecipe: (_s: string, sku: string) => (sku === "sku" ? "add" : undefined),
  })
  h.sold.mockResolvedValue([{ storeId: "s1", seg: 0, canceled: false, parentName: "Burger", skuId: "sku", name: "Add Tomato", subHeader: null, uses: 100 }])

  const d = await loadUsage({ accountId: "a1", storeId: "s1", range: { start: new Date(2026, 11, 14), end: new Date(2026, 11, 20) } })
  expect(d.rows).toEqual([expect.objectContaining({ id: "tomato", theoretical: 50, purchased: 60, gap: 10 })])
  expect(d.attributed).toBe(50)
  expect(h.sold.mock.calls[0][0]).toMatchObject({ accountId: "a1", storeIds: ["s1"], from: new Date("2026-12-14T08:00:00Z"), to: new Date("2026-12-21T08:00:00Z") })
})
