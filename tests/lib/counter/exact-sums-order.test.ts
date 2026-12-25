// The five loaders that add `DailyCogsItem` float8 columns now sum them in the
// database as exact numeric, in a stated order, and convert once:
//
//   getItemEconomics (item-economics.ts), loadMenuItems (adapters/menu-items.ts),
//   loadUsage
//   (adapters/product-usage.ts), getPackagingCostData (packaging-costs.ts).
//
// For each:
// - the order the fake database meets the rows changes no output bit (it could
//   before: a float8 SUM and row-by-row JS addition both depend on it);
// - on values a double holds exactly, the figures are the ones the old row
//   order sums gave;
// - the rows that count are the ones they counted (account, stores, days,
//   status, Packaging in or out) — except that Product
//   usage's theoretical and Packaging's total COGS now leave UNMAPPED rows out,
//   the statement's rule, which on rows whose UNMAPPED cost is $0 (real data)
//   changes nothing.
//
// The fake database is `tests/helpers/cogs-numeric-sql.ts`: each float8 cast
// to numeric at 15 significant digits, then summed exactly, as Postgres does.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    recipe: { findMany: vi.fn() },
    otterItemMapping: { findMany: vi.fn() },
    store: { findFirst: vi.fn() },
    canonicalIngredient: { findMany: vi.fn() },
    stockCount: { findMany: vi.fn() },
    stockCountLine: { findMany: vi.fn() },
    invoice: { findFirst: vi.fn() },
    invoiceLineItem: { aggregate: vi.fn(), findMany: vi.fn() },
    otterOrder: { groupBy: vi.fn(), findMany: vi.fn() },
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn(), getAccountStoreRows: vi.fn() }))
vi.mock("@/lib/counter/item-discounts", async (orig) => ({
  ...(await orig<typeof import("@/lib/counter/item-discounts")>()),
  getItemDiscounts: vi.fn(),
}))
vi.mock("@/lib/recipe-cost", () => ({ batchRecipeCosts: vi.fn() }))
// No add-ons here: what they use has its own test (product-usage-add-ons).
vi.mock("@/lib/canonical-cost-batch", () => ({ batchCanonicalCosts: vi.fn(async () => new Map()) }))
vi.mock("@/lib/counter/adapters/bought-vs-sold", () => ({
  loadUseInputs: vi.fn(async () => ({ items: [], book: {}, itemRecipe: () => undefined, addOnRecipe: () => undefined })),
  loadAddOnRows: vi.fn(async () => []),
}))

import { prisma } from "@/lib/prisma"
import { getAccountStoreRows, getScopedStores } from "@/lib/account-stores"
import { getItemDiscounts, type ItemDiscountEntry } from "@/lib/counter/item-discounts"
import { batchRecipeCosts } from "@/lib/recipe-cost"
import { foldItemEconomics, getItemEconomics, type ItemEconomicsResult } from "@/lib/counter/item-economics"
import { loadMenuItems } from "@/lib/counter/adapters/menu-items"
import { loadUsage } from "@/lib/counter/adapters/product-usage"
import { getPackagingCostData } from "@/lib/packaging-costs"
import { answerCogsNumericSql, type NumericCogsRow } from "../../helpers/cogs-numeric-sql"
import { DecimalSum, sumDecimalText } from "@/lib/exact-sum"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

function mulberry32(seed: number) {
  let a = seed
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffled<T>(xs: T[], seed: number): T[] {
  const rand = mulberry32(seed)
  const out = [...xs]
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[out[i], out[j]] = [out[j], out[i]]
  }
  return out
}

const storeAccount = new Map([
  ["s1", "acct-A"],
  ["s2", "acct-A"],
  ["x9", "acct-B"],
])

const DAY = 86_400_000
const day0 = Date.UTC(2026, 9, 31) // Oct 31: one day before the range
const FIRST = new Date(Date.UTC(2026, 10, 1))
const LAST_END = new Date(Date.UTC(2026, 10, 14, 23, 59, 59))
const inRange = (r: NumericCogsRow) => r.date >= FIRST && r.date <= LAST_END

const ITEMS = [
  { itemName: "Signature Slider", category: "Sliders", recipeId: "r_slider" },
  { itemName: "Double Slider", category: "Sliders", recipeId: "r_double" },
  { itemName: "Fries", category: "Sides", recipeId: "r_fries" },
  { itemName: "Mystery", category: "Specials", recipeId: null },
  { itemName: "Packaging - medium 6x6", category: "Packaging", recipeId: null },
  { itemName: "Packaging - 9x6", category: "Packaging", recipeId: null },
  { itemName: "Packaging - 1-compartment", category: "Packaging", recipeId: null },
  { itemName: "Packaging - bag", category: "Packaging", recipeId: null },
]

