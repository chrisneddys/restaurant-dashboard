// `batchRecipeCosts(accountId)` is saved account-wide (`savedAccountRead`,
// "recipe-costs:v1"). Every caller must get exactly what the unsaved walk
// handed it: the same Map, keys in the same order, the same fields in the same
// order, real Dates, `asOf` present and undefined, NaN kept, a cycle left out,
// and a cost dated "now" dated when it is handed out, not when it was saved.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    recipe: { findMany: vi.fn() },
    // The usage counters' flush (`cache-stats`) writes through this.
    $queryRaw: vi.fn(async () => []),
  },
}))
vi.mock("@/lib/canonical-cost-batch", async (orig) => ({
  ...(await orig<typeof import("@/lib/canonical-cost-batch")>()),
  loadCanonicalCosts: vi.fn(),
}))
const redisState = vi.hoisted(() => ({ client: null as unknown }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redisState.client }))

import { prisma } from "@/lib/prisma"
import { loadCanonicalCosts, reviveCanonicalCosts, type SavedCanonicalCosts } from "@/lib/canonical-cost-batch"
import { bumpClosedGeneration, bumpDays } from "@/lib/cache/closed-range"
import { batchRecipeCosts, SAVED_RECIPE_COSTS_NAME, type RecipeCostResult } from "@/lib/recipe-cost"
import { jsonRedis } from "../helpers/ingredient-recipe-redis"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const cost = (unitCost: number, unit: string, asOfDate: string | null, extra: Record<string, unknown> = {}) => ({
  unitCost,
  unit,
  source: "invoice",
  asOfDate,
  sourceInvoiceId: asOfDate ? "inv_1" : null,
  sourceLineItemId: asOfDate ? "li_1" : null,
  sourceVendor: asOfDate ? "Premier Meats" : null,
  sourceSku: asOfDate ? "0014046-01" : null,
  sourceProductName: asOfDate ? "GROUND BEEF" : null,
  yieldFactor: 1,
  ...extra,
})

/** The canonical costs as saved: cheese has neither a line nor a costUpdatedAt ("now"). */
const CANONICAL_SAVED = {
  entries: [
    ["ci_beef", cost(4.39, "lb", "2026-08-20T00:00:00.000Z")],
    ["ci_cheese", cost(0.12, "slice", null, { source: "manual" })],
    ["ci_lettuce", cost(2, "lb", "2026-08-02T00:00:00.000Z", { yieldFactor: 0.8, costGuardTriggered: true })],
  ],
} as unknown as SavedCanonicalCosts

const ing = (id: string, quantity: number, unit: string, canonicalIngredientId: string | null, componentRecipeId: string | null = null) => ({
  id,
  quantity,
  unit,
  ingredientName: null,
  canonicalIngredientId,
  componentRecipeId,
  canonicalIngredient: canonicalIngredientId ? { id: canonicalIngredientId, name: canonicalIngredientId.slice(3) } : null,
  componentRecipe: componentRecipeId ? { id: componentRecipeId, itemName: componentRecipeId.slice(2) } : null,
})

const recipe = (id: string, ingredients: unknown[], extra: Record<string, unknown> = {}) => ({
  id,
  itemName: id.slice(2),
  servingSize: 1,
  yieldUnit: null,
  foodCostOverride: null,
  ingredients,
  ...extra,
})

const RECIPES = [
  // A component used before it is listed: the memo's order is the walk's.
  recipe("r_combo", [ing("c1", 1, "ea", null, "r_slider"), ing("c2", 2, "oz", null, "r_sauce")]),
  recipe("r_slider", [
    ing("s1", 0.25, "lb", "ci_beef"),
    ing("s2", 2, "slice", "ci_cheese"),
    ing("s3", 1, "each", "ci_bun"), // no price
    ing("s4", 1, "head", "ci_beef"), // unit mismatch
    ing("s5", 0.1, "lb", "ci_lettuce"), // yield and the spike guard
    ing("s6", Number.NaN, "lb", "ci_beef"), // a NaN quantity: NaN line cost
  ], { servingSize: 2, foodCostOverride: 3.5 }),
  recipe("r_sauce", [ing("u1", 1, "slice", "ci_cheese")], { yieldUnit: "fl oz", servingSize: 128 }),
  recipe("r_bare", [], { foodCostOverride: 0 }),
  recipe("r_missing", [ing("m1", 1, "ea", null, "r_gone")]),
  // A cycle: both left out of the map.
  recipe("r_loop_a", [ing("la", 1, "ea", null, "r_loop_b")]),
  recipe("r_loop_b", [ing("lb", 1, "ea", null, "r_loop_a")]),
]

/** Keys, values, undefined-valued keys, Date vs not, NaN/-0 — all of it, in order. */
function strict(v: unknown): unknown {
  if (v === undefined) return "<undefined>"
  if (v instanceof Date) return `<Date ${v.toISOString()}>`
  if (typeof v === "number") return Number.isNaN(v) ? "<NaN>" : Object.is(v, -0) ? "<-0>" : Number.isFinite(v) ? v : `<${v}>`
  if (v instanceof Map) return { "<Map>": [...v].map(([k, x]) => [k, strict(x)]) }
  if (Array.isArray(v)) return v.map(strict)
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).map((k) => [k, strict((v as Record<string, unknown>)[k])]))
  return v
}

/** The walk as it ran before it was saved: the caller-supplied-map path is that code, untouched. */
const unsaved = () => batchRecipeCosts("acct_A", reviveCanonicalCosts(structuredClone(CANONICAL_SAVED)))

