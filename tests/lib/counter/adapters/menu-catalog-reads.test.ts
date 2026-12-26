// Menu catalog: the sales reads are grouped and saved in Redis, and the
// page reads the same as it did before either change.
//
// Before: two `OtterMenuItem.findMany` (items, modifiers), one row per item per
// store per day, folded in JS, nothing saved. After: two `groupBy` reads over
// (itemName, category), one per half, folded the same way, and the folded sales
// plus the per-item economics saved under the range's tags. The mapping sets
// and the proposal queue stay live, because an owner edits them on this page
// and their writers bust no tag.
//
// `__snapshots__/menu-catalog-before.json` was written by the BEFORE adapter
// (two findMany reads) over the fixture below, and every section must still
// equal it.

import { describe, it, expect, vi, beforeEach } from "vitest"

// Which spellings share a code is its own read, with its own test (linked-add-ons.test.ts).
vi.mock("@/lib/counter/adapters/linked-add-ons", () => ({
  linkedAddOnNames: async (mapped: Array<{ otterSubItemName: string }>) => mapped.map((m) => m.otterSubItemName),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    otterMenuItem: { findMany: vi.fn(), groupBy: vi.fn() },
    otterItemMapping: { findMany: vi.fn() },
    otterSubItemMapping: { findMany: vi.fn() },
    dailyCogsItem: { groupBy: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
vi.mock("@/app/actions/mapping-proposal-actions", () => ({ listMappingProposals: vi.fn() }))
vi.mock("@/lib/counter/item-discounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/counter/item-discounts")>()),
  getItemDiscounts: vi.fn(),
}))

