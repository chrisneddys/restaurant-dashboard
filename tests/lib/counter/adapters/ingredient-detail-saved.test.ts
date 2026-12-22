// Ingredient detail — its reads saved, and held to printing exactly what it
// printed before.
//
// `fixtures/ingredient-detail-before.json` is every section the adapter built
// for the fake below BEFORE the reads were restructured (two scopes: all
// stores and one store). The restructure shared the ingredient's row between
// the name and the loader, ran every read in one wave (the sold volume no
// longer waits for the recipe list), and saved the folds in Redis. None of
// that may move a figure, so the same fake must produce the same JSON, from a
// miss and from a hit.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    countItem: { findMany: vi.fn(async () => []) },
    canonicalIngredient: { findFirst: vi.fn() },
    ingredientSkuMatch: { findMany: vi.fn() },
    recipeIngredient: { findMany: vi.fn() },
    stockCountLine: { count: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
vi.mock("@/lib/counter/price-move", async (orig) => {
  const real = await orig<typeof import("@/lib/counter/price-move")>()
  const fake = vi.fn(async (input: { storeIds?: string[] | null }) => ({
    moves: new Map([
      [
        "ci_beef",
        {
          id: "ci_beef",
          name: "ground beef 73/27",
          recipeUnit: "lb",
          recipes: 3,
          // One store's lines moved less than the account's.
          latest: input.storeIds ? 4.5 : 4.39,
          latestAt: new Date("2026-08-20T00:00:00Z"),
          setAside: [],
          baseline: 4.61,
          move: ((input.storeIds ? 4.5 : 4.39) - 4.61) / 4.61,
          volume30: 120,
          impact30: -26.4,
          held: false,
          readings: [],
          packVaries: false,
        },
      ],
    ]),
    unpriceable: 0,
    totalCanonicals: 1,
  }))
  return { ...real, loadPriceMoves: fake, loadPriceMovesUncached: fake }
})
vi.mock("@/lib/recipe-cost", () => ({ batchRecipeCosts: vi.fn() }))
const redisState = vi.hoisted(() => ({ client: null as unknown }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redisState.client }))

import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { batchRecipeCosts } from "@/lib/recipe-cost"
import { getIngredientName, getIngredientSectionPromises } from "@/lib/counter/adapters/ingredient"
import { awaitSections } from "@/lib/counter/adapters/types"
import { bumpClosedGeneration, bumpDays, bumpInventoryGeneration } from "@/lib/cache/closed-range"
import { jsonRedis } from "../../../helpers/ingredient-recipe-redis"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const FIXTURE = path.join(__dirname, "../fixtures/ingredient-detail-before.json")
const TODAY = new Date("2026-08-26T19:00:00Z")
const RANGE = { start: new Date(2026, 7, 1), end: new Date(2026, 7, 26) }

const INGREDIENT = {
  id: "ci_beef",
  name: "ground beef 73/27",
  recipeUnit: "lb",
  category: "Meat",
  costPerRecipeUnit: 4.39,
  costSource: "invoice",
  costLocked: false,
  caseUnit: "CS",
  recipeUnitsPerCase: 40,
  innerPackUnit: null,
  innerPacksPerCase: null,
}

