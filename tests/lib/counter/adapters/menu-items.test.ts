// Menu items + New menu item adapters, with Prisma mocked.
//
// What is pinned: a dish is a recipe (three POS names, one row); figures are
// the booked DailyCogsItem sums, not recomputed; an UNMAPPED name that has
// since been mapped stops showing as "not costed"; an old ingredient price
// lands in Needs you; every query is filtered by accountId.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    recipe: { findMany: vi.fn() },
    dailyCogsItem: { findMany: vi.fn(), groupBy: vi.fn() },
    otterItemMapping: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
vi.mock("@/lib/counter/item-discounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/counter/item-discounts")>()),
  getItemDiscounts: vi.fn(async () => new Map()),
}))

import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { loadMenuItems } from "@/lib/counter/adapters/menu-items"
import { loadMenuItemStart } from "@/lib/counter/adapters/menu-item-start"
import { cogsGroupBy, cogsRaw, type FixtureCogsRow } from "../fixtures/item-economics"
import { sqlCall } from "../../../helpers/cogs-numeric-sql"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const NOW = new Date("2026-10-28T12:00:00Z")
const RANGE = { start: new Date("2026-09-28"), end: new Date("2026-10-27") }

const RECIPES = [
  {
    id: "r_double",
    itemName: "Double Slider",
    category: "Sliders",
    isSellable: true,
    foodCostOverride: null,
    ingredients: [
      { canonicalIngredientId: "ci_beef", componentRecipeId: null },
      { canonicalIngredientId: "ci_cheese", componentRecipeId: null },
    ],
    _count: { ingredients: 2 },
  },
  {
    id: "r_reverse",
    itemName: "The Reverse Bun",
    category: "Sliders",
    isSellable: true,
    foodCostOverride: null,
    ingredients: [],
    _count: { ingredients: 0 },
  },
  {
    id: "r_mod",
    itemName: "Chris's Way",
    category: "Modifier",
    isSellable: true,
    foodCostOverride: null,
    ingredients: [{ canonicalIngredientId: "ci_sauce", componentRecipeId: null }],
    _count: { ingredients: 1 },
  },
]

function cogs(itemName: string, recipeId: string | null, qty: number, rev: number, cost: number, extra = {}) {
  return {
    storeId: "s_hw",
    date: new Date("2026-10-01T00:00:00Z"),
    recipeId,
    itemName,
    category: recipeId ? "Sliders" : "Desserts",
    qtySold: qty,
    salesRevenue: rev,
    lineCost: cost,
    status: recipeId ? "COSTED" : "UNMAPPED",
    partialCost: false,
    costSource: "invoice",
    ...extra,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  asMock(getScopedStores).mockResolvedValue([{ id: "s_hw", name: "Hollywood" }])
  asMock(prisma.recipe.findMany).mockResolvedValue(RECIPES)
  const rows = [
    cogs("Double Slider", "r_double", 100, 800, 150),
    cogs("Chris N Eddy's Slider", "r_double", 50, 400, 75),
    cogs("The Reverse Bun", "r_reverse", 10, 90, 0, { status: "MISSING_COST" }),
    cogs("CVT Ice Cream - Vanilla", null, 2, 10, 0),
    cogs("Shake Special", null, 4, 30, 0),
    cogs("Open item 4.99", null, 1, 5, 0),
  ]
  asMock(prisma.dailyCogsItem.findMany).mockResolvedValue(rows)
  asMock(prisma.dailyCogsItem.groupBy).mockImplementation(cogsGroupBy(rows as FixtureCogsRow[]))
  asMock(prisma.otterItemMapping.findMany).mockResolvedValue([
    { recipeId: "r_double", otterItemName: "Double Slider" },
    { recipeId: "r_double", otterItemName: "Chris N Eddy's Slider" },
    // Linked after the last COGS run: its rows still say UNMAPPED.
    { recipeId: "r_double", otterItemName: "Shake Special" },
  ])
  // The grouped DailyCogsItem reads (getItemEconomics and the dish query) are
  // answered over `rows`; the other raw query is the ingredient price read.
  asMock(prisma.$queryRaw).mockImplementation(
    cogsRaw(rows as FixtureCogsRow[], async () => [
      { id: "ci_cheese", name: "American Cheese", vendor: "Premier Deli", last: new Date("2026-04-08") },
      { id: "ci_beef", name: "Ground Beef", vendor: "Premier Meats", last: new Date("2026-10-20") },
    ]),
  )
})

/** Every raw query the load ran, as text and bound values. */
const rawCalls = () => asMock(prisma.$queryRaw).mock.calls.map((c) => sqlCall(c))
/** The dish query: the one raw read that groups by recipe first. */
const dishQuery = () => rawCalls().find((c) => c.text.includes('d."recipeId" AS "recipeId"'))!

