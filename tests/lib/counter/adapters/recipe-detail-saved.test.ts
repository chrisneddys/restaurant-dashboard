// Recipe detail — its reads saved, and held to printing exactly what it
// printed before.
//
// `fixtures/recipe-detail-before.json` is every section the adapter built for
// the fake below BEFORE the reads were restructured (all stores and one
// store). The restructure shared the recipe's row between the name and the
// loader, and saved the account-wide fold (the costing walk, the pantry, the
// POS names) under the global generation and the booked-cost trend under its
// days' version. The same fake must produce the same JSON, from a miss and
// from a hit.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    recipe: { findFirst: vi.fn(), findMany: vi.fn() },
    countItem: { findMany: vi.fn(async () => []) },
    canonicalIngredient: { findMany: vi.fn() },
    dailyCogsItem: { groupBy: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
vi.mock("@/lib/canonical-cost-batch", async (orig) => {
  const real = await orig<typeof import("@/lib/canonical-cost-batch")>()
  const saved = {
    entries: [
      ["ci_beef", { unitCost: 4.39, unit: "lb", source: "invoice", asOfDate: "2026-08-20T00:00:00.000Z", sourceInvoiceId: "inv_1", sourceLineItemId: "li_1", sourceVendor: "Premier Meats", sourceSku: "0014046-01", sourceProductName: "GROUND BEEF", yieldFactor: 1 }],
      // A cost with neither a line nor a costUpdatedAt: "now", filled in when handed out.
      ["ci_cheese", { unitCost: 0.12, unit: "slice", source: "invoice", asOfDate: null, sourceInvoiceId: null, sourceLineItemId: null, sourceVendor: null, sourceSku: null, sourceProductName: null, yieldFactor: 1 }],
    ],
  }
  const loadCanonicalCosts = vi.fn(async () => structuredClone(saved))
  return {
    ...real,
    loadCanonicalCosts,
    batchCanonicalCosts: vi.fn(async () => real.reviveCanonicalCosts(structuredClone(saved) as never)),
  }
})
vi.mock("@/lib/recipe-cost", async (orig) => {
  const real = await orig<typeof import("@/lib/recipe-cost")>()
  return { ...real, batchRecipeCosts: vi.fn() }
})
const redisState = vi.hoisted(() => ({ client: null as unknown }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redisState.client }))

import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { batchRecipeCosts, encodeRecipeCosts, reviveRecipeCosts, SAVED_RECIPE_COSTS_NAME, type RecipeCostResult } from "@/lib/recipe-cost"
import { batchCanonicalCosts, loadCanonicalCosts, reviveCanonicalCosts, SAVED_COSTS_NAME } from "@/lib/canonical-cost-batch"
import { savedAccountRead } from "@/lib/cache/saved-account-read"
import { getRecipeName, getRecipeSectionPromises } from "@/lib/counter/adapters/recipe"
import { awaitSections } from "@/lib/counter/adapters/types"
import { bumpClosedGeneration, bumpDays } from "@/lib/cache/closed-range"
import { cogsGroupBy, cogsRow, economicsFromGroupBy } from "../fixtures/item-economics"
import { jsonRedis } from "../../../helpers/ingredient-recipe-redis"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const FIXTURE = path.join(__dirname, "../fixtures/recipe-detail-before.json")
const TODAY = new Date("2026-08-26T19:00:00Z")
const RANGE = { start: new Date(2026, 7, 1), end: new Date(2026, 7, 26) }

const RECIPE = {
  id: "r_slider",
  itemName: "Double Slider",
  category: "Slider",
  servingSize: 2,
  notes: "two patties",
  isSellable: true,
  isConfirmed: false,
  foodCostOverride: 3.5,
  yieldUnit: null,
}

const ALL_RECIPES = [
  { id: "r_burger", itemName: "Smash Burger", yieldUnit: null, category: "Burger" },
  { id: "r_sauce", itemName: "House Sauce", yieldUnit: "fl oz", category: "Sauce" },
  { id: "r_combo", itemName: "Slider Combo", yieldUnit: null, category: "Combo" },
  { id: "r_orphan", itemName: "Uncosted", yieldUnit: null, category: null },
]
const CANONICALS = [
  { id: "ci_beef", name: "ground beef", category: "Meat", recipeUnit: "lb", costPerRecipeUnit: 4.39 },
  { id: "ci_bun", name: "potato bun", category: "Bakery", recipeUnit: null, costPerRecipeUnit: null },
  { id: "ci_cheese", name: "american cheese", category: "Dairy", recipeUnit: "slice", costPerRecipeUnit: 0.12 },
]

