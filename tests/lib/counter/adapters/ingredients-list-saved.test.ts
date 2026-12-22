// The Ingredients list — its reads saved, and held to printing exactly what it
// printed before.
//
// `fixtures/ingredients-list-before.json` is every section the adapter built
// for the fake below BEFORE the reads were saved (all stores and one store).
// The account-wide reads are saved under the global generation, the modifier
// volumes (the order feed) under their range's version, and the price moves
// under the generation instead of a two-minute TTL. The same fake must
// produce the same JSON, from a miss and from a hit.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: { countItem: { findMany: vi.fn(async () => []) }, $queryRaw: vi.fn() },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
vi.mock("@/lib/counter/price-move", async (orig) => {
  const real = await orig<typeof import("@/lib/counter/price-move")>()
  const reading = (at: string, cost: number, qty: number) => ({ at: new Date(at), cost, qty, key: "9921847", shape: 40 })
  const fake = vi.fn(async (input: { storeIds?: string[] | null }) => ({
    moves: new Map([
      [
        "ci_beef",
        {
          id: "ci_beef", name: "ground beef", recipeUnit: "lb", recipes: 3,
          latest: input.storeIds ? 4.5 : 4.39, latestAt: new Date("2026-08-20T00:00:00Z"),
          setAside: [reading("2026-08-22T00:00:00Z", 44, 1)],
          baseline: 4.61, move: ((input.storeIds ? 4.5 : 4.39) - 4.61) / 4.61,
          volume30: 120, impact30: -26.4, held: false,
          readings: [reading("2026-06-01T00:00:00Z", 4.61, 40), reading("2026-07-01T00:00:00Z", 4.7, 40), reading("2026-08-20T00:00:00Z", 4.39, 80)],
          packVaries: false,
        },
      ],
      [
        "ci_fries",
        {
          id: "ci_fries", name: "fries", recipeUnit: "lb", recipes: 5,
          latest: 1.4, latestAt: new Date("2026-08-18T00:00:00Z"), setAside: [],
          baseline: 1.2, move: 1 / 6, volume30: 300, impact30: 60, held: false,
          readings: [reading("2026-06-02T00:00:00Z", 1.2, 100), reading("2026-08-18T00:00:00Z", 1.4, 100)],
          packVaries: true,
        },
      ],
    ]),
    unpriceable: 1,
    totalCanonicals: 4,
  }))
  return { ...real, loadPriceMoves: fake, loadPriceMovesUncached: fake }
})
const redisState = vi.hoisted(() => ({ client: null as unknown }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redisState.client }))

import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { getIngredientsSectionPromises } from "@/lib/counter/adapters/ingredients"
import { awaitSections } from "@/lib/counter/adapters/types"
import { bumpClosedGeneration, bumpDays } from "@/lib/cache/closed-range"
import { jsonRedis } from "../../../helpers/ingredient-recipe-redis"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const FIXTURE = path.join(__dirname, "../fixtures/ingredients-list-before.json")
const TODAY = new Date("2026-08-26T19:00:00Z")
const RANGE = { start: new Date(2026, 7, 1), end: new Date(2026, 7, 26) }

