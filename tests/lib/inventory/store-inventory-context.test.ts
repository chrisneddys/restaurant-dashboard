// The inventory dashboard used to call computeRunningOnHand +
// computeDailyDepletionRate once per ingredient, ~10 queries each. The batched
// readers in store-inventory-context.ts run the same arithmetic against one
// store-wide prefetch. These tests pin the two properties that matter:
// walkRecipeForIngredientSync agrees with the async walk it replaces, and the
// batched readers reproduce the per-ingredient formulas exactly.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    recipe: { findUnique: vi.fn(), findMany: vi.fn() },
  },
}))

import { prisma } from "@/lib/prisma"
import {
  walkRecipeForIngredient,
  walkRecipeForIngredientSync,
  RecipeWalkCycleError,
  type RecipeGraph,
} from "@/lib/inventory/recipe-walk"
import {
  runningOnHandFromContext,
  dailyDepletionRateFromContext,
  type StoreInventoryContext,
} from "@/lib/inventory/store-inventory-context"
import { depletionWindow, sumDeliveries } from "@/lib/inventory/usage-math"

beforeEach(() => {
  vi.clearAllMocks()
})

const line = (
  quantity: number,
  unit: string,
  ids: { canonicalIngredientId?: string; componentRecipeId?: string } = {},
) => ({
  quantity,
  unit,
  canonicalIngredientId: ids.canonicalIngredientId ?? null,
  componentRecipeId: ids.componentRecipeId ?? null,
})

describe("walkRecipeForIngredientSync", () => {
  it("matches the async walk on a nested recipe tree", async () => {
    const graph: RecipeGraph = new Map([
      ["burger", [line(2, "oz", { canonicalIngredientId: "beef" }), line(3, "ea", { componentRecipeId: "sauce" })]],
      ["sauce", [line(0.5, "oz", { canonicalIngredientId: "beef" })]],
    ])
    // async path reads the same tree one node at a time
    vi.mocked(prisma.recipe.findUnique).mockImplementation((async (args: {
      where: { id: string }
    }) => {
      const lines = graph.get(args.where.id)
      return lines ? { ingredients: lines } : null
    }) as never)

    const asyncQty = await walkRecipeForIngredient("burger", "beef", "oz")
    const syncQty = walkRecipeForIngredientSync(graph, "burger", "beef", "oz")

    expect(syncQty).toBe(asyncQty)
    expect(syncQty).toBeCloseTo(2 + 0.5 * 3, 10)
  })

  it("returns 0 for a recipe missing from the graph, like a null findUnique", () => {
    expect(walkRecipeForIngredientSync(new Map(), "gone", "beef", "oz")).toBe(0)
  })

  it("throws on a cycle rather than recursing forever", () => {
    const graph: RecipeGraph = new Map([
      ["a", [line(1, "ea", { componentRecipeId: "b" })]],
      ["b", [line(1, "ea", { componentRecipeId: "a" })]],
    ])
    expect(() => walkRecipeForIngredientSync(graph, "a", "x", "oz")).toThrow(
      RecipeWalkCycleError,
    )
  })
})

const INGREDIENT = { id: "beef", name: "Ground beef", recipeUnit: "oz" }
const ASOF = new Date("2026-08-17T20:00:00.000Z")

function ctx(overrides: Partial<StoreInventoryContext> = {}): StoreInventoryContext {
  return {
    storeId: "store-1",
    asOf: ASOF,
    lookbackDays: 14,
    recipeGraph: new Map([
      ["burger", [line(2, "oz", { canonicalIngredientId: "beef" })]],
    ]),
    recipeByItemName: new Map([["Burger", "burger"]]),
    sales: [],
    lastCountByIngredient: new Map(),
    deliveriesByIngredient: new Map(),
    adjustmentsByIngredient: new Map(),
    ...overrides,
  }
}

