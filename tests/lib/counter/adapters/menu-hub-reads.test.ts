/*
 * The Menu hub's reads (`menu-hub-reads.ts`): the same figures as before they
 * were restructured, and saved so a repeat look runs no query.
 *
 * - The one grouped `OtterMenuItem` read gives the counts the two
 *   `findMany({ distinct })` reads gave, on a fixture with repeats across days
 *   and stores, blank categories, an item under two categories and modifiers.
 * - Every saved payload survives a JSON trip: a hit renders exactly what the
 *   miss rendered (and what the page renders with no Redis at all), and runs
 *   no query.
 * - A write to a figure model moves the version, so the next look loads again.
 * - A failed comparison window is not saved as "no comparison".
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const redisStore = new Map<string, string>()
const ttls = new Map<string, number>()
let redisOn = true
const fakeRedis = {
  async get(k: string) {
    // Upstash JSON-decodes on the way out; so does this.
    return redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : null
  },
  async mget(...keys: string[]) {
    return keys.map((k) => (redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : null))
  },
  async incr(k: string) {
    const n = Number(redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : 0) + 1
    redisStore.set(k, JSON.stringify(n))
    return n
  },
  pipeline() {
    const ops: Array<() => void> = []
    const p = {
      set(k: string, v: unknown, opts?: { ex?: number }) {
        ops.push(() => {
          redisStore.set(k, JSON.stringify(v))
          if (opts?.ex) ttls.set(k, opts.ex)
        })
        return p
      },
      incr(k: string) {
        ops.push(() => {
          const n = Number(redisStore.has(k) ? JSON.parse(redisStore.get(k)!) : 0) + 1
          redisStore.set(k, JSON.stringify(n))
        })
        return p
      },
      expire() {
        return p
      },
      sadd() {
        return p
      },
      async exec() {
        ops.forEach((f) => f())
        return []
      },
    }
    return p
  },
}
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => (redisOn ? fakeRedis : null) }))
vi.mock("@/lib/monitoring/cache-stats", () => ({
  bumpHit: () => {},
  bumpMiss: () => {},
  bumpWrite: () => {},
  bumpBust: () => {},
  bumpFailure: () => {},
  prefixOf: (k: string) => k.split(":")[0],
}))
vi.mock("@/lib/monitoring/errors", () => ({ recordError: async () => {} }))
// Which spellings share a code is its own read, with its own test (linked-add-ons.test.ts).
vi.mock("@/lib/counter/adapters/linked-add-ons", () => ({
  linkedAddOnNames: async (mapped: Array<{ otterSubItemName: string }>) => mapped.map((m) => m.otterSubItemName),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    otterMenuItem: { groupBy: vi.fn() },
    otterItemMapping: { findMany: vi.fn() },
    otterSubItemMapping: { findMany: vi.fn() },
    dailyCogsItem: { groupBy: vi.fn() },
    recipe: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/counter/item-discounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/counter/item-discounts")>()),
  getItemDiscounts: vi.fn(async () => new Map()),
}))
vi.mock("@/lib/recipe-cost", () => ({ batchRecipeCosts: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { batchRecipeCosts } from "@/lib/recipe-cost"
import { getItemDiscounts } from "@/lib/counter/item-discounts"
import { bumpClosedGeneration, bumpDays, CLOSED_RANGE_TTL } from "@/lib/cache/closed-range"
import { loadMenuNow, MENU_HUB_OPEN_TTL, MENU_HUB_SHAPE } from "@/lib/counter/adapters/menu-hub-reads"
import { getMenuHubSections, type MenuHubInput } from "@/lib/counter/adapters/menu-hub"
import { sqlCall } from "../../../helpers/cogs-numeric-sql"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asMock = (f: unknown) => f as ReturnType<typeof vi.fn<(...a: any[]) => any>>

/* ── Fixture ─────────────────────────────────────────────────────────── */