type Costs = Awaited<ReturnType<typeof batchCanonicalCosts>>
const walks = { n: 0 }

/** The walk's answer, built from whichever canonical costs it was handed, as the real walk is. */
function walkWith(costs: Costs) {
  const at = (id: string) => costs.get(id)?.asOfDate
  const ing = (refId: string, name: string, quantity: number, unit: string, lineCost: number, extra: Record<string, unknown> = {}) => ({
    kind: "ingredient", refId, name, quantity, unit, unitCost: costs.get(refId)?.unitCost ?? null,
    costUnit: costs.get(refId)?.unit ?? null, lineCost, missingCost: false, missingReason: null, yieldFactor: 1,
    costSource: costs.get(refId)?.source ?? null, sourceInvoiceId: costs.get(refId)?.sourceInvoiceId ?? null,
    sourceLineItemId: null, sourceVendor: costs.get(refId)?.sourceVendor ?? null, sourceSku: costs.get(refId)?.sourceSku ?? null,
    sourceInvoiceDate: at(refId), ...extra,
  })
  const result = (recipeId: string, itemName: string, lines: unknown[], totalCost: number, extra: Record<string, unknown> = {}) => ({
    recipeId, itemName, totalCost, batchCost: totalCost * 2, servingSize: 2, yieldUnit: null, lines,
    partial: false, emptyWalk: false, hasLines: lines.length > 0, overrideApplied: false, computedCost: totalCost, asOf: undefined, ...extra,
  })
  return new Map<string, unknown>([
    ["r_sauce", result("r_sauce", "House Sauce", [], 0.05, { emptyWalk: true, hasLines: false })],
    ["r_slider", result("r_slider", "Double Slider", [
      ing("ci_beef", "ground beef", 0.25, "lb", 1.0975),
      ing("ci_cheese", "american cheese", 2, "slice", 0.24),
      { kind: "ingredient", refId: "ci_bun", name: "potato bun", quantity: 1, unit: "each", unitCost: null, lineCost: 0, missingCost: true, missingReason: "no-price" },
      { kind: "component", refId: "r_sauce", name: "House Sauce", quantity: 2, unit: "oz", unitCost: 0.05, costUnit: "fl oz", lineCost: 0.1, missingCost: false, missingReason: null, qtyInYieldUnit: 2, unitAssumed: false },
      ing("ci_beef", "ground beef", 1, "head", 0, { missingCost: true, missingReason: "unit-mismatch" }),
    ], 0.7, { partial: true, overrideApplied: true, computedCost: 0.71875 })],
    ["r_combo", result("r_combo", "Slider Combo", [
      { kind: "component", refId: "r_slider", name: "Double Slider", quantity: 1, unit: "serving", unitCost: 0.7, lineCost: 0.7, missingCost: false, missingReason: null, qtyInYieldUnit: 1, unitAssumed: true },
    ], 2.1)],
    ["r_burger", result("r_burger", "Smash Burger", [ing("ci_beef", "ground beef", 0.25, "lb", 1.0975)], 1.0975)],
  ])
}

const TREND = [
  { d: new Date("2026-08-10T00:00:00Z"), unit_cost: 0.81, qty: 12, partial: false },
  { d: new Date("2026-08-11T00:00:00Z"), unit_cost: null, qty: 0, partial: true },
  { d: new Date("2026-08-20T00:00:00Z"), unit_cost: 0.74, qty: 30, partial: false },
]

function answerRaw(strings: TemplateStringsArray, ...values: unknown[]) {
  const sql = strings.join("?")
  if (sql.includes('"otterSubItemName"')) return Promise.resolve([{ name: "Add Slider", stores: 1 }])
  if (sql.includes('"otterItemName"')) return Promise.resolve([{ name: "Double Slider", stores: 2 }, { name: "2 Sliders", stores: 1 }])
  if (sql.includes("unit_cost")) {
    const storeIds = values.find(Array.isArray) as string[]
    return Promise.resolve(storeIds.length === 1 ? TREND.slice(1) : TREND)
  }
  if (sql.includes("NOT EXISTS")) {
    return Promise.resolve([
      { id: "ci_cups", name: "16oz cup", category: "Packaging", spend: 400.5 },
      { id: "ci_lemon", name: "lemon", category: "Produce", spend: 30 },
    ])
  }
  // The item-discount read `getItemEconomics` makes (its own cache, not this page's).
  if (sql.includes('FROM "OtterOrder" o')) return Promise.resolve([])
  throw new Error(`unexpected raw query: ${sql}`)
}