describe("loadMenuItems", () => {
  it("groups POS names under their recipe and reads the booked figures", async () => {
    const d = await loadMenuItems({ range: RANGE, storeId: null, accountId: "acc_1", now: NOW })
    const double = d.items.find((i) => i.id === "r_double")!
    expect(double.sold).toBe(150)
    expect(double.posNames).toBe(3)
    expect(double.plateCost).toBe("$1.50") // (150 + 75) / 150, as booked
    // Collected over units, weighted: (800 + 400) / 150 — no deals here.
    expect(double.avgPrice).toBe("$8.00")
    expect(double.keep).toBe("$6.50")
    // A recipe that walks to nothing has no food cost — never 0%.
    expect(d.items.find((i) => i.id === "r_reverse")!.foodCostPct).toBeNull()
    expect(double.photo?.thumb).toContain("chris-n-eddy-s-slider-chris")
    // Modifiers are add-ons, not dishes on the menu.
    expect(d.items.map((i) => i.id)).not.toContain("r_mod")
  })

  it("lists what needs the owner and skips names linked since the last run", async () => {
    const d = await loadMenuItems({ range: RANGE, storeId: null, accountId: "acc_1", now: NOW })
    const keys = d.needs.map((n) => n.key)
    expect(keys).toContain("pos:CVT Ice Cream - Vanilla:Desserts")
    expect(keys).toContain("empty:r_reverse")
    expect(keys).toContain("stale:ci_cheese")
    expect(keys).not.toContain("stale:ci_beef")
    expect(keys.some((k) => k.includes("Shake Special"))).toBe(false)
    expect(keys.some((k) => k.toLowerCase().includes("open item"))).toBe(false)
    const pos = d.needs.find((n) => n.key.startsWith("pos:"))!
    expect(pos.act.href).toBe("/dashboard/menu/items/new?pos=CVT%20Ice%20Cream%20-%20Vanilla")
    expect(d.items.find((i) => i.id === "r_double")!.glyph).toBe("open")
    expect(d.items.find((i) => i.id === "r_reverse")!.glyph).toBe("miss")
  })

  it("filters every query by accountId", async () => {
    await loadMenuItems({ range: RANGE, storeId: null, accountId: "acc_1", now: NOW })
    expect(getScopedStores).toHaveBeenCalledWith("acc_1", null)
    expect(asMock(prisma.recipe.findMany).mock.calls[0][0].where).toMatchObject({ accountId: "acc_1" })
    // Both DailyCogsItem reads (the dish query and getItemEconomics) take the
    // store ids AND join "Store" on the account.
    const cogsReads = rawCalls().filter((c) => c.text.includes('FROM "DailyCogsItem" d'))
    expect(cogsReads).toHaveLength(2)
    for (const c of cogsReads) {
      expect(c.text).toContain('JOIN "Store" s ON s."id" = d."storeId"')
      expect(c.text).toContain('s."accountId" =')
      expect(c.values.slice(0, 2)).toEqual([["s_hw"], "acc_1"])
    }
    expect(asMock(prisma.otterItemMapping.findMany).mock.calls[0][0].where.recipe).toEqual({ accountId: "acc_1" })
    const sql = rawCalls().find((c) => c.text.includes('"Invoice"'))!
    expect(sql.text).toContain('i."accountId" =')
    expect(sql.values).toContain("acc_1")
  })
})

describe("loadMenuItemStart", () => {
  it("offers what is selling with no recipe, empty recipes, and dishes to copy", async () => {
    const d = await loadMenuItemStart({ accountId: "acc_1", now: NOW })
    expect(d.selling.map((s) => s.name)).toEqual(["CVT Ice Cream - Vanilla"])
    expect(d.empty.map((r) => r.id)).toEqual(["r_reverse"])
    expect(d.copy.map((r) => r.id)).toEqual(["r_double"])
    expect(d.copy[0]).toMatchObject({ lines: 2, sold: 150 })
    expect(d.categories).toEqual(["Sliders"])
    expect(asMock(prisma.recipe.findMany).mock.calls[0][0].where).toMatchObject({ accountId: "acc_1" })
    expect(getScopedStores).toHaveBeenCalledWith("acc_1", null)
  })

  it("never offers a packaging row as a dish to start a recipe for", async () => {
    await loadMenuItemStart({ accountId: "acc_1", now: NOW })
    expect(asMock(prisma.dailyCogsItem.findMany).mock.calls[0][0].where.category).toEqual({ not: "Packaging" })
  })
})

describe("packaging rows", () => {
  it("are not read as dishes, so 'Packaging - 9x6' never lands under no recipe", async () => {
    // The materializer writes one `category: "Packaging"` row per container
    // group, with no recipe. Read with the dishes, each counted as unmapped.
    await loadMenuItems({ range: RANGE, storeId: null, accountId: "acc_1", now: NOW })
    const q = dishQuery()
    expect(q.text).toContain('AND d."category" <> ?')
    expect(q.values.at(-1)).toBe("Packaging")
  })
})