/** A Redis that stores JSON text, as Upstash does: Maps, Dates and undefined do not survive. */
const store = new Map<string, string>()
let redisOn = false
const tagSets = new Map<string, Set<string>>()
const ttls = new Map<string, number>()
const incr = (k: string) => {
  const n = Number(store.has(k) ? JSON.parse(store.get(k)!) : 0) + 1
  store.set(k, JSON.stringify(n))
  return n
}
const fakeRedis = {
  async get(k: string) {
    return store.has(k) ? JSON.parse(store.get(k)!) : null
  },
  async mget(...keys: string[]) {
    return keys.map((k) => (store.has(k) ? JSON.parse(store.get(k)!) : null))
  },
  async incr(k: string) {
    return incr(k)
  },
  pipeline() {
    const ops: Array<() => void> = []
    const p = {
      set(k: string, v: unknown, opts?: { ex?: number }) {
        ops.push(() => {
          store.set(k, JSON.stringify(v))
          if (opts?.ex) ttls.set(k, opts.ex)
        })
        return p
      },
      incr(k: string) {
        ops.push(() => incr(k))
        return p
      },
      sadd(k: string, m: string) {
        ops.push(() => tagSets.set(k, (tagSets.get(k) ?? new Set()).add(m)))
        return p
      },
      expire() {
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

import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { listMappingProposals } from "@/app/actions/mapping-proposal-actions"
import { getItemDiscounts } from "@/lib/counter/item-discounts"
import { getMenuCatalogSectionPromises } from "@/lib/counter/adapters/menu-catalog"
import { CATALOG_FOLD_LOAD } from "@/lib/counter/menu-catalog-reads"
import { bumpClosedGeneration, bumpDays, CLOSED_RANGE_TTL } from "@/lib/cache/closed-range"
import { SAVED_OPEN_TTL } from "@/lib/counter/adapters/saved-range-read"
import { cogsGroupBy, cogsRaw, cogsRow, bogoDiscounts, SLIDER, FRIES, MYSTERY } from "../fixtures/item-economics"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

interface MenuRow {
  storeId: string
  date: Date
  category: string
  itemName: string
  isModifier: boolean
  fpQuantitySold: number
  tpQuantitySold: number
  fpTotalSales: number
  tpTotalSales: number
}

const day = (d: number) => new Date(Date.UTC(2026, 9, d))

function row(
  storeId: string,
  d: number,
  itemName: string,
  category: string,
  isModifier: boolean,
  fpQ: number,
  tpQ: number,
  fpS: number,
  tpS: number,
): MenuRow {
  return {
    storeId,
    date: day(d),
    category,
    itemName,
    isModifier,
    fpQuantitySold: fpQ,
    tpQuantitySold: tpQ,
    fpTotalSales: fpS,
    tpTotalSales: tpS,
  }
}

/**
 * Every shape the fold has to get right: an item filed under two categories,
 * a category that differs only by a trailing space, a blank category, two
 * stores and several days, cents that do not add exactly in binary, items
 * that tie on units sold, free modifiers, a stray-space modifier that matches
 * a mapped one, a row outside the range and a store outside the scope. Rows
 * are in name order, which is the order the grouped read returns them in.
 */
const MENU: MenuRow[] = [
  row("s1", 1, " Add Sauce", "Mods", true, 30, 4, 0, 0),
  row("s1", 1, "Add Pickles", "Mods", true, 120, 30, 0, 0),
  row("s2", 2, "Add Pickles", "Mods", true, 80, 11, 0, 0),
  row("s1", 1, "Add Sauce", "Mods", true, 50, 5, 0, 0),
  row("s1", 2, "Bacon", "Mods", true, 12, 3, 23.88, 5.97),
  row("s1", 1, "Baseball Cap", "", false, 1, 0, 48, 0),
  row("s1", 1, FRIES, "Sides", false, 20, 5, 100.1, 25.03),
  row("s2", 2, FRIES, "Sides ", false, 15, 10, 75.07, 50.11),
  row("s1", 3, FRIES, "Sides", false, 0, 0, 0, 0),
  row("s1", 1, "Loaded Fries", "Sides", false, 7, 0, 62.93, 0),
  row("s1", 2, "Loaded Fries", "Loaded Fries", false, 6, 1, 53.94, 8.99),
  row("s1", 1, MYSTERY, "On The Side", false, 7, 0, 70.0, 0),
  row("s1", 1, "NFL Promo", "NFL Promo", false, 40, 0, 400.4, 0),
  row("s1", 1, "Open item #1", "   ", false, 1, 0, 3.1, 0),
  row("s1", 1, SLIDER, "On The Side", false, 30, 30, 404.7, 404.7),
  row("s2", 2, SLIDER, "On The Side", false, 25, 15, 337.25, 202.35),
  row("s1", 2, "Triple Patty Slider", "On The Side", false, 7, 0, 111.93, 0),
  row("s1", 1, "loadfries 24", "Uncategorized", false, 1, 0, 2.99, 0),
  // Outside the range and outside the scope: must count for nothing.
  row("s1", 20, SLIDER, "On The Side", false, 999, 0, 9999, 0),
  row("s9", 1, SLIDER, "On The Side", false, 999, 0, 9999, 0),
]

const COGS = [
  cogsRow({ itemName: SLIDER, category: "On The Side", recipeId: "r_slider", qtySold: 60, salesRevenue: 809.4, lineCost: 93 }),
  cogsRow({ itemName: SLIDER, category: "On The Side", recipeId: "r_slider", qtySold: 40, salesRevenue: 539.6, lineCost: 62, date: day(2) }),
  cogsRow({ itemName: FRIES, category: "Sides", recipeId: "r_fries", qtySold: 50, salesRevenue: 250.31, lineCost: 75 }),
  cogsRow({ itemName: MYSTERY, category: "On The Side", recipeId: null, status: "UNMAPPED", qtySold: 7, salesRevenue: 70, lineCost: 0, costSource: null }),
  cogsRow({ itemName: "Loaded Fries", category: "Sides", recipeId: "r_lf", status: "MISSING_COST", qtySold: 14, salesRevenue: 125.86, lineCost: 0 }),
  cogsRow({ itemName: "Packaging - medium", category: "Packaging", recipeId: null, qtySold: 150, salesRevenue: 0, lineCost: 30, costSource: null }),
]

const RANGE = { start: new Date(2026, 9, 1), end: new Date(2026, 9, 7) }

type Where = {
  storeId?: { in?: string[] }
  date?: { gte?: Date; lte?: Date }
  isModifier?: boolean | { in?: boolean[] }
}

function matches(r: MenuRow, where: Where = {}): boolean {
  if (where.storeId?.in && !where.storeId.in.includes(r.storeId)) return false
  if (where.date?.gte && r.date < where.date.gte) return false
  if (where.date?.lte && r.date > where.date.lte) return false
  const m = where.isModifier
  if (typeof m === "boolean" && r.isModifier !== m) return false
  if (m && typeof m === "object" && m.in && !m.in.includes(r.isModifier)) return false
  return true
}

const SALES = ["fpQuantitySold", "tpQuantitySold", "fpTotalSales", "tpTotalSales"] as const

/** `otterMenuItem.findMany` over MENU, in the fixture's order (the BEFORE read). */
const menuFindMany = async (args: { where?: Where; select?: Record<string, boolean> }) =>
  MENU.filter((r) => matches(r, args.where)).map((r) =>
    Object.fromEntries(
      Object.keys(args.select ?? r).map((k) => [k, (r as unknown as Record<string, unknown>)[k]]),
    ),
  )

/** `otterMenuItem.groupBy` over MENU the way Postgres answers it: `by`, `_sum`, `orderBy`. */
const menuGroupBy = async (args: {
  by: string[]
  where?: Where
  _sum?: Record<string, boolean>
  orderBy?: Array<Record<string, "asc" | "desc">>
}) => {
  const groups = new Map<string, Record<string, unknown>>()
  for (const r of MENU) {
    if (!matches(r, args.where)) continue
    const rec = r as unknown as Record<string, unknown>
    const key = JSON.stringify(args.by.map((k) => rec[k]))
    const g =
      groups.get(key) ??
      Object.fromEntries([
        ...args.by.map((k) => [k, rec[k]]),
        ["_sum", Object.fromEntries(Object.keys(args._sum ?? {}).map((k) => [k, 0]))],
      ])
    const sum = g._sum as Record<string, number>
    for (const k of Object.keys(args._sum ?? {})) sum[k] += rec[k] as number
    groups.set(key, g)
  }
  const out = [...groups.values()]
  const order = args.orderBy ?? []
  out.sort((a, b) => {
    for (const o of order) {
      const [k, dir] = Object.entries(o)[0]
      const x = a[k] as string | boolean
      const y = b[k] as string | boolean
      if (x === y) continue
      const c = x < y ? -1 : 1
      return dir === "asc" ? c : -c
    }
    return 0
  })
  return out
}

let itemMaps: Array<{ otterItemName: string }>
let modMaps: Array<{ otterSubItemName: string }>

beforeEach(() => {
  vi.clearAllMocks()
  store.clear()
  tagSets.clear()
  ttls.clear()
  redisOn = false
  itemMaps = [{ otterItemName: SLIDER }, { otterItemName: FRIES }, { otterItemName: "Loaded Fries" }]
  modMaps = [{ otterSubItemName: "Add Sauce" }, { otterSubItemName: "Bacon" }]
  asMock(getScopedStores).mockResolvedValue([{ id: "s2" }, { id: "s1" }])
  asMock(listMappingProposals).mockResolvedValue([])
  asMock(getItemDiscounts).mockImplementation(async () => bogoDiscounts())
  asMock(prisma.otterMenuItem.findMany).mockImplementation(menuFindMany)
  asMock(prisma.otterMenuItem.groupBy).mockImplementation(menuGroupBy)
  asMock(prisma.otterItemMapping.findMany).mockImplementation(async () => itemMaps)
  asMock(prisma.otterSubItemMapping.findMany).mockImplementation(async () => modMaps)
  asMock(prisma.dailyCogsItem.groupBy).mockImplementation(cogsGroupBy(COGS))
  // `getItemEconomics`' grouped sum, now raw SQL summing as exact numeric.
  asMock(prisma.$queryRaw).mockImplementation(cogsRaw(COGS))
})

async function render() {
  const s = getMenuCatalogSectionPromises({ storeId: null, accountId: "acct_1", range: RANGE })
  const [plain, headline, list, gaps, categories, proposals] = await Promise.all([
    s.plain,
    s.headline,
    s.list,
    s.gaps,
    s.categories,
    s.proposals,
  ])
  return { plain, headline, list, gaps, categories, proposals }
}

const salesQueries = () =>
  asMock(prisma.otterMenuItem.findMany).mock.calls.length +
  asMock(prisma.otterMenuItem.groupBy).mock.calls.length +
  asMock(prisma.dailyCogsItem.groupBy).mock.calls.length +
  asMock(prisma.$queryRaw).mock.calls.length +
  asMock(getItemDiscounts).mock.calls.length

describe("menu catalog · the grouped, saved sales read", () => {
  it("renders every section exactly as the two-findMany adapter did", async () => {
    const out = await render()
    for (const v of Object.values(out)) expect(v.status).toBe("ready")
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      "./__snapshots__/menu-catalog-before.json",
    )
  })
})

describe("menu catalog · grouped reads", () => {
  it("reads OtterMenuItem grouped, items and modifiers, scoped to the account's stores and the range", async () => {
    await render()
    expect(prisma.otterMenuItem.findMany).not.toHaveBeenCalled()
    const calls = asMock(prisma.otterMenuItem.groupBy).mock.calls.map((c) => c[0])
    expect(calls.map((a) => a.where.isModifier).sort()).toEqual([false, true])
    for (const args of calls) {
      expect(args.by).toEqual(["itemName", "category"])
      expect(args.where.storeId).toEqual({ in: ["s2", "s1"] })
      expect(args.where.date.gte.toISOString()).toBe("2026-10-01T00:00:00.000Z")
      expect(args.where.date.lte.toISOString().slice(0, 10)).toBe("2026-10-07")
    }
    expect(getScopedStores).toHaveBeenCalledWith("acct_1", null)
  })

  it("an account with no stores in scope reads nothing and shows nothing", async () => {
    asMock(getScopedStores).mockResolvedValue([])
    const out = await render()
    expect(out.list.status).not.toBe("ready")
    expect(prisma.otterMenuItem.groupBy).not.toHaveBeenCalled()
    expect(prisma.otterItemMapping.findMany).not.toHaveBeenCalled()
  })
})

describe("menu catalog · saved in Redis", () => {
  const savedKeys = () => [...store.keys()].filter((k) => k.includes("counter:catalogfold:v2:"))

  it("a hit renders exactly what the miss did, and runs no sales query", async () => {
    redisOn = true
    const miss = await render()
    expect(savedKeys()).toHaveLength(1)
    const queriesOnMiss = salesQueries()
    expect(queriesOnMiss).toBeGreaterThan(0)

    const hit = await render()
    expect(salesQueries()).toBe(queriesOnMiss)
    expect(JSON.stringify(hit)).toBe(JSON.stringify(miss))
    // And both equal the adapter from before any of this.
    await expect(JSON.stringify(hit, null, 2)).toMatchFileSnapshot(
      "./__snapshots__/menu-catalog-before.json",
    )
  })

  it("the mapping sets stay live: an owner's own edit shows on the next view of a saved fold", async () => {
    redisOn = true
    const before = await render()
    if (before.list.status !== "ready") throw new Error("list")
    expect(before.list.data.rows.find((r) => r.item === "NFL Promo")!.mapped).toBe(false)
    expect(before.list.data.rows.find((r) => r.item === "Add Pickles")!.mapped).toBe(false)

    itemMaps = [...itemMaps, { otterItemName: "NFL Promo" }]
    modMaps = [...modMaps, { otterSubItemName: "Add Pickles" }]
    const queries = salesQueries()
    const after = await render()
    expect(salesQueries()).toBe(queries)
    if (after.list.status !== "ready") throw new Error("list")
    expect(after.list.data.rows.find((r) => r.item === "NFL Promo")!.mapped).toBe(true)
    expect(after.list.data.rows.find((r) => r.item === "Add Pickles")!.mapped).toBe(true)
    expect(after.list.data.unmappedItems).toBe(before.list.data.unmappedItems - 1)
    expect(prisma.otterItemMapping.findMany).toHaveBeenCalledTimes(2)
    expect(prisma.otterSubItemMapping.findMany).toHaveBeenCalledTimes(2)
  })

  it("the proposal queue is not saved: it is read on every view", async () => {
    redisOn = true
    await render()
    await render()
    expect(listMappingProposals).toHaveBeenCalledTimes(2)
    expect(savedKeys()).toHaveLength(1)
  })

  it("the key carries the account, the sorted store set and the range", async () => {
    redisOn = true
    await render()
    const [key] = savedKeys()
    expect(key).toContain("a=acct_1")
    expect(key).toContain("ids=[s1,s2]")
    expect(key).toContain("from=2026-10-01")
    expect(key).toContain("to=2026-10-07")

    // Another account with the same store ids is another key, never a hit.
    await getMenuCatalogSectionPromises({ storeId: null, accountId: "acct_2", range: RANGE }).list
    expect(savedKeys()).toHaveLength(2)
  })

  it("the key is the new name, and ends with the range's version", async () => {
    expect(CATALOG_FOLD_LOAD).toBe("catalogfold:v2")
    redisOn = true
    await render()
    const [key] = savedKeys()
    expect(key.startsWith("counter:catalogfold:v2:")).toBe(true)
    expect(key).toMatch(/:0\.[0-9a-z]+$/)
    expect(tagSets.size).toBe(0)
  })

  it("a past range is kept CLOSED_RANGE_TTL, and a write to a figure model loads it again", async () => {
    redisOn = true
    await render()
    expect(ttls.get(savedKeys()[0])).toBe(CLOSED_RANGE_TTL)
    const queries = salesQueries()
    await bumpClosedGeneration()
    await render()
    expect(salesQueries()).toBeGreaterThan(queries)
    expect(savedKeys()).toHaveLength(2)
  })

  it("a scoped sync's day inside the range loads again; a day outside does not", async () => {
    redisOn = true
    await render()
    const queries = salesQueries()
    await bumpDays(["2026-10-09"])
    await render()
    expect(salesQueries()).toBe(queries)
    await bumpDays(["2026-10-03"])
    await render()
    expect(salesQueries()).toBeGreaterThan(queries)
  })

  it("a range that includes today is kept ten minutes, untagged, and retired by a write", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-10-05T19:00:00Z"))
    try {
      redisOn = true
      await render()
      const [key] = savedKeys()
      expect(ttls.get(key)).toBe(SAVED_OPEN_TTL)
      expect(tagSets.size).toBe(0)
      const queries = salesQueries()
      await render()
      expect(salesQueries()).toBe(queries)
      // Today's counter, as the hourly sync or the COGS sweep bumps it.
      await bumpDays(["2026-10-05"])
      await render()
      expect(salesQueries()).toBeGreaterThan(queries)
    } finally {
      vi.useRealTimers()
    }
  })
})