interface PosRow {
  storeId: string
  day: number
  itemName: string
  category: string
  isModifier: boolean
}
const d = (day: number) => new Date(Date.UTC(2026, 9, day))
// Store-day rows, as `OtterMenuItem` holds them: the same item every day at
// every store, a blank category, one item filed under two categories, one
// filed blank somewhere and named elsewhere, and modifiers (one also sold at a
// second category, which must not count it twice).
const POS: PosRow[] = []
for (const storeId of ["s1", "s2"]) {
  for (const day of [1, 2, 3]) {
    POS.push({ storeId, day, itemName: "Slider", category: "Burgers", isModifier: false })
    POS.push({ storeId, day, itemName: "Fries", category: "Sides", isModifier: false })
    POS.push({ storeId, day, itemName: "Water", category: "  ", isModifier: false })
    POS.push({ storeId, day, itemName: "Cheese", category: "Mods", isModifier: true })
    POS.push({ storeId, day, itemName: "Bacon", category: "Mods", isModifier: true })
  }
  POS.push({ storeId, day: 2, itemName: "Shake", category: "Drinks", isModifier: false })
  POS.push({ storeId, day: 3, itemName: "Shake", category: "", isModifier: false })
  POS.push({ storeId, day: 2, itemName: "Cheese", category: "Extras", isModifier: true })
}
POS.push({ storeId: "s2", day: 1, itemName: "Fries", category: "Snacks", isModifier: false })

const COGS = [
  { storeId: "s1", itemName: "Slider", category: "Burgers", recipeId: "r_slider", status: "COSTED", partialCost: false, costSource: null, _sum: { qtySold: 40, salesRevenue: 400, lineCost: 100 }, _count: { _all: 3 } },
  { storeId: "s1", itemName: "Fries", category: "Sides", recipeId: "r_fries", status: "COSTED", partialCost: true, costSource: "override", _sum: { qtySold: 30, salesRevenue: 120, lineCost: 36 }, _count: { _all: 3 } },
  { storeId: "s2", itemName: "Water", category: "", recipeId: null, status: "UNMAPPED", partialCost: false, costSource: null, _sum: { qtySold: 10, salesRevenue: 20, lineCost: 0 }, _count: { _all: 2 } },
  { storeId: "s2", itemName: "Packaging - Box", category: "Packaging", recipeId: null, status: "COSTED", partialCost: false, costSource: null, _sum: { qtySold: 0, salesRevenue: 0, lineCost: 9 }, _count: { _all: 2 } },
]

function inWhere(r: PosRow, where: { storeId: { in: string[] }; date: { gte: Date; lte: Date }; isModifier?: boolean }) {
  return (
    where.storeId.in.includes(r.storeId) &&
    d(r.day) >= where.date.gte &&
    d(r.day) <= where.date.lte &&
    (where.isModifier === undefined || where.isModifier === r.isModifier)
  )
}

/** The read as Postgres runs it: GROUP BY the three columns. */
async function groupByImpl(args: { by: string[]; where: Parameters<typeof inWhere>[1] }) {
  const seen = new Map<string, { itemName: string; category: string; isModifier: boolean }>()
  for (const r of POS.filter((r) => inWhere(r, args.where))) {
    seen.set(JSON.stringify([r.itemName, r.category, r.isModifier]), {
      itemName: r.itemName,
      category: r.category,
      isModifier: r.isModifier,
    })
  }
  return [...seen.values()]
}

/** The two reads as they were, Prisma's in-memory `distinct` included. */
function oldReads(storeIds: string[], startDate: Date, endDate: Date) {
  const where = { storeId: { in: storeIds }, date: { gte: startDate, lte: endDate } }
  const distinct = <T>(rows: T[], key: (r: T) => string) => {
    const m = new Map<string, T>()
    for (const r of rows) if (!m.has(key(r))) m.set(key(r), r)
    return [...m.values()]
  }
  const sold = distinct(
    POS.filter((r) => inWhere(r, { ...where, isModifier: false })).map((r) => ({ itemName: r.itemName, category: r.category })),
    (r) => JSON.stringify([r.itemName, r.category]),
  )
  const mods = distinct(
    POS.filter((r) => inWhere(r, { ...where, isModifier: true })).map((r) => ({ itemName: r.itemName })),
    (r) => r.itemName,
  )
  return { sold, mods }
}