/**
 * Three stores (x9 is another account's), Oct 31..Nov 15 (a day outside the
 * range on each side), every item every store-day, a mix of statuses, partial
 * days and cost sources, two rows for some store-day-items (as when a name is
 * filed under the same category twice by two materializer runs). `money`
 * decides whether amounts are arbitrary floats or exact binary fractions.
 */
function fixture(money: (rand: () => number) => number): NumericCogsRow[] {
  const rand = mulberry32(20261211)
  const rows: NumericCogsRow[] = []
  for (let d = 0; d < 16; d++) {
    const date = new Date(day0 + d * DAY)
    for (const storeId of ["s1", "s2", "x9"]) {
      for (const it of ITEMS) {
        const copies = rand() < 0.3 ? 2 : 1
        for (let c = 0; c < copies; c++) {
          const packaging = it.category === "Packaging"
          const status = it.recipeId === null && !packaging ? "UNMAPPED" : rand() < 0.1 ? "MISSING_COST" : "COSTED"
          rows.push({
            storeId,
            date,
            itemName: it.itemName,
            category: it.category,
            recipeId: it.recipeId,
            status,
            qtySold: 1 + Math.floor(rand() * 30),
            salesRevenue: packaging ? 0 : money(rand) * 20,
            lineCost: money(rand) * 5,
            partialCost: rand() < 0.15,
            costSource: status === "UNMAPPED" ? null : rand() < 0.1 ? "override" : "invoice",
          })
        }
      }
    }
  }
  return rows
}

const FLOATS = fixture((rand) => rand() + rand() * 1e-7)
/** Every amount a multiple of 1/64: every sum of them is exact in a double. */
const EXACT = fixture((rand) => Math.floor(rand() * 512) / 64)

/** The same rows with every UNMAPPED row's cost at $0 — what real data holds (156 rows, $0). */
const unmappedFree = (rows: NumericCogsRow[]) =>
  rows.map((r) => (r.status === "UNMAPPED" ? { ...r, lineCost: 0 } : r))

let current: NumericCogsRow[] = []
function useRows(rows: NumericCogsRow[]) {
  current = rows
}

const DISCOUNTS = (): Map<string, ItemDiscountEntry> =>
  new Map([
    [
      "Signature Slider",
      {
        gross: 1000,
        discount: 400,
        byPlatform: new Map(),
        byStore: new Map([
          ["s1", { gross: 600, discount: 300 }],
          // Shares a double holds exactly (1/2, 1/4), so collected stays exact
          // in the exact-values tests too.
          ["s2", { gross: 400, discount: 100 }],
        ]),
      },
    ],
  ])

/** Bit-exact text of a result: JSON keeps every double's shortest round trip; Maps become sorted entries. */
function bits(v: unknown): string {
  return JSON.stringify(v, (_k, x) =>
    x instanceof Map ? [...x.entries()].sort((a, b) => (String(a[0]) < String(b[0]) ? -1 : 1)) : x,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  asMock(prisma.$queryRaw).mockImplementation(
    async (...args: unknown[]) => answerCogsNumericSql(args, current, { storeAccount }) ?? [],
  )
  asMock(getItemDiscounts).mockImplementation(async () => DISCOUNTS())
  asMock(getScopedStores).mockResolvedValue([{ id: "s1" }, { id: "s2" }])
})

const SEEDS = [1, 2, 3, 4, 5]

/* ── exact-sum ─────────────────────────────────────────────────────────── */

describe("DecimalSum", () => {
  it("adds numeric text exactly and rounds once", () => {
    expect(sumDecimalText(["0.1", "0.2"])).toBe(0.3)
    expect(0.1 + 0.2).not.toBe(0.3)
    expect(new DecimalSum().add("-1.005").add("2").add("0.0050").toString()).toBe("1.0000")
    expect(sumDecimalText([null, undefined])).toBe(0)
    expect(sumDecimalText(["NaN", "1"])).toBeNaN()
  })
})

/* ── getItemEconomics ──────────────────────────────────────────────────── */

const economics = () =>
  getItemEconomics({ accountId: "acct-A", storeIds: ["s1", "s2", "x9"], startDate: FIRST, endDate: LAST_END })