const SKU_LINES = [
  { vendor: "Premier Meats & Crystal Bay", sku: "0014046-01", product: "GROUND BEEF 73/27 CHUB", n: 9, pack: 4, unit_size: 10, uom: "LB", last_px: 4.41, line_unit: "CS", last_seen: new Date("2026-08-20T00:00:00Z") },
  { vendor: "Sysco Los Angeles, Inc.", sku: "9921847", product: "BEEF GROUND 75/25", n: 5, pack: 1, unit_size: 40, uom: "LB", last_px: 4.2, line_unit: "CS", last_seen: new Date("2025-06-02T00:00:00Z") },
  { vendor: "Premier Meats", sku: "0014046-01", product: "GROUND BEEF 73/27", n: 4, pack: 6, unit_size: 10, uom: "LB", last_px: 4.6, line_unit: "CS", last_seen: new Date("2026-08-24T00:00:00Z") },
  { vendor: "Restaurant Depot", sku: null, product: "HALAL GROUND BEEF", n: 2, pack: null, unit_size: null, uom: null, last_px: null, line_unit: "LB", last_seen: null },
]
const WEEKLY = [
  { wk: new Date("2026-07-06T00:00:00Z"), vendor: "Premier Meats", px: 4.61 },
  { wk: new Date("2026-07-13T00:00:00Z"), vendor: "Premier Meats & Crystal Bay", px: 4.55 },
  { wk: new Date("2026-07-13T00:00:00Z"), vendor: "Sysco Los Angeles, Inc.", px: 4.3 },
  { wk: new Date("2026-08-17T00:00:00Z"), vendor: "Premier Meats", px: 4.39 },
]
const DELIVERIES = [
  { id: "li_3", d: new Date("2026-08-24T00:00:00Z"), vendor: "Premier Meats", qty: 2, unit: "CS", ext: 352.8 },
  { id: "li_2", d: new Date("2026-08-20T00:00:00Z"), vendor: "Premier Meats & Crystal Bay", qty: -1, unit: "CS", ext: -176.4 },
  { id: "li_1", d: new Date("2025-12-30T00:00:00Z"), vendor: "Restaurant Depot", qty: 3, unit: "BAG", ext: 61.5 },
]
const MATCHES = [
  { vendorName: "Premier Meats", sku: "0014046-01", conversionFactor: 40, fromUnit: "CS", toUnit: "lb", confirmedAt: new Date("2026-05-01T00:00:00Z") },
  { vendorName: "Sysco", sku: "9921847", conversionFactor: 1, fromUnit: "lb", toUnit: "lb", confirmedAt: null },
]
const USES = [
  { quantity: 4, unit: "oz", recipe: { id: "r_slider", itemName: "Double Slider" } },
  { quantity: 0.25, unit: "lb", recipe: { id: "r_burger", itemName: "Smash Burger" } },
  { quantity: 2, unit: "oz", recipe: { id: "r_wrap", itemName: "Beef Wrap" } },
  { quantity: 1, unit: "head", recipe: { id: "r_cycle", itemName: "Cyclic Thing" } },
]
const line = (refId: string, lineCost: number, missingCost = false) => ({
  kind: "ingredient", refId, name: refId, quantity: 1, unit: "lb", unitCost: 4.39, lineCost, missingCost,
})
const COSTS = new Map([
  ["r_slider", { recipeId: "r_slider", lines: [line("ci_bun", 0.4), line("ci_beef", 1.0975)] }],
  ["r_burger", { recipeId: "r_burger", lines: [line("ci_beef", 1.0975), line("ci_beef", 9)] }],
  ["r_wrap", { recipeId: "r_wrap", lines: [line("ci_beef", 0, true)] }],
])
const SOLD = [
  { rid: "r_slider", qty: 40 },
  { rid: "r_burger", qty: 310 },
]

// The page's reads are template literals; the usage counters' flush
// (`cache-stats`) also calls `$queryRaw`, with a `Prisma.sql`, whenever its op
// count comes up, which depends on how many saved reads ran before. Not ours.
const rawTemplateCalls = () => asMock(prisma.$queryRaw).mock.calls.filter((c) => Array.isArray(c[0]))

const sqlOf = (c: unknown[]) => (c[0] as TemplateStringsArray).join("?")

function answerRaw(strings: TemplateStringsArray) {
  const sql = strings.join("?")
  if (sql.includes("PERCENTILE_CONT")) return Promise.resolve(WEEKLY)
  if (sql.includes("AS mine")) return Promise.resolve([{ mine: 1234.56, all: 50321.1 }])
  if (sql.includes("AS ext")) return Promise.resolve(DELIVERIES)
  if (sql.includes('"OtterItemMapping"')) return Promise.resolve(SOLD)
  if (sql.includes('"productName"')) return Promise.resolve(SKU_LINES)
  throw new Error(`unexpected raw query: ${sql}`)
}