/** The fold exactly as `loadMenuCounts` did it before (2026-12-11). */
function oldFold(
  sold: Array<{ itemName: string; category: string }>,
  mods: Array<{ itemName: string }>,
  mappedItemNames: Set<string>,
  mappedModNames: Set<string>,
) {
  const names = new Set(sold.map((s) => s.itemName))
  const byCategory = new Map<string, Set<string>>()
  for (const s of sold) {
    const key = s.category?.trim() ? s.category : "Uncategorized"
    const set = byCategory.get(key) ?? new Set<string>()
    set.add(s.itemName)
    byCategory.set(key, set)
  }
  const catsPerItem = new Map<string, Set<string>>()
  for (const s of sold) {
    const key = s.category?.trim() ? s.category : "Uncategorized"
    const set = catsPerItem.get(s.itemName) ?? new Set<string>()
    set.add(key)
    catsPerItem.set(s.itemName, set)
  }
  return {
    items: names.size,
    multiCategory: [...catsPerItem.values()].filter((v) => v.size > 1).length,
    onlyUncategorized: [...catsPerItem.values()].filter((v) => v.size === 1 && v.has("Uncategorized")).length,
    categories: [...byCategory.entries()]
      .map(([category, set]) => ({ category, items: set.size }))
      .sort((a, b) => b.items - a.items || a.category.localeCompare(b.category)),
    unmappedItems: [...names].filter((n) => !mappedItemNames.has(n)).length,
    modifiers: mods.length,
    unmappedModifiers: mods.filter((m) => !mappedModNames.has(m.itemName)).length,
  }
}

const STORES = [
  { id: "s1", name: "A", accountId: "acct-A", isActive: true },
  { id: "s2", name: "B", accountId: "acct-A", isActive: true },
]

/** `getItemEconomics`' grouped sum: COGS in the raw query's shape, sums as numeric text. */
const COGS_RAW = COGS.map(({ _sum, _count, ...k }) => ({
  ...k,
  qtySold: String(_sum.qtySold),
  salesRevenue: String(_sum.salesRevenue),
  lineCost: String(_sum.lineCost),
  rows: _count._all,
}))
const isEconomics = (args: unknown[]) => sqlCall(args).text.includes('FROM "DailyCogsItem" d')
/** The economics reads the page ran. */
const economicsCalls = () => asMock(prisma.$queryRaw).mock.calls.filter((c) => isEconomics(c))
/**
 * `$queryRaw`: the economics read answers COGS_RAW (or throws when `fail`
 * says so for its first day), anything else is `loadAddOnUses`.
 */
function rawImpl(fail?: (firstDay: string) => boolean) {
  return async (...args: unknown[]) => {
    if (isEconomics(args)) {
      if (fail?.(String(sqlCall(args).values[2]))) throw new Error("db down")
      return COGS_RAW
    }
    return [
      { recipe_id: "r_cheese", uses: 120 },
      { recipe_id: "r_bacon", uses: 4 },
      { recipe_id: null, uses: 17 },
    ]
  }
}

/** Every database call the page makes, counted. */
function queryCount() {
  return (
    asMock(prisma.otterMenuItem.groupBy).mock.calls.length +
    asMock(prisma.otterItemMapping.findMany).mock.calls.length +
    asMock(prisma.otterSubItemMapping.findMany).mock.calls.length +
    asMock(prisma.dailyCogsItem.groupBy).mock.calls.length +
    asMock(prisma.recipe.findMany).mock.calls.length +
    asMock(prisma.$queryRaw).mock.calls.length +
    asMock(batchRecipeCosts).mock.calls.length +
    asMock(getItemDiscounts).mock.calls.length
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  redisStore.clear()
  ttls.clear()
  redisOn = true
  asMock(prisma.store.findMany).mockResolvedValue(STORES)
  asMock(prisma.otterMenuItem.groupBy).mockImplementation(groupByImpl)
  asMock(prisma.otterItemMapping.findMany).mockResolvedValue([{ otterItemName: "Slider" }, { otterItemName: "Fries" }])
  asMock(prisma.otterSubItemMapping.findMany).mockResolvedValue([{ otterSubItemName: "Cheese" }])
  asMock(prisma.dailyCogsItem.groupBy).mockImplementation(async () => COGS)
  asMock(prisma.recipe.findMany).mockResolvedValue([
    { id: "r_cheese", itemName: "Cheese", category: "Modifiers", _count: { ingredients: 1 } },
    { id: "r_bacon", itemName: "Mod: No Bacon", category: "Modifiers", _count: { ingredients: 0 } },
    { id: "r_slider", itemName: "Slider", category: "Burgers", _count: { ingredients: 3 } },
  ])
  asMock(batchRecipeCosts).mockResolvedValue(
    new Map([
      ["r_cheese", { totalCost: 0.31, partial: false, emptyWalk: false }],
      ["r_slider", { totalCost: 2.5, partial: true, emptyWalk: false }],
    ]),
  )
  // `loadAddOnUses`' one raw query, and `getItemEconomics`' grouped sum.
  asMock(prisma.$queryRaw).mockImplementation(rawImpl())
})