/** Items and their recipe slices by name, so a fold's insertion order does not matter. */
function economicsBits(r: ItemEconomicsResult): string {
  const items = [...r.items.values()]
    .sort((a, b) => (a.itemName < b.itemName ? -1 : 1))
    .map((i) => ({ ...i, recipes: [...i.recipes].sort((a, b) => (a.recipeId < b.recipeId ? -1 : 1)) }))
  return bits({ items, menu: r.menu, packagingCost: r.packagingCost })
}

describe("getItemEconomics", () => {
  it("the row order changes no output bit", async () => {
    const outs = new Set<string>()
    for (const seed of SEEDS) {
      useRows(shuffled(FLOATS, seed))
      outs.add(bits(await economics()))
    }
    expect(outs.size).toBe(1)
  })

  it("on exact values, equals the old row-by-row fold over the same rows", async () => {
    useRows(shuffled(EXACT, 9))
    const now = await economics()
    const kept = EXACT.filter((r) => inRange(r) && storeAccount.get(r.storeId) === "acct-A")
    const old = foldItemEconomics(kept, DISCOUNTS())
    expect(economicsBits(now)).toBe(
      economicsBits({ ...old, menu: now.menu, discounts: now.discounts }),
    )
    // The menu blend over the same items, whatever order they were folded in.
    const { menuMargin } = await import("@/lib/counter/item-economics")
    expect(bits(now.menu)).toBe(bits(menuMargin(old.items.values())))
    // Another account's store and the days outside the range add nothing.
    expect(now.packagingCost).toBe(
      kept.filter((r) => r.category === "Packaging").reduce((t, r) => t + r.lineCost, 0),
    )
  })
})

/* ── loadMenuItems ─────────────────────────────────────────────────────── */

const RECIPES = [
  { id: "r_slider", itemName: "Signature Slider", category: "Sliders", isSellable: true, foodCostOverride: null, ingredients: [{ canonicalIngredientId: "ci_a", componentRecipeId: null }] },
  { id: "r_double", itemName: "Double Slider", category: "Sliders", isSellable: true, foodCostOverride: null, ingredients: [] },
  { id: "r_fries", itemName: "Fries", category: "Sides", isSellable: true, foodCostOverride: null, ingredients: [{ canonicalIngredientId: "ci_b", componentRecipeId: null }] },
]

const menuItems = () =>
  loadMenuItems({
    range: { start: new Date(2026, 10, 1), end: new Date(2026, 10, 14) },
    storeId: null,
    accountId: "acct-A",
    now: new Date("2026-11-20T12:00:00Z"),
  })

describe("loadMenuItems", () => {
  beforeEach(() => {
    asMock(prisma.recipe.findMany).mockResolvedValue(RECIPES)
    asMock(prisma.otterItemMapping.findMany).mockResolvedValue([])
  })

  it("the row order changes no output bit", async () => {
    const outs = new Set<string>()
    for (const seed of SEEDS) {
      useRows(shuffled(FLOATS, seed))
      outs.add(bits(await menuItems()))
    }
    expect(outs.size).toBe(1)
  })

  it("on exact values, a dish's figures are the old row sums, Packaging and other accounts out", async () => {
    useRows(shuffled(EXACT, 9))
    const d = await menuItems()
    const kept = EXACT.filter(
      (r) => inRange(r) && storeAccount.get(r.storeId) === "acct-A" && r.category !== "Packaging",
    )
    for (const id of ["r_slider", "r_double", "r_fries"]) {
      const mine = kept.filter((r) => r.recipeId === id && r.status !== "UNMAPPED")
      expect(d.items.find((i) => i.id === id)!.sold).toBe(mine.reduce((t, r) => t + r.qtySold, 0))
    }
    // The unmapped name's weight is its revenue, summed row by row before.
    const mystery = kept.filter((r) => r.itemName === "Mystery")
    expect(d.needs.find((n) => n.title === "Mystery")!.weight).toBe(
      mystery.reduce((t, r) => t + r.salesRevenue, 0),
    )
  })
})

/* ── loadUsage ─────────────────────────────────────────────────────────── */

