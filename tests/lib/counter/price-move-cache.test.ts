// loadPriceMoves is saved (Redis, `savedAccountRead`: account, build, global
// generation). What comes back from the saved copy must equal what the query
// builds, bit for bit: JSON has no Map, no Date and no NaN, ±Infinity or -0, so the set is
// stored through `ingredient-saved-json` and revived.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    canonicalIngredient: { findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    $queryRaw: vi.fn(async () => []),
  },
}))
const redisState = vi.hoisted(() => ({ client: null as unknown }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redisState.client }))

import { prisma } from "@/lib/prisma"
import { bumpClosedGeneration, bumpDays } from "@/lib/cache/closed-range"
import { loadPriceMoves, loadPriceMovesUncached, PRICE_MOVES_LOAD } from "@/lib/counter/price-move"
import { jsonRedis } from "../../helpers/ingredient-recipe-redis"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const TODAY = new Date("2026-09-20T19:00:00Z")
const day = (iso: string) => new Date(`${iso}T00:00:00Z`)

const line = (iso: string, price: number, extra: Record<string, unknown> = {}) => ({
  canonicalIngredientId: "ci_beef",
  sku: "BEEF10",
  productName: "ground beef 10 lb",
  quantity: 1,
  unit: "CS",
  packSize: 1,
  unitSize: 10,
  unitSizeUom: "LB",
  unitPrice: price,
  extendedPrice: price,
  lineNumber: 1,
  invoice: { invoiceDate: day(iso), vendorName: "Sysco", status: "MATCHED", reviewReasons: null },
  ...extra,
})

const lineReads = () => asMock(prisma.invoiceLineItem.findMany).mock.calls.length
let redis: ReturnType<typeof jsonRedis>

beforeEach(() => {
  vi.clearAllMocks()
  redis = jsonRedis()
  redisState.client = redis
  asMock(prisma.canonicalIngredient.findMany).mockResolvedValue([
    { id: "ci_beef", name: "ground beef", recipeUnit: "oz", _count: { recipeIngredients: 3 }, skuMatches: [] },
  ])
  asMock(prisma.invoiceLineItem.findMany).mockResolvedValue([
    line("2026-06-10", 20),
    line("2026-07-10", 20),
    line("2026-08-10", 20),
    line("2026-09-15", 27.4),
  ])
})

describe("loadPriceMoves — saved", () => {
  it("returns exactly the set the query builds, from the query and from the saved copy, and a hit runs no query", async () => {
    const built = await loadPriceMovesUncached({ accountId: "acct_A", asOf: TODAY })
    const first = await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    expect(first).toStrictEqual(built)
    // A second render reads the saved JSON: Dates and the Map are revived.
    const reads = lineReads()
    const second = await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    expect(second).toStrictEqual(built)
    expect(second.moves.get("ci_beef")!.latestAt).toBeInstanceOf(Date)
    expect(second.moves.get("ci_beef")!.readings[0].at).toBeInstanceOf(Date)
    expect(lineReads()).toBe(reads)
  })

  it("keeps a -0 through the saved copy (plain JSON made it 0)", async () => {
    // Cheaper than usual, and nothing bought in the last 30 days: the impact
    // is (negative) × 0, which is -0. The codec also carries NaN and
    // ±Infinity, which the cost derivation does not let through today.
    asMock(prisma.invoiceLineItem.findMany).mockResolvedValue([
      line("2026-06-10", 20),
      line("2026-07-10", 20),
      line("2026-08-01", 18),
    ])
    const built = await loadPriceMovesUncached({ accountId: "acct_A", asOf: TODAY })
    expect(Object.is(built.moves.get("ci_beef")!.impact30, -0)).toBe(true)
    await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    const reads = lineReads()
    const hit = await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    expect(lineReads()).toBe(reads)
    expect(hit).toStrictEqual(built)
    expect(Object.is(hit.moves.get("ci_beef")!.impact30, -0)).toBe(true)
  })

  it("is named by account, stores (in any order), ingredients and day", async () => {
    await loadPriceMoves({ accountId: "acct_A", asOf: TODAY, storeIds: ["s2", "s1"] })
    await loadPriceMoves({ accountId: "acct_A", asOf: TODAY, storeIds: ["s1", "s2"] })
    const keys = () => redis.saved().filter((k) => k.includes(PRICE_MOVES_LOAD))
    expect(keys()).toHaveLength(1)
    expect(keys()[0]).toContain(":acct_A:")
    expect(keys()[0]).toContain("s=[s1,s2]")
    await loadPriceMoves({ accountId: "acct_A", asOf: TODAY, ingredientIds: ["ci_beef"] })
    expect(keys()).toHaveLength(2)
    // The next business day is another entry: the windows hang off it.
    await loadPriceMoves({ accountId: "acct_A", asOf: new Date("2026-09-21T19:00:00Z"), storeIds: ["s1", "s2"] })
    expect(keys()).toHaveLength(3)
  })

  it("reloads after a write the hook sees, and not after a scoped sync's day", async () => {
    await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    const reads = lineReads()
    await bumpDays(["2026-09-15"])
    await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    expect(lineReads()).toBe(reads)
    await bumpClosedGeneration()
    await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    expect(lineReads()).toBe(reads + 1)
  })

  it("never serves one account's moves to another", async () => {
    await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    asMock(prisma.canonicalIngredient.findMany).mockResolvedValue([])
    const b = await loadPriceMoves({ accountId: "acct_B", asOf: TODAY })
    expect(b.moves.size).toBe(0)
    expect(asMock(prisma.invoiceLineItem.findMany).mock.calls.at(-1)![0].where.invoice.accountId).toBe("acct_B")
  })

  it("hands every caller its own Map and objects", async () => {
    const a = await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    a.moves.get("ci_beef")!.readings.length = 0
    a.moves.clear()
    const b = await loadPriceMoves({ accountId: "acct_A", asOf: TODAY })
    expect(b.moves.get("ci_beef")!.readings.length).toBeGreaterThan(0)
  })
})