describe("runningOnHandFromContext", () => {
  it("is base + deliveries − depletion − adjustments", () => {
    const countedAt = new Date("2026-08-10T00:00:00.000Z")
    const result = runningOnHandFromContext(
      ctx({
        lastCountByIngredient: new Map([["beef", { qtyInRecipeUnit: 100, countedAt }]]),
        deliveriesByIngredient: new Map([
          ["beef", [{ quantity: 40, unit: "oz", invoiceDate: new Date("2026-08-12T00:00:00.000Z") }]],
        ]),
        sales: [
          {
            date: new Date("2026-08-13T00:00:00.000Z"),
            itemName: "Burger",
            fpQuantitySold: 5,
            tpQuantitySold: 3,
          },
        ],
        adjustmentsByIngredient: new Map([
          ["beef", [{ qty: 6, occurredAt: new Date("2026-08-14T00:00:00.000Z") }]],
        ]),
      }),
      INGREDIENT,
    )

    // 100 + 40 − (8 sold × 2 oz) − 6
    expect(result.onHand).toBeCloseTo(118, 10)
    expect(result.baseAt).toEqual(countedAt)
    expect(result.partial).toBe(false)
  })

  it("ignores deliveries, sales and adjustments from before the anchoring count", () => {
    const countedAt = new Date("2026-08-10T00:00:00.000Z")
    const before = new Date("2026-08-01T00:00:00.000Z")
    const result = runningOnHandFromContext(
      ctx({
        lastCountByIngredient: new Map([["beef", { qtyInRecipeUnit: 50, countedAt }]]),
        deliveriesByIngredient: new Map([
          ["beef", [{ quantity: 999, unit: "oz", invoiceDate: before }]],
        ]),
        sales: [
          { date: before, itemName: "Burger", fpQuantitySold: 100, tpQuantitySold: 0 },
        ],
        adjustmentsByIngredient: new Map([["beef", [{ qty: 999, occurredAt: before }]]]),
      }),
      INGREDIENT,
    )
    expect(result.onHand).toBe(50)
  })

  it("counts everything all-time when the ingredient has never been counted", () => {
    const result = runningOnHandFromContext(
      ctx({
        deliveriesByIngredient: new Map([
          ["beef", [{ quantity: 25, unit: "oz", invoiceDate: new Date("2020-01-01T00:00:00.000Z") }]],
        ]),
      }),
      INGREDIENT,
    )
    expect(result.baseAt).toBeNull()
    expect(result.onHand).toBe(25)
  })

  it("flags partial when a delivery unit will not convert", () => {
    const result = runningOnHandFromContext(
      ctx({
        deliveriesByIngredient: new Map([
          ["beef", [{ quantity: 3, unit: "crate", invoiceDate: new Date("2026-08-17T00:00:00.000Z") }]],
        ]),
      }),
      INGREDIENT,
    )
    expect(result.partial).toBe(true)
    expect(result.deliveriesQty).toBe(0)
  })

  it("returns an empty reading for an ingredient with no activity", () => {
    const result = runningOnHandFromContext(ctx(), INGREDIENT)
    expect(result.onHand).toBe(0)
    expect(result.deliveriesQty).toBe(0)
    expect(result.depletionQty).toBe(0)
  })
})

describe("dailyDepletionRateFromContext", () => {
  it("divides windowed depletion by the window length", () => {
    const result = dailyDepletionRateFromContext(
      ctx({
        sales: [
          {
            date: new Date("2026-08-16T00:00:00.000Z"),
            itemName: "Burger",
            fpQuantitySold: 7,
            tpQuantitySold: 0,
          },
        ],
      }),
      INGREDIENT,
    )
    expect(result.windowDays).toBe(14)
    expect(result.depletionQty).toBeCloseTo(14, 10)
    expect(result.ratePerDay).toBeCloseTo(1, 10)
  })

  it("anchors the window to a count inside the lookback", () => {
    const countedAt = new Date("2026-08-13T20:00:00.000Z")
    const result = dailyDepletionRateFromContext(
      ctx({
        lastCountByIngredient: new Map([["beef", { qtyInRecipeUnit: 0, countedAt }]]),
      }),
      INGREDIENT,
    )
    expect(result.windowStart).toEqual(countedAt)
    expect(result.windowDays).toBe(4)
  })

  it("ignores sales that predate the window", () => {
    const result = dailyDepletionRateFromContext(
      ctx({
        sales: [
          {
            date: new Date("2026-01-01T00:00:00.000Z"),
            itemName: "Burger",
            fpQuantitySold: 500,
            tpQuantitySold: 0,
          },
        ],
      }),
      INGREDIENT,
    )
    expect(result.depletionQty).toBe(0)
    expect(result.ratePerDay).toBe(0)
  })
})

describe("usage-math helpers", () => {
  it("clamps the depletion window to at least one day", () => {
    const { windowDays } = depletionWindow(ASOF, ASOF, 14)
    expect(windowDays).toBe(1)
  })

  it("sums convertible deliveries and reports unconvertible ones as partial", () => {
    const { deliveriesQty, partial } = sumDeliveries(
      [
        { quantity: 2, unit: "lb" },
        { quantity: 5, unit: "oz" },
        { quantity: 1, unit: "pallet" },
      ],
      "oz",
    )
    expect(deliveriesQty).toBeCloseTo(37, 6)
    expect(partial).toBe(true)
  })
})