function arrange() {
  vi.clearAllMocks()
  asMock(prisma.recipe.findFirst).mockImplementation(async (args: { where: { id: string; accountId: string } }) =>
    args.where.id === "r_slider" && args.where.accountId === "acct_ours" ? RECIPE : null,
  )
  asMock(prisma.recipe.findMany).mockResolvedValue(ALL_RECIPES)
  asMock(prisma.canonicalIngredient.findMany).mockResolvedValue(CANONICALS)
  asMock(getScopedStores).mockImplementation(async (_a: string, storeId: string | null) =>
    storeId === null ? [{ id: "store_b" }, { id: "store_a" }] : [{ id: storeId }],
  )
  walks.n = 0
  // The real function's shape: with a map, walk it; without, the account-wide
  // answer saved under `SAVED_RECIPE_COSTS_NAME` through the real codec, the
  // costs dated "now" found the way `loadRecipeCosts` finds them. `walks`
  // counts the walks (the `Recipe.findMany` the real one runs).
  asMock(batchRecipeCosts).mockImplementation(async (accountId: string, map?: Costs) => {
    if (map) return walkWith(map)
    const saved = await savedAccountRead(SAVED_RECIPE_COSTS_NAME, accountId, async () => {
      walks.n++
      const costsSaved = await savedAccountRead(SAVED_COSTS_NAME, accountId, () => loadCanonicalCosts(accountId))
      const costs = reviveCanonicalCosts(costsSaved)
      const now = new Set(costsSaved.entries.filter(([, c]) => c.asOfDate === null).map(([id]) => costs.get(id)!.asOfDate))
      return encodeRecipeCosts(walkWith(costs) as Map<string, RecipeCostResult>, now)
    })
    return reviveRecipeCosts(saved)
  })
  asMock(prisma.$queryRaw).mockImplementation(answerRaw)
  asMock(prisma.dailyCogsItem.groupBy).mockImplementation(
    cogsGroupBy(
      ["store_a", "store_b"].map((storeId, i) =>
        cogsRow({ storeId, itemName: "Double Slider", category: "Slider", recipeId: "r_slider", qtySold: 10 + i, salesRevenue: 80 + i * 9, lineCost: 7 + i }),
      ),
    ),
  )
  economicsFromGroupBy(prisma)
}

const input = (storeId: string | null) => ({
  recipeId: "r_slider",
  storeId,
  accountId: "acct_ours",
  range: RANGE,
  today: TODAY,
})

async function render(storeId: string | null) {
  const name = await getRecipeName("r_slider", "acct_ours")
  const sections = await awaitSections(getRecipeSectionPromises(input(storeId)))
  return JSON.parse(JSON.stringify({ name, sections }))
}

beforeEach(() => {
  arrange()
  redisState.client = null
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-08-26T19:00:00Z"))
})
afterEach(() => {
  vi.useRealTimers()
})

describe("recipe detail · output unchanged", () => {
  it("prints exactly what it printed before, without Redis", async () => {
    const now = { all: await render(null), one: await render("store_a") }
    if (process.env.CAPTURE_BEFORE === "1") {
      writeFileSync(FIXTURE, JSON.stringify(now, null, 2) + "\n")
      return
    }
    const before = JSON.parse(readFileSync(FIXTURE, "utf8"))
    expect(now).toEqual(before)
  })
})

// Template-literal reads only: the usage counters' flush (`cache-stats`) also
// goes through `$queryRaw`, as a `Prisma.sql`, whenever its op count comes up.
const queriesRun = () =>
  asMock(prisma.$queryRaw).mock.calls.filter((c) => Array.isArray(c[0])).length +
  asMock(prisma.recipe.findFirst).mock.calls.length +
  asMock(prisma.recipe.findMany).mock.calls.length +
  asMock(prisma.canonicalIngredient.findMany).mock.calls.length +
  walks.n

const rawOf = (needle: string) =>
  asMock(prisma.$queryRaw).mock.calls.filter((c) => {
    const first = c[0] as unknown
    const text = Array.isArray(first) ? (first as string[]).join("?") : String((first as { strings?: string[] }).strings?.join("?") ?? "")
    return text.includes(needle)
  }).length