const CATALOGUE = [
  { id: "ci_beef", name: "ground beef", category: "Meat", vendors: 2, last_price: 4.39, last_unit: "LB", recipes: 3, spend30: 1234.5, spend_chart: 3000, costed: true, cost: 4.39, recipe_unit: "lb" },
  { id: "ci_fries", name: "fries", category: "Produce", vendors: 1, last_price: 42, last_unit: "CS", recipes: 5, spend30: 800, spend_chart: 2100.25, costed: true, cost: 1.4, recipe_unit: "lb" },
  { id: "ci_cups", name: "16oz cup", category: "Packaging", vendors: 1, last_price: 0.08, last_unit: "EA", recipes: 0, spend30: 0, spend_chart: 400.5, costed: false, cost: null, recipe_unit: null },
  { id: "ci_lemon", name: "lemon", category: null, vendors: 1, last_price: 0.3, last_unit: "EA", recipes: 0, spend30: null, spend_chart: null, costed: false, cost: null, recipe_unit: null },
]
const SPEND = [
  { ago: 0, store: "Chris N Eddy's Hollywood", vendor: "Sysco Los Angeles, Inc.", grp: "Meat", matched: true, spend: 352.8 },
  { ago: 12, store: "Chris N Eddy's Glendale", vendor: "Premier Meats", grp: "Meat", matched: true, spend: 176.4 },
  { ago: 40, store: null, vendor: "Restaurant Depot", grp: null, matched: false, spend: 61.5 },
  { ago: 70, store: "Chris N Eddy's Glendale", vendor: "Individual FoodService", grp: "Packaging", matched: true, spend: 90 },
]
const UNMATCHED = [
  { product: "CAN LINER 40X46 1.5MIL BLK CORELESS", vendor: "Individual FoodService", sku: "30819", n: 4, spend: 120, sample: "li_a" },
  { product: "Can Liner Black Coreless", vendor: "Individual FoodService", sku: "30819", n: 3, spend: 90, sample: "li_b" },
  { product: "CAN LINER CLR", vendor: "Individual FoodService", sku: "213232", n: 2, spend: 40, sample: "li_c" },
  { product: "FUEL SURCHARGE", vendor: "Sysco Los Angeles, Inc.", sku: null, n: 9, spend: 45, sample: "li_d" },
  { product: "Pickle Chips", vendor: "Restaurant Depot", sku: null, n: 1, spend: 12.5, sample: "li_e" },
]
const MODIFIERS = [
  { name: "Extra Cheese", sold: 120, price: 1, maps_to: "Cheese Slice" },
  { name: "Bacon", sold: 80, price: 2, maps_to: null },
  { name: "No Onion", sold: 60, price: null, maps_to: null },
]
const ORPHANS = [
  { id: "ci_cups", name: "16oz cup", category: "Packaging", spend: 400.5 },
  { id: "ci_lemon", name: "lemon", category: "Produce", spend: 30 },
]
const CATEGORIES = [
  { category: "Meat", items: 4, costed: 3, spend30: 1234.5 },
  { category: "Produce", items: 3, costed: 1, spend30: 800 },
  { category: "Uncategorised", items: 2, costed: 0, spend30: 0 },
]

function answerRaw(strings: TemplateStringsArray, ...values: unknown[]) {
  const sql = strings.join("?")
  if (sql.includes('FILTER (WHERE "createdAt"')) return Promise.resolve([{ total: 9, recent: 2, costed: 4, recipes: 12 }])
  if (sql.includes("AS matched") && sql.includes("AS lines")) return Promise.resolve([{ lines: 400, matched: 361 }])
  if (sql.includes("AS last_price")) return Promise.resolve(CATALOGUE)
  if (sql.includes("AS grp")) {
    const onlyOne = values.some((v) => Array.isArray(v) && v.length === 1)
    return Promise.resolve(onlyOne ? SPEND.slice(0, 1) : SPEND)
  }
  if (sql.includes('"canonicalIngredientId" IS NULL')) return Promise.resolve(UNMATCHED)
  if (sql.includes("OtterOrderSubItem")) return Promise.resolve(MODIFIERS)
  if (sql.includes("Uncategorised")) return Promise.resolve(CATEGORIES)
  if (sql.includes("NOT EXISTS")) return Promise.resolve(ORPHANS)
  throw new Error(`unexpected raw query: ${sql}`)
}

function arrange() {
  vi.clearAllMocks()
  asMock(getScopedStores).mockImplementation(async (_a: string, storeId: string | null) =>
    storeId === null ? [{ id: "store_b" }, { id: "store_a" }] : [{ id: storeId }],
  )
  asMock(prisma.$queryRaw).mockImplementation(answerRaw)
}