/* ── The restructured read gives the old counts ──────────────────────── */

describe("one grouped OtterMenuItem read", () => {
  it("gives the counts the two distinct reads gave", async () => {
    const storeIds = ["s1", "s2"]
    for (const [from, to] of [
      [d(1), d(3)],
      [d(2), d(2)],
      [d(3), d(3)],
      [d(9), d(10)],
    ]) {
      const end = new Date(to.getTime() + (24 * 3600 - 1) * 1000)
      const now = await loadMenuNow("acct-A", storeIds, from, end)
      const { sold, mods } = oldReads(storeIds, from, end)
      const expected = oldFold(sold, mods, new Set(["Slider", "Fries"]), new Set(["Cheese"]))
      expect({
        items: now.items,
        multiCategory: now.multiCategory,
        onlyUncategorized: now.onlyUncategorized,
        categories: now.categories,
        unmappedItems: now.unmappedItems,
        modifiers: now.modifiers,
        unmappedModifiers: now.unmappedModifiers,
      }).toEqual(expected)
    }
    // The whole range: four items, Fries and Shake under two categories each,
    // Water only blank; Cheese is one modifier however many categories.
    const all = await loadMenuNow("acct-A", storeIds, d(1), d(4))
    expect(all.items).toBe(4)
    expect(all.multiCategory).toBe(2)
    expect(all.onlyUncategorized).toBe(1)
    expect(all.modifiers).toBe(2)
    expect(all.unmappedModifiers).toBe(1)
  })

  it("is one query, filtered by the account's stores and the range", async () => {
    await loadMenuNow("acct-A", ["s1"], d(1), d(2))
    expect(prisma.otterMenuItem.groupBy).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.otterMenuItem.groupBy).mock.calls[0][0]).toEqual({
      by: ["itemName", "category", "isModifier"],
      where: { storeId: { in: ["s1"] }, date: { gte: d(1), lte: d(2) } },
    })
  })
})

/* ── Saved reads ─────────────────────────────────────────────────────── */

// A past range: Oct 1–3 2026 local, with the period before as comparison.
const PAST: MenuHubInput = {
  range: { start: new Date(2026, 9, 1), end: new Date(2026, 9, 3) },
  storeId: null,
  accountId: "acct-A",
}