describe("recipe detail · saved reads", () => {
  it("a hit prints what the miss printed (and what it printed before), and runs no query", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    const before = JSON.parse(readFileSync(FIXTURE, "utf8"))

    const miss = await render(null)
    const ran = queriesRun()
    expect(ran).toBeGreaterThan(0)
    // The row is read once: the name's read is saved, and the loader's is a hit.
    expect(asMock(prisma.recipe.findFirst)).toHaveBeenCalledTimes(1)
    const hit = await render(null)
    expect(queriesRun()).toBe(ran)
    expect(miss).toEqual(before.all)
    expect(hit).toEqual(miss)

    const one = await render("store_a")
    expect(one).toEqual(before.one)
    const ranOne = queriesRun()
    expect(await render("store_a")).toEqual(one)
    expect(queriesRun()).toBe(ranOne)
  })

  it("keys every payload by the account, the scoped ones by the store set and range", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const keys = redis.saved().filter((k) => k.includes(":recipe-"))
    // row, fold, trend, economics, and the account's walk (`batchRecipeCosts`)
    expect(keys).toHaveLength(5)
    expect(keys.some((k) => k.includes(":recipe-costs:v1:acct_ours:"))).toBe(true)
    for (const k of keys) expect(k).toContain("acct_ours")
    for (const k of keys.filter((k) => /recipe-(trend|economics)/.test(k))) {
      expect(k).toContain("s=[store_a,store_b]")
    }
    await render("store_a")
    expect(redis.saved().filter((k) => k.includes(":recipe-"))).toHaveLength(7)
  })

  it("a price dated 'now' is still today when a saved fold is read days later", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    // Two days on, inside the TTL in this fake: the saved fold is read back.
    vi.setSystemTime(new Date("2026-08-28T19:00:00Z"))
    const ran = queriesRun()
    const later = await awaitSections(
      getRecipeSectionPromises({ ...input(null), today: new Date("2026-08-28T19:00:00Z") }),
    )
    if (later.builder.status !== "ready") throw new Error(later.builder.status)
    const subs = later.builder.data.lines.map((l: { sub: string }) => l.sub)
    // The saved invoice date ages; the "now" one is filled in again.
    expect(subs.some((s: string) => s.endsWith("· 9 days ago"))).toBe(true)
    expect(subs.some((s: string) => s.endsWith("$0.12 a slice · today"))).toBe(true)
    // The fold was a hit (the walk did not run again).
    expect(queriesRun() - ran).toBeLessThan(3)
  })

  it("an edit in the builder (a write the hook sees) shows at once", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const walked = walks.n
    asMock(prisma.recipe.findFirst).mockResolvedValue({ ...RECIPE, itemName: "Triple Slider", isConfirmed: true })
    // `upsertRecipe` / `confirmRecipe` write Recipe and RecipeIngredient: the generation moves.
    await bumpClosedGeneration()
    const after = await render(null)
    expect(after.name.name).toBe("Triple Slider")
    expect(after.sections.plain.data.confirmed).toBe(true)
    // (Outside a React render `cache()` shares nothing, so the name's prefetch
    // and the loader each read the fold here; in a render they are one.)
    expect(walks.n).toBeGreaterThan(walked)
  })

  it("the COGS sweep's day reloads the trend and the economics, not the fold", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const walked = walks.n
    const trend = rawOf("unit_cost")
    await bumpDays(["2026-08-20"])
    await render(null)
    expect(rawOf("unit_cost")).toBe(trend + 1)
    expect(walks.n).toBe(walked)
  })

  it("a recipe that is not this account's is null, and its mappings are read through the account", async () => {
    redisState.client = jsonRedis()
    expect(await getRecipeName("r_slider", "acct_theirs")).toBeNull()
    const sections = await awaitSections(getRecipeSectionPromises({ ...input(null), accountId: "acct_theirs" }))
    expect(sections.head.status).toBe("empty")
    const mapping = asMock(prisma.$queryRaw).mock.calls.find((c) =>
      Array.isArray(c[0]) && (c[0] as string[]).join("?").includes('"otterItemName"'),
    )!
    expect((mapping[0] as string[]).join("?")).toContain('r."accountId" =')
    expect(mapping.slice(1)).toContain("acct_theirs")
  })
})