function arrange() {
  vi.clearAllMocks()
  asMock(prisma.canonicalIngredient.findFirst).mockImplementation(async (args: { where: { id: string; accountId: string } }) =>
    args.where.id === "ci_beef" && args.where.accountId === "acct_ours" ? INGREDIENT : null,
  )
  asMock(prisma.ingredientSkuMatch.findMany).mockResolvedValue(MATCHES)
  asMock(prisma.recipeIngredient.findMany).mockResolvedValue(USES)
  asMock(prisma.stockCountLine.count).mockImplementation(async (args: { where: { canonicalIngredientId?: string } }) =>
    args.where.canonicalIngredientId ? 2 : 11,
  )
  asMock(getScopedStores).mockImplementation(async (_a: string, storeId: string | null) =>
    storeId === null ? [{ id: "store_b" }, { id: "store_a" }] : [{ id: storeId }],
  )
  asMock(batchRecipeCosts).mockResolvedValue(COSTS)
  asMock(prisma.$queryRaw).mockImplementation(answerRaw)
}

const input = (storeId: string | null) => ({
  ingredientId: "ci_beef",
  storeId,
  accountId: "acct_ours",
  range: RANGE,
  today: TODAY,
})

async function render(storeId: string | null) {
  const name = await getIngredientName("ci_beef", "acct_ours")
  const sections = await awaitSections(getIngredientSectionPromises(input(storeId)))
  return JSON.parse(JSON.stringify({ name, sections }))
}

const queriesRun = () =>
  rawTemplateCalls().length +
  asMock(prisma.canonicalIngredient.findFirst).mock.calls.length +
  asMock(prisma.ingredientSkuMatch.findMany).mock.calls.length +
  asMock(prisma.recipeIngredient.findMany).mock.calls.length +
  asMock(prisma.stockCountLine.count).mock.calls.length +
  asMock(batchRecipeCosts).mock.calls.length

beforeEach(() => {
  arrange()
  redisState.client = null
  vi.useFakeTimers({ toFake: ["Date"] })
  vi.setSystemTime(new Date("2026-08-26T19:00:00Z"))
})
afterEach(() => {
  vi.useRealTimers()
})