describe("loadUsage", () => {
  beforeEach(() => {
    asMock(prisma.canonicalIngredient.findMany).mockResolvedValue([])
    asMock(batchRecipeCosts).mockResolvedValue(
      new Map(
        ["r_slider", "r_double", "r_fries"].map((id, k) => [
          id,
          {
            lines: [
              { kind: "ingredient", refId: "ci_a", name: "Beef", lineCost: 0.37 + k * 0.11, missingCost: false, quantity: 1 },
              { kind: "ingredient", refId: "ci_b", name: "Bun", lineCost: 0.13 * (k + 1), missingCost: false, quantity: 1 },
            ],
          },
        ]),
      ),
    )
  })
  const load = () =>
    loadUsage({
      accountId: "acct-A",
      storeId: null,
      range: { start: new Date(2026, 10, 1), end: new Date(2026, 10, 14) },
    })

  it("the row order changes no output bit", async () => {
    const outs = new Set<string>()
    for (const seed of SEEDS) {
      useRows(shuffled(FLOATS, seed))
      outs.add(bits(await load()))
    }
    expect(outs.size).toBe(1)
  })

  it("on exact values, theoretical is the old sum: Packaging in, UNMAPPED out, this account's stores", async () => {
    useRows(shuffled(EXACT, 9))
    const d = await load()
    const kept = EXACT.filter(
      (r) => inRange(r) && storeAccount.get(r.storeId) === "acct-A" && r.status !== "UNMAPPED",
    )
    expect(d.theoretical).toBe(kept.reduce((t, r) => t + r.lineCost, 0))
    const day = d.series.find((s) => s.day === "2026-11-05")!
    expect(day.theoretical).toBe(
      kept.filter((r) => r.date.getTime() === Date.UTC(2026, 10, 5)).reduce((t, r) => t + r.lineCost, 0),
    )
  })

  it("with UNMAPPED rows at $0, as on real data, theoretical is the old every-status sum", async () => {
    useRows(shuffled(unmappedFree(EXACT), 9))
    const kept = unmappedFree(EXACT).filter((r) => inRange(r) && storeAccount.get(r.storeId) === "acct-A")
    expect((await load()).theoretical).toBe(kept.reduce((t, r) => t + r.lineCost, 0))
  })
})

/* ── getPackagingCostData ──────────────────────────────────────────────── */

describe("getPackagingCostData", () => {
  beforeEach(() => {
    asMock(getAccountStoreRows).mockResolvedValue([
      { id: "s1", name: "Hollywood" },
      { id: "s2", name: "Glendale" },
    ])
    asMock(prisma.otterOrder.groupBy).mockResolvedValue([])
    asMock(prisma.otterOrder.findMany).mockResolvedValue([])
    asMock(prisma.invoiceLineItem.findMany).mockResolvedValue([])
  })
  const load = () => getPackagingCostData({ accountId: "acct-A", startDate: "2026-11-01", endDate: "2026-11-14" })

  it("the row order changes no output bit", async () => {
    const outs = new Set<string>()
    for (const seed of SEEDS) {
      useRows(shuffled(FLOATS, seed))
      outs.add(bits(await load()))
    }
    expect(outs.size).toBe(1)
  })

  it("on exact values, every figure is the old sum", async () => {
    useRows(shuffled(EXACT, 9))
    const d = (await load())!
    const kept = EXACT.filter((r) => inRange(r) && storeAccount.get(r.storeId) === "acct-A")
    const sum = (rs: NumericCogsRow[], k: "lineCost" | "qtySold") => rs.reduce((t, r) => t + r[k], 0)
    // Total COGS: the statement's rule, UNMAPPED out. The Packaging rows below
    // keep every status, as they always did.
    expect(d.totals.totalCogs).toBe(sum(kept.filter((r) => r.status !== "UNMAPPED"), "lineCost"))
    const name = { medium_6x6: "Packaging - medium 6x6", large_9x6: "Packaging - 9x6", one_compartment: "Packaging - 1-compartment" }
    for (const c of d.containers) {
      const mine = kept.filter((r) => r.itemName === name[c.group])
      expect(c.lineCost).toBe(sum(mine, "lineCost"))
      expect(c.units).toBe(sum(mine, "qtySold"))
      expect(c.partialCost).toBe(mine.some((r) => r.partialCost))
    }
    // "Packaging - bag" falls in no container group, as before.
    const grouped = kept.filter((r) => Object.values(name).includes(r.itemName))
    expect(d.totals.packagingCogs).toBe(sum(grouped, "lineCost"))
    expect(d.totals.packagingUnits).toBe(sum(grouped, "qtySold"))
  })

  it("with UNMAPPED rows at $0, as on real data, total COGS is the old every-status sum", async () => {
    useRows(shuffled(unmappedFree(EXACT), 9))
    const d = (await load())!
    const kept = unmappedFree(EXACT).filter((r) => inRange(r) && storeAccount.get(r.storeId) === "acct-A")
    expect(d.totals.totalCogs).toBe(kept.reduce((t, r) => t + r.lineCost, 0))
  })
})