describe("the Menu hub, saved", () => {
  it("a hit renders exactly the miss, which renders exactly the page with no Redis, and runs no query", async () => {
    redisOn = false
    const plain = await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    const plainQueries = queryCount()
    expect(plainQueries).toBeGreaterThan(0)

    redisOn = true
    vi.clearAllMocks()
    const miss = await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    expect(queryCount()).toBe(plainQueries)
    expect(miss).toEqual(plain)
    // Three payloads: the range's counts, the comparison, the topping board.
    expect(MENU_HUB_SHAPE).toBe(3)
    const saved = [...redisStore.keys()].filter((k) => k.includes("counter:menuhub:v3:"))
    expect(saved.map((k) => k.split(":")[3]).sort()).toEqual(["addons", "before", "counts"])
    for (const k of saved) {
      expect(k).toContain("acct-A")
      // The span's version ends the key: generation 0, then the days' hash.
      expect(k).toMatch(/:0\.[0-9a-z]+$/)
      expect(ttls.get(k)).toBe(CLOSED_RANGE_TTL)
    }

    vi.clearAllMocks()
    const hit = await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    expect(queryCount()).toBe(0)
    expect(hit).toEqual(miss)
    expect(JSON.stringify(hit)).toBe(JSON.stringify(plain))
  })

  it("every payload is the value a JSON trip gives back", async () => {
    await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    for (const [k, v] of redisStore) {
      if (!k.includes("counter:menuhub:")) continue
      expect(JSON.parse(JSON.stringify(JSON.parse(v)))).toEqual(JSON.parse(v))
    }
  })

  it("a write to a figure model (a recipe, a mapping, an invoice) loads again", async () => {
    await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    vi.clearAllMocks()
    asMock(prisma.otterItemMapping.findMany).mockResolvedValue([
      { otterItemName: "Slider" },
      { otterItemName: "Fries" },
      { otterItemName: "Water" },
    ])
    await bumpClosedGeneration()
    const after = await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    expect(prisma.otterItemMapping.findMany).toHaveBeenCalled()
    expect(batchRecipeCosts).toHaveBeenCalled()
    if (after.headline.status !== "ready") throw new Error("headline")
    expect(after.headline.data.cells.find((c) => c.label === "Dishes with no recipe")!.value).toBe("1")
  })

  it("a scoped sync's day inside the span (the comparison window's included) loads again; another day does not", async () => {
    await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    vi.clearAllMocks()
    await bumpDays(["2026-10-09"])
    await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    expect(queryCount()).toBe(0)
    // Sep 28-30 is the comparison window, inside the span.
    await bumpDays(["2026-09-29"])
    await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    expect(prisma.otterMenuItem.groupBy).toHaveBeenCalledTimes(1)
    expect(economicsCalls().length).toBeGreaterThan(0)
  })

  it("a range that includes today is saved for the short backstop TTL", async () => {
    const today = new Date()
    const open: MenuHubInput = {
      range: { start: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 2), end: new Date(today.getFullYear(), today.getMonth(), today.getDate()) },
      storeId: null,
      accountId: "acct-A",
    }
    await getMenuHubSections(open, "Last 3 days")
    const saved = [...redisStore.keys()].filter((k) => k.includes("counter:menuhub:"))
    expect(saved.length).toBe(3)
    for (const k of saved) expect(ttls.get(k)).toBe(MENU_HUB_OPEN_TTL)
    expect(MENU_HUB_OPEN_TTL).toBe(600)
  })

  it("a range that includes today is retired by a write, not by a clock", async () => {
    const today = new Date()
    const open: MenuHubInput = {
      range: { start: new Date(today.getFullYear(), today.getMonth(), today.getDate() - 2), end: new Date(today.getFullYear(), today.getMonth(), today.getDate()) },
      storeId: null,
      accountId: "acct-A",
    }
    await getMenuHubSections(open, "Last 3 days")
    vi.clearAllMocks()
    await getMenuHubSections(open, "Last 3 days")
    expect(queryCount()).toBe(0)
    await bumpClosedGeneration()
    await getMenuHubSections(open, "Last 3 days")
    expect(prisma.otterMenuItem.groupBy).toHaveBeenCalledTimes(1)
  })

  it("another account, or another store, is another key", async () => {
    await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    vi.clearAllMocks()
    await getMenuHubSections({ ...PAST, storeId: "s1" }, "Oct 1 – Oct 3")
    expect(queryCount()).toBeGreaterThan(0)
    asMock(prisma.store.findMany).mockResolvedValue([{ ...STORES[0], accountId: "acct-B" }])
    vi.clearAllMocks()
    await getMenuHubSections({ ...PAST, accountId: "acct-B" }, "Oct 1 – Oct 3")
    expect(queryCount()).toBeGreaterThan(0)
  })

  it("a failed comparison window drops the comparison and is not saved", async () => {
    let calls = 0
    // The comparison window is the one that starts before the range.
    asMock(prisma.$queryRaw).mockImplementation(
      rawImpl((first) => {
        calls++
        return first < "2026-10-01"
      }),
    )
    const first = await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    expect(first.plain.status).toBe("ready")
    const saved = [...redisStore.keys()].filter((k) => k.includes("counter:menuhub:"))
    expect(saved.map((k) => k.split(":")[3]).sort()).toEqual(["addons", "counts"])
    expect(calls).toBe(2)
    asMock(prisma.$queryRaw).mockImplementation(rawImpl())
    vi.clearAllMocks()
    await getMenuHubSections(PAST, "Oct 1 – Oct 3")
    // Only the comparison loads again.
    expect(economicsCalls()).toHaveLength(1)
    expect(prisma.otterMenuItem.groupBy).not.toHaveBeenCalled()
  })
})