const input = (storeId: string | null) => ({ storeId, accountId: "acct_ours", range: RANGE, today: TODAY })

async function render(storeId: string | null) {
  return JSON.parse(JSON.stringify(await awaitSections(getIngredientsSectionPromises(input(storeId)))))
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

describe("ingredients list · output unchanged", () => {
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

// The page's reads are template literals; the usage counters' flush
// (`cache-stats`) also calls `$queryRaw`, with a `Prisma.sql`, whenever its op
// count comes up, which depends on how many saved reads ran before. Not ours.
const rawTemplateCalls = () => asMock(prisma.$queryRaw).mock.calls.filter((c) => Array.isArray(c[0]))

const rawCalls = (needle: string) =>
  rawTemplateCalls().filter((c) => (c[0] as TemplateStringsArray).join("?").includes(needle)).length

describe("ingredients list · saved reads", () => {
  it("a hit prints what the miss printed (and what it printed before); only the catalogue counts run again", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    const before = JSON.parse(readFileSync(FIXTURE, "utf8"))

    const miss = await render(null)
    const ran = rawTemplateCalls().length
    expect(ran).toBe(8)
    const hit = await render(null)
    // One query on a repeat view: `recent` counts from this instant.
    expect(rawTemplateCalls().length).toBe(ran + 1)
    expect(rawCalls('FILTER (WHERE "createdAt"')).toBe(2)
    expect(miss).toEqual(before.all)
    expect(hit).toEqual(miss)

    const one = await render("store_a")
    expect(one).toEqual(before.one)
    expect(await render("store_a")).toEqual(one)
  })

  it("keys every payload by the account and the store set; the main one by the range", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const keys = redis.saved()
    // The moves are `loadPriceMoves`'s own saved entry (faked here; its key is
    // tested in price-move-cache.test.ts), so this page saves
    // two payloads, plus the count layers its units come from.
    expect(keys).toHaveLength(3)
    for (const k of keys) expect(k).toContain("acct_ours")
    expect(keys.find((k) => k.includes("ingredients-main:v1"))).toContain("s=all")
    expect(keys.find((k) => k.includes("ingredients-main:v1"))).toContain(new Date(Date.UTC(2026, 7, 1)).toISOString())
    expect(keys.find((k) => k.includes("ingredients-modifiers:v1"))).toContain("s=[store_a,store_b]")
    await render("store_a")
    expect(redis.saved()).toHaveLength(5)
    // Another range is another main payload and modifier read.
    await awaitSections(getIngredientsSectionPromises({ ...input(null), range: { start: new Date(2026, 7, 2), end: new Date(2026, 7, 26) } }))
    expect(redis.saved()).toHaveLength(7)
  })

  it("an accepted match (a write the hook sees) shows at once", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const unmatched = rawCalls('"canonicalIngredientId" IS NULL')
    // `confirmSkuMatch` upserts the match and repoints the lines: the generation moves.
    asMock(prisma.$queryRaw).mockImplementation((strings: TemplateStringsArray, ...values: unknown[]) =>
      strings.join("?").includes('"canonicalIngredientId" IS NULL')
        ? Promise.resolve(UNMATCHED.slice(2))
        : answerRaw(strings, ...values),
    )
    await bumpClosedGeneration()
    const after = await render(null)
    expect(rawCalls('"canonicalIngredientId" IS NULL')).toBe(unmatched + 1)
    expect(JSON.stringify(after.inbox)).not.toContain("li_a")
  })

  it("a sync's day inside the range reloads only the modifier volumes", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await render(null)
    const ran = rawTemplateCalls().length
    await bumpDays(["2026-08-12"])
    await render(null)
    expect(rawCalls("OtterOrderSubItem")).toBe(2)
    // The modifier read and the live counts.
    expect(rawTemplateCalls().length).toBe(ran + 2)
  })
})