describe("ingredient detail · output unchanged", () => {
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

describe("ingredient detail · saved reads", () => {
  it("a hit prints what the miss printed (and what it printed before), and runs no query", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    const before = JSON.parse(readFileSync(FIXTURE, "utf8"))

    const miss = await render(null)
    const ranOnMiss = queriesRun()
    expect(ranOnMiss).toBeGreaterThan(0)
    // The row is read once: the name's read is saved, and the loader's is a hit.
    expect(asMock(prisma.canonicalIngredient.findFirst)).toHaveBeenCalledTimes(1)

    const hit = await render(null)
    expect(queriesRun()).toBe(ranOnMiss)
    expect(miss).toEqual(before.all)
    expect(hit).toEqual(miss)

    const oneMiss = await render("store_a")
    const ran = queriesRun()
    expect(await render("store_a")).toEqual(oneMiss)
    expect(queriesRun()).toBe(ran)
    expect(oneMiss).toEqual(before.one)
  })

  it("keys every payload by the account, and the scoped ones by the store set and range", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const keys = redis.saved()
    // row, catalog, figures, sold, count lines, count layers (the unit shown)
    expect(keys).toHaveLength(6)
    for (const k of keys) expect(k).toContain("acct_ours")
    const figures = keys.find((k) => k.includes("ingredient-figures:v1"))!
    expect(figures).toContain("s=all")
    expect(figures).toContain(new Date(Date.UTC(2026, 7, 1)).toISOString())
    const sold = keys.find((k) => k.includes("ingredient-sold:v1"))!
    expect(sold).toContain("s=[store_a,store_b]")

    await render("store_a")
    // A store's figures and sold volume are their own; the row, catalog and
    // count lines are account-wide and shared.
    expect(redis.saved()).toHaveLength(8)
    expect(redis.saved().filter((k) => k.includes("ingredient-sold:v1") && k.includes("s=[store_a]"))).toHaveLength(1)
  })

  it("a write the hook sees (the cost panel's update) loads everything but the count lines again", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const findFirst = asMock(prisma.canonicalIngredient.findFirst).mock.calls.length
    const batch = asMock(batchRecipeCosts).mock.calls.length
    const counts = asMock(prisma.stockCountLine.count).mock.calls.length

    // The owner corrects the cost: `canonicalIngredient.update` bumps the generation.
    asMock(prisma.canonicalIngredient.findFirst).mockResolvedValue({ ...INGREDIENT, costPerRecipeUnit: 4.1, costSource: "manual", costLocked: true })
    await bumpClosedGeneration()
    const after = await render(null)
    expect(asMock(prisma.canonicalIngredient.findFirst).mock.calls.length).toBe(findFirst + 1)
    expect(asMock(batchRecipeCosts).mock.calls.length).toBe(batch + 1)
    // The edit is on the page at once.
    expect(after.sections.cost.data.costNow).toBe(4.1)
    expect(after.sections.cost.data.meta).toBe("locked")
    // The inventory version reads the generation too, so the count lines reload as well.
    expect(asMock(prisma.stockCountLine.count).mock.calls.length).toBe(counts + 2)
  })

  it("a sync's day inside the range reloads the sold volume (and the count lines, whose version reads recent days); nothing else", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const raws = () => rawTemplateCalls().map(sqlOf)
    const soldReads = () => raws().filter((s) => s.includes('"OtterItemMapping"')).length
    const total = queriesRun()
    await bumpDays(["2026-08-10"])
    await render(null)
    expect(soldReads()).toBe(2)
    expect(queriesRun()).toBe(total + 3)
    // A day outside the range and the inventory's six weeks moves nothing.
    await bumpDays(["2026-07-10"])
    await render(null)
    expect(queriesRun()).toBe(total + 3)
  })

  it("a count walk's write reloads only the count lines", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const total = queriesRun()
    await bumpInventoryGeneration()
    await render(null)
    expect(queriesRun()).toBe(total + 2)
    expect(asMock(prisma.stockCountLine.count).mock.calls.length).toBe(4)
  })

  it("the sold volume does not wait for the recipe lines", async () => {
    let release: () => void = () => {}
    asMock(prisma.recipeIngredient.findMany).mockImplementation(
      () => new Promise((resolve) => (release = () => resolve(USES))),
    )
    asMock(prisma.$queryRaw).mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join("?").includes('"OtterItemMapping"')) release()
      return answerRaw(strings)
    })
    const out = await render(null)
    expect(out.sections.usedIn.status).toBe("ready")
    const sold = rawTemplateCalls().map(sqlOf).find((s) => s.includes('"OtterItemMapping"'))!
    expect(sold).toContain('ri."canonicalIngredientId" =')
    expect(sold).toContain('o."storeId" = m."storeId"')
  })

  it("an ingredient that is not this account's is null, and nothing is shown for it", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    expect(await getIngredientName("ci_beef", "acct_theirs")).toBeNull()
    const sections = await awaitSections(getIngredientSectionPromises({ ...input(null), accountId: "acct_theirs" }))
    expect(sections.head.status).toBe("empty")
    // The saved "no row" is a hit the second time.
    const n = asMock(prisma.canonicalIngredient.findFirst).mock.calls.length
    expect(await getIngredientName("ci_beef", "acct_theirs")).toBeNull()
    expect(asMock(prisma.canonicalIngredient.findFirst).mock.calls.length).toBe(n)
  })
})