describe("a count finished on Sunday evening", () => {
  // Monday's rows are dated midnight UTC Monday, before a 10 pm Sunday count.
  const row = (d: string, n: number) => ({ date: new Date(`${d}T00:00:00.000Z`), itemName: "Burger", fpQuantitySold: n, tpQuantitySold: 0 })
  const week = (last: { countedAt: string; doneAt?: string }) =>
    ctx({
      asOf: new Date("2026-12-16T18:00:00.000Z"), // Wed 10 am
      lastCountByIngredient: new Map([
        ["beef", { qtyInRecipeUnit: 100, countedAt: new Date(last.countedAt), ...(last.doneAt ? { doneAt: new Date(last.doneAt) } : {}) }],
      ]),
      deliveriesByIngredient: new Map([
        ["beef", [
          { quantity: 7, unit: "oz", invoiceDate: new Date("2026-12-13T00:00:00.000Z") }, // Sunday: on the counted shelf
          { quantity: 500, unit: "oz", invoiceDate: new Date("2026-12-14T00:00:00.000Z") },
        ]],
      ]),
      sales: [row("2026-12-13", 9), row("2026-12-14", 100), row("2026-12-15", 10)],
    })
  const onHand = (last: { countedAt: string; doneAt?: string }) => runningOnHandFromContext(week(last), INGREDIENT).onHand

  it("takes in all of Monday, whatever the hour of the count", () => {
    const want = 100 + 500 - 220
    expect(onHand({ countedAt: "2026-12-13T23:00:00Z" })).toBe(want) // 3 pm
    expect(onHand({ countedAt: "2026-12-14T06:00:00Z" })).toBe(want) // 10 pm
    expect(onHand({ countedAt: "2026-12-14T10:49:00Z" })).toBe(want) // 2:49 am Monday
    expect(dailyDepletionRateFromContext(week({ countedAt: "2026-12-14T06:00:00Z" }), INGREDIENT).depletionQty).toBe(220)
  })

  it("starts one filed to last week from the day it was really done", () => {
    const stamp = "2026-12-14T11:59:00Z"
    expect(onHand({ countedAt: stamp, doneAt: "2026-12-14T18:13:00Z" })).toBe(100 - 20) // Monday morning
    expect(onHand({ countedAt: stamp, doneAt: "2026-12-14T07:00:00Z" })).toBe(380) // Sunday night
  })

  it("leaves Monday out of a reading as of Sunday night", () => {
    const c = { ...week({ countedAt: "2026-12-07T06:00:00Z" }), asOf: new Date("2026-12-14T06:00:00.000Z") }
    expect(runningOnHandFromContext(c, INGREDIENT)).toMatchObject({ deliveriesQty: 7, depletionQty: 18 })
  })
})

describe("sales split at the cutoff", () => {
  // loadStoreInventoryContext reads sales day by day only after the oldest
  // last count (or the lookback), and sums everything older per item. Every
  // figure must equal the one a context holding every sale gives.
  const day = (d: string, fp: number, tp: number | null = null) => ({
    date: new Date(`${d}T00:00:00.000Z`),
    itemName: "Burger",
    fpQuantitySold: fp,
    tpQuantitySold: tp,
  })
  const all = [day("2026-06-01", 4, 1), day("2026-07-20", 2), day("2026-08-01", 3, 2), day("2026-08-12", 5), day("2026-08-15", 1, 1)]
  const countedAt = new Date("2026-08-01T19:00:00.000Z")
  const cutoff = new Date("2026-08-01T00:00:00.000Z") // the count's own day
  const split = {
    sales: all.filter((s) => s.date > cutoff),
    salesCutoff: cutoff,
    salesBefore: [{ itemName: "Burger", fpQuantitySold: 4 + 2 + 3, tpQuantitySold: 1 + 2 }],
  }
  const counted = new Map([["beef", { qtyInRecipeUnit: 100, countedAt }]])

  it("gives an ingredient that was never counted every sale ever", () => {
    const full = runningOnHandFromContext(ctx({ sales: all }), INGREDIENT)
    const cut = runningOnHandFromContext(ctx(split), INGREDIENT)
    expect(cut.depletionQty).toBe(full.depletionQty)
    expect(cut.onHand).toBe(full.onHand)
    expect(full.depletionQty).toBe((4 + 1 + 2 + 3 + 2 + 5 + 1 + 1) * 2)
  })

  it("gives a counted ingredient only the sales after its count", () => {
    const full = runningOnHandFromContext(ctx({ sales: all, lastCountByIngredient: counted }), INGREDIENT)
    const cut = runningOnHandFromContext(ctx({ ...split, lastCountByIngredient: counted }), INGREDIENT)
    expect(cut.onHand).toBe(full.onHand)
    expect(cut.depletionQty).toBe((5 + 1 + 1) * 2)
  })

  it("leaves the depletion rate unchanged", () => {
    for (const lastCount of [new Map(), counted]) {
      const full = dailyDepletionRateFromContext(ctx({ sales: all, lastCountByIngredient: lastCount }), INGREDIENT)
      const cut = dailyDepletionRateFromContext(ctx({ ...split, lastCountByIngredient: lastCount }), INGREDIENT)
      expect(cut).toEqual(full)
    }
  })
})