const walks = () => asMock(prisma.recipe.findMany).mock.calls.length
let redis: ReturnType<typeof jsonRedis>

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, "warn").mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-08-26T19:00:00Z"))
  redis = jsonRedis()
  redisState.client = redis
  asMock(prisma.recipe.findMany).mockImplementation(async (args: { where: { accountId: string } }) =>
    args.where.accountId === "acct_A" ? structuredClone(RECIPES) : [],
  )
  asMock(loadCanonicalCosts).mockImplementation(async (accountId: string) =>
    accountId === "acct_A" ? structuredClone(CANONICAL_SAVED) : { entries: [] },
  )
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe("batchRecipeCosts — saved account-wide", () => {
  it("the fixture exercises what it claims to", async () => {
    const before = await unsaved()
    expect([...before.keys()]).toEqual(["r_slider", "r_sauce", "r_combo", "r_bare", "r_missing"])
    const slider = before.get("r_slider")!
    expect(Number.isNaN(slider.lines[5].lineCost)).toBe(true)
    expect(slider.lines[1].sourceInvoiceDate).toEqual(new Date("2026-08-26T19:00:00Z"))
    expect(Object.keys(slider).at(-1)).toBe("asOf")
  })

  it("a miss and a hit (after a real JSON round trip) hand out exactly what the unsaved walk did, and a hit runs no query", async () => {
    const before = strict(await unsaved())
    const miss = await batchRecipeCosts("acct_A")
    expect(strict(miss)).toEqual(before)
    expect(redis.saved().some((k) => k.includes(`:${SAVED_RECIPE_COSTS_NAME}:acct_A:`))).toBe(true)
    const ran = walks()
    const canonicalReads = asMock(loadCanonicalCosts).mock.calls.length
    const hit = await batchRecipeCosts("acct_A")
    expect(walks()).toBe(ran)
    expect(asMock(loadCanonicalCosts).mock.calls.length).toBe(canonicalReads)
    expect(strict(hit)).toEqual(before)
    expect(hit.get("r_slider")!.lines[0].sourceInvoiceDate).toBeInstanceOf(Date)
  })

  it("a cost dated 'now' is dated when handed out, one instant per ingredient", async () => {
    await batchRecipeCosts("acct_A")
    vi.setSystemTime(new Date("2026-08-28T08:00:00Z"))
    const hit = await batchRecipeCosts("acct_A")
    const cheese = hit.get("r_slider")!.lines[1]
    expect(cheese.sourceInvoiceDate).toEqual(new Date("2026-08-28T08:00:00Z"))
    // The same Date object on every line priced from that ingredient, as the
    // unsaved walk shares the one `reviveCanonicalCosts` made.
    expect(hit.get("r_sauce")!.lines[0].sourceInvoiceDate).toBe(cheese.sourceInvoiceDate)
    // A dated one is not touched.
    expect(hit.get("r_slider")!.lines[0].sourceInvoiceDate).toEqual(new Date("2026-08-20T00:00:00Z"))
    expect(strict(hit)).toEqual(strict(await unsaved()))
  })

  it("a write the hook sees reloads; a scoped sync's day does not", async () => {
    await batchRecipeCosts("acct_A")
    const ran = walks()
    await bumpDays(["2026-08-25"])
    await batchRecipeCosts("acct_A")
    expect(walks()).toBe(ran)
    await bumpClosedGeneration()
    await batchRecipeCosts("acct_A")
    expect(walks()).toBe(ran + 1)
  })

  it("is keyed by the account", async () => {
    await batchRecipeCosts("acct_A")
    const b = await batchRecipeCosts("acct_B")
    expect(b.size).toBe(0)
    const keys = redis.saved().filter((k) => k.includes(SAVED_RECIPE_COSTS_NAME))
    expect(keys).toHaveLength(2)
    expect(asMock(prisma.recipe.findMany).mock.calls.at(-1)![0].where.accountId).toBe("acct_B")
  })

  it("a call with its own canonical map neither reads nor writes the saved answer", async () => {
    const get = vi.spyOn(redis, "get")
    const own = new Map([["ci_beef", { ...reviveCanonicalCosts(structuredClone(CANONICAL_SAVED)).get("ci_beef")!, unitCost: 100 }]])
    const result = await batchRecipeCosts("acct_A", own)
    expect(result.get("r_slider")!.lines[0].lineCost).toBe(25)
    expect(redis.saved().filter((k) => k.includes(SAVED_RECIPE_COSTS_NAME))).toHaveLength(0)
    expect(get.mock.calls.some(([k]) => String(k).includes(SAVED_RECIPE_COSTS_NAME))).toBe(false)
    // And the saved answer, once there, is not what it gets.
    await batchRecipeCosts("acct_A")
    expect((await batchRecipeCosts("acct_A", own)).get("r_slider")!.lines[0].lineCost).toBe(25)
  })

  it("hands every caller its own Map, results and lines", async () => {
    const [a, b] = await Promise.all([batchRecipeCosts("acct_A"), batchRecipeCosts("acct_A")])
    expect(a).not.toBe(b)
    const slider = a.get("r_slider") as RecipeCostResult
    expect(slider).not.toBe(b.get("r_slider"))
    slider.lines.length = 0
    slider.totalCost = -1
    a.clear()
    const c = await batchRecipeCosts("acct_A")
    expect(b.get("r_slider")!.lines).toHaveLength(6)
    expect(c.get("r_slider")!.lines).toHaveLength(6)
    expect(c.get("r_slider")!.totalCost).not.toBe(-1)
  })

  it("without Redis it is the unsaved walk", async () => {
    redisState.client = null
    expect(strict(await batchRecipeCosts("acct_A"))).toEqual(strict(await unsaved()))
  })
})
