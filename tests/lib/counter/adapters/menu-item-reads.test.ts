// The menu item page's reads, restructured for speed — and held to printing
// exactly what it printed before.
//
// `fixtures/menu-item-before.json` is every section the adapter built for the
// fake below BEFORE the restructure (four slugs: a burger sold on every
// channel at two stores, an in-house-only soda, a marketplace-only shake and a
// name that never sold). The restructure moved the order-feed reads into one
// saved fold (`menu-item-reads.ts`), merged the channel and name-spread scans
// and resolved the modifiers without waiting for the POS rollup. None of that
// may move a figure, so the same fake must produce the same JSON.
//
// The fake answers each query the way Postgres would, from one list of
// orders, so the old and the new query shapes are both checked against the
// same data rather than against canned answers.

import { describe, it, expect, vi, beforeEach } from "vitest"

// Which spellings share a code is its own read, with its own test (linked-add-ons.test.ts).
vi.mock("@/lib/counter/adapters/linked-add-ons", () => ({
  linkedAddOnNames: async (mapped: Array<{ otterSubItemName: string }>) => mapped.map((m) => m.otterSubItemName),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    otterMenuItem: { findMany: vi.fn() },
    dailyCogsItem: { groupBy: vi.fn() },
    otterItemMapping: { findFirst: vi.fn() },
    otterOrder: { count: vi.fn() },
    otterSubItemMapping: { findMany: vi.fn() },
    recipe: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))
vi.mock("@/lib/counter/commission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/counter/commission")>()),
  loadOrderFeeGroups: vi.fn(),
}))
vi.mock("@/lib/counter/item-discounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/counter/item-discounts")>()),
  getItemDiscounts: vi.fn(),
}))
const redisState = vi.hoisted(() => ({ client: null as unknown }))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => redisState.client }))

import { readFileSync } from "node:fs"
import path from "node:path"
import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { loadOrderFeeGroups } from "@/lib/counter/commission"
import { getItemDiscounts } from "@/lib/counter/item-discounts"
import { getMenuItemSectionPromises, slugOf } from "@/lib/counter/adapters/menu-item"
import { awaitSections } from "@/lib/counter/adapters/types"
import { ITEM_SALES_LOAD, loadItemSales } from "@/lib/counter/adapters/menu-item-reads"
import { SAVED_OPEN_TTL } from "@/lib/counter/adapters/saved-range-read"
import { bumpClosedGeneration, bumpDays, CLOSED_RANGE_TTL } from "@/lib/cache/closed-range"
import { cogsGroupBy, cogsRow, economicsFromGroupBy } from "../fixtures/item-economics"

/* ── The fake database ────────────────────────────────────────────────── */

const HOLLY = { id: "holly", name: "Hollywood", uberCommissionRate: 0.21, doordashCommissionRate: 0.25 }
const GLENDALE = { id: "gln", name: "Glendale", uberCommissionRate: 0.3, doordashCommissionRate: 0.2 }

interface Line {
  name: string
  price: number
  quantity: number
  subs?: { name: string; price: number; quantity: number }[]
}
interface Order {
  storeId: string
  platform: string
  items: Line[]
}

const BURGER = "Smash Burger"
const mods = (n: number) => [
  { name: "Extra Cheese", price: 1, quantity: 9 * n },
  { name: "Bacon", price: 2, quantity: 8 * n },
  { name: "No Onion", price: 0, quantity: 7 * n },
  { name: "Pickles", price: 0, quantity: 6 * n },
  { name: "Jalapeño", price: 0.5, quantity: 5 * n },
  { name: "Avocado", price: 1.5, quantity: 4 * n },
  { name: "Egg", price: 1.25, quantity: 3 * n },
  { name: "Gluten-free bun", price: 2, quantity: 1 * n },
]

/** Every order line in the window. Unknown "caviar" is a marketplace no channel names. */
const ORDERS: Order[] = [
  { storeId: "holly", platform: "css-pos", items: [{ name: BURGER, price: 10, quantity: 30, subs: mods(2) }, { name: "Soda", price: 2.5, quantity: 40 }] },
  { storeId: "holly", platform: "ubereats", items: [{ name: BURGER, price: 13, quantity: 25, subs: mods(1) }, { name: "Fries", price: 4, quantity: 10 }] },
  { storeId: "holly", platform: "doordash", items: [{ name: BURGER, price: 13.5, quantity: 12 }, { name: "Shake", price: 6, quantity: 7 }] },
  { storeId: "gln", platform: "ubereats", items: [{ name: BURGER, price: 12.75, quantity: 18, subs: mods(1) }, { name: "Shake", price: 6, quantity: 3 }] },
  { storeId: "gln", platform: "grubhub", items: [{ name: BURGER, price: 14, quantity: 4 }] },
  { storeId: "gln", platform: "caviar", items: [{ name: BURGER, price: 15, quantity: 2 }] },
  { storeId: "gln", platform: "bnm-web", items: [{ name: "Fries", price: 4, quantity: 6 }, { name: "Soda", price: 2.5, quantity: 11 }] },
]

const MENU_ROWS = [
  // Two days, two stores, two categories, and other items beside it.
  { itemName: BURGER, category: "Burgers", date: new Date(Date.UTC(2026, 7, 18)), fpQuantitySold: 20, tpQuantitySold: 30, fpTotalSales: 200, tpTotalSales: 390 },
  { itemName: BURGER, category: "Burgers", date: new Date(Date.UTC(2026, 7, 19)), fpQuantitySold: 10, tpQuantitySold: 25, fpTotalSales: 100, tpTotalSales: 320 },
  { itemName: BURGER, category: " Specials ", date: new Date(Date.UTC(2026, 7, 19)), fpQuantitySold: null, tpQuantitySold: 8, fpTotalSales: null, tpTotalSales: 104 },
  { itemName: "Soda", category: "Drinks", date: new Date(Date.UTC(2026, 7, 18)), fpQuantitySold: 51, tpQuantitySold: 0, fpTotalSales: 127.5, tpTotalSales: 0 },
  { itemName: "Shake", category: "", date: new Date(Date.UTC(2026, 7, 19)), fpQuantitySold: 0, tpQuantitySold: 10, fpTotalSales: 0, tpTotalSales: 60 },
  { itemName: "Fries", category: "Sides", date: new Date(Date.UTC(2026, 7, 18)), fpQuantitySold: 6, tpQuantitySold: 10, fpTotalSales: 24, tpTotalSales: 40 },
]

const HOUSE = new Set(["css-pos", "bnm-web", "d2c-eater-website"])
const MAPPED_MODS = new Set(["Bacon", "Pickles", "Egg"])

/** What Postgres's `btrim(regexp_replace(lower(…)))` gives. Overridable to model a disagreement. */
let pgSlug: (name: string) => string = slugOf

const stringValue = (values: unknown[], pick: (s: string) => boolean) =>
  values.find((v): v is string => typeof v === "string" && pick(v))

const ITEM_NAMES = new Set(ORDERS.flatMap((o) => o.items.map((i) => i.name)))
const SLUGS = new Set([...ITEM_NAMES].map(slugOf).concat(["nope", "smash-burger"]))

function group<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, T[]>()
  for (const r of rows) m.set(key(r), [...(m.get(key(r)) ?? []), r])
  return m
}

const sqlLog: string[] = []

function answerRaw(strings: TemplateStringsArray, ...values: unknown[]) {
  const sql = strings.join("?")
  sqlLog.push(sql)
  const lines = ORDERS.flatMap((o) => o.items.map((i) => ({ ...i, storeId: o.storeId, platform: o.platform })))
  const withSubs = lines.flatMap((l) => (l.subs ?? []).map((s) => ({ item: l.name, ...s })))

  if (sql.includes("bool_or")) {
    // OLD: the name spread.
    return [...group(lines, (l) => l.name)].map(([name, ls]) => ({
      name,
      house: ls.some((l) => HOUSE.has(l.platform)),
      market: ls.some((l) => !HOUSE.has(l.platform)),
    }))
  }
  if (sql.includes(`"OtterOrderSubItem"`)) {
    const slug = sql.includes("btrim") ? stringValue(values, (s) => SLUGS.has(s)) : undefined
    if (slug !== undefined) {
      // NEW: modifiers of every item whose Postgres slug is this one.
      return [...group(withSubs.filter((s) => pgSlug(s.item) === slug), (s) => `${s.item}\u0000${s.name}`)].map(
        ([, ss]) => ({
          item: ss[0].item,
          name: ss[0].name,
          qty: ss.reduce((t, s) => t + s.quantity, 0),
          revenue: ss.reduce((t, s) => t + s.price * s.quantity, 0),
        }),
      )
    }
    // OLD and NEW exact: one item's modifiers, top six by units.
    const name = stringValue(values, (s) => ITEM_NAMES.has(s))
    return [...group(withSubs.filter((s) => s.item === name), (s) => s.name)]
      .map(([n, ss]) => ({
        name: n,
        qty: ss.reduce((t, s) => t + s.quantity, 0),
        revenue: ss.reduce((t, s) => t + s.price * s.quantity, 0),
      }))
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 6)
  }
  if (sql.includes("btrim")) {
    // NEW: every name's channel rows, with its Postgres slug.
    return [...group(lines, (l) => `${l.name}\u0000${l.storeId}\u0000${l.platform}`)].map(([, ls]) => ({
      name: ls[0].name,
      storeId: ls[0].storeId,
      platform: ls[0].platform,
      qty: ls.reduce((t, l) => t + l.quantity, 0),
      revenue: ls.reduce((t, l) => t + l.price * l.quantity, 0),
      slug: pgSlug(ls[0].name),
    }))
  }
  // OLD: one name's channel rows.
  const name = stringValue(values, (s) => ITEM_NAMES.has(s))
  return [...group(lines.filter((l) => l.name === name), (l) => `${l.storeId}\u0000${l.platform}`)].map(([, ls]) => ({
    storeId: ls[0].storeId,
    platform: ls[0].platform,
    qty: ls.reduce((t, l) => t + l.quantity, 0),
    revenue: ls.reduce((t, l) => t + l.price * l.quantity, 0),
  }))
}

function setup() {
  pgSlug = slugOf
  sqlLog.length = 0
  vi.mocked(getScopedStores).mockResolvedValue([HOLLY, GLENDALE] as never)
  vi.mocked(prisma.otterMenuItem.findMany).mockResolvedValue(MENU_ROWS as never)
  vi.mocked(prisma.$queryRaw).mockImplementation(answerRaw as never)
  vi.mocked(prisma.dailyCogsItem.groupBy).mockImplementation(
    cogsGroupBy([
      cogsRow({ storeId: "holly", itemName: BURGER, category: "Burgers", recipeId: "r1", qtySold: 85, salesRevenue: 1010, lineCost: 280 }),
      cogsRow({ storeId: "gln", itemName: BURGER, category: "Specials", recipeId: "r1", qtySold: 8, salesRevenue: 104, lineCost: 0, status: "UNMAPPED" }),
      cogsRow({ storeId: "holly", itemName: "Soda", category: "Drinks", recipeId: "r2", qtySold: 51, salesRevenue: 127.5, lineCost: 20 }),
    ]) as never,
  )
  vi.mocked(getItemDiscounts).mockImplementation((async (input: { itemName?: string }) =>
    input.itemName === BURGER
      ? new Map([
          [
            BURGER,
            {
              gross: 1500,
              discount: 160,
              byPlatform: new Map([
                ["css-pos", { gross: 300, discount: 0 }],
                ["ubereats", { gross: 554.5, discount: 150 }],
                ["doordash", { gross: 162, discount: 10 }],
              ]),
              byStore: new Map([
                ["holly", { gross: 787, discount: 120 }],
                ["gln", { gross: 291.5, discount: 40 }],
              ]),
            },
          ],
        ])
      : new Map()) as never)
  vi.mocked(loadOrderFeeGroups).mockResolvedValue([
    { storeId: "holly", day: "2026-08-18", platform: "ubereats", mode: "delivery", recorded: true, orders: 10, fee: 60, ticket: 300 },
    { storeId: "holly", day: "2026-08-19", platform: "ubereats", mode: "delivery", recorded: false, orders: 4, fee: 0, ticket: 100 },
    { storeId: "gln", day: "2026-08-18", platform: "doordash", mode: "pickup", recorded: false, orders: 3, fee: 0, ticket: 90 },
  ] as never)
  vi.mocked(prisma.otterItemMapping.findFirst).mockImplementation((async (args: { where: { otterItemName: string } }) =>
    args.where.otterItemName === BURGER ? { recipeId: "r1" } : null) as never)
  vi.mocked(prisma.otterSubItemMapping.findMany).mockResolvedValue(
    [...MAPPED_MODS].map((n) => ({ otterSubItemName: n, skuId: n })) as never,
  )
  vi.mocked(prisma.otterOrder.count).mockResolvedValue(0 as never)
  vi.mocked(prisma.recipe.findMany).mockResolvedValue([
    { id: "r1", itemName: "Burger recipe" },
    { id: "r2", itemName: "Soda cup" },
  ] as never)
  // `getItemEconomics` reads raw now: answer it from the groupBy rows above.
  economicsFromGroupBy(prisma)
}

const range = { start: new Date(2026, 7, 18), end: new Date(2026, 7, 19) }

async function sectionsFor(slug: string) {
  const s = await awaitSections(
    getMenuItemSectionPromises({ slug, range, storeId: null, accountId: "acct_1" }),
  )
  return JSON.parse(JSON.stringify(s)) as unknown
}

const SLUGS_UNDER_TEST = ["smash-burger", "soda", "shake", "nope"]

const BEFORE = JSON.parse(
  readFileSync(path.join(__dirname, "../fixtures/menu-item-before.json"), "utf8"),
) as Record<string, unknown>

beforeEach(() => {
  vi.clearAllMocks()
  redisState.client = null
  setup()
})

/* ── Same figures ─────────────────────────────────────────────────────── */

describe("menu item page — the restructure moves no figure", () => {
  for (const slug of SLUGS_UNDER_TEST) {
    it(`prints what it printed before for "${slug}"`, async () => {
      expect(await sectionsFor(slug)).toEqual(BEFORE[slug])
    })
  }

  it("falls back to the exact modifier read when Postgres's slug disagrees with the page's", async () => {
    // A name whose Postgres slug is not the page's would be missing from the
    // pre-filtered modifier read; the fold must notice and read it exactly.
    pgSlug = (n) => (n === BURGER ? "smash-burger-pg" : slugOf(n))
    expect(await sectionsFor("smash-burger")).toEqual(BEFORE["smash-burger"])
    const exact = sqlLog.filter((q) => q.includes(`"OtterOrderSubItem"`) && !q.includes("btrim"))
    expect(exact).toHaveLength(1)
  })

  it("never runs the exact modifier read when the slugs agree", async () => {
    await sectionsFor("smash-burger")
    expect(sqlLog.filter((q) => q.includes(`"OtterOrderSubItem"`))).toHaveLength(1)
    expect(sqlLog.every((q) => !q.includes(`"OtterOrderSubItem"`) || q.includes("btrim"))).toBe(true)
  })

  it("filters every raw read by the account, through the Store join", async () => {
    await sectionsFor("smash-burger")
    expect(sqlLog.length).toBeGreaterThan(0)
    for (const q of sqlLog) expect(q).toMatch(/JOIN "Store" s ON s\."id" = o\."storeId"[\s\S]*s\."accountId" = \?/)
  })

  it("skips the modifier-mapping read when nothing was sold with the item", async () => {
    await sectionsFor("soda")
    expect(prisma.otterSubItemMapping.findMany).not.toHaveBeenCalled()
  })
})

/* ── The saved fold ───────────────────────────────────────────────────── */

/** Upstash's REST client stores JSON and hands back parsed JSON. */
function jsonRedis() {
  const store = new Map<string, string>()
  const ttls = new Map<string, number>()
  const read = (k: string) => {
    const v = store.get(k)
    return v === undefined ? null : JSON.parse(v)
  }
  const incr = (k: string) => {
    const n = Number(read(k) ?? 0) + 1
    store.set(k, JSON.stringify(n))
    return n
  }
  const client = {
    store,
    ttls,
    /** Saved folds only, not the version counters beside them. */
    saved: () => [...store.keys()].filter((k) => k.startsWith("counter:")),
    async get(k: string) {
      return read(k)
    },
    async mget(...keys: string[]) {
      return keys.map(read)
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
        sadd() {
          return p
        },
        expire() {
          return p
        },
        async exec() {
          ops.forEach((op) => op())
          return []
        },
      }
      return p
    },
  }
  return client
}

const salesInput = {
  accountId: "acct_1",
  storeIds: ["holly", "gln"],
  slug: "smash-burger",
  startDate: new Date(Date.UTC(2026, 7, 18)),
  endDate: new Date(Date.UTC(2026, 7, 19, 23, 59, 59)),
}

const queriesRun = () =>
  vi.mocked(prisma.$queryRaw).mock.calls.length +
  vi.mocked(prisma.otterMenuItem.findMany).mock.calls.length +
  vi.mocked(prisma.otterOrder.count).mock.calls.length

describe("the saved item-sales fold", () => {
  it("is plain JSON: a hit equals the miss and runs no query", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    const miss = await loadItemSales(salesInput)
    expect(miss.item).not.toBeNull()
    expect(redis.saved()).toHaveLength(1)
    const ranOnMiss = queriesRun()
    expect(ranOnMiss).toBeGreaterThan(0)

    const hit = await loadItemSales(salesInput)
    expect(queriesRun()).toBe(ranOnMiss)
    expect(hit).toEqual(miss)
    // And what was saved survives a JSON round trip unchanged.
    expect(JSON.parse(JSON.stringify(miss))).toEqual(miss)
  })

  it("saves a name that did not sell, so a repeat of a dead link is cheap too", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    const miss = await loadItemSales({ ...salesInput, slug: "nope" })
    expect(miss).toEqual({ item: null })
    const ran = queriesRun()
    expect(await loadItemSales({ ...salesInput, slug: "nope" })).toEqual({ item: null })
    expect(queriesRun()).toBe(ran)
  })

  it("keys by account, store set, item and range", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await loadItemSales(salesInput)
    await loadItemSales({ ...salesInput, accountId: "acct_2" })
    await loadItemSales({ ...salesInput, storeIds: ["holly"] })
    await loadItemSales({ ...salesInput, slug: "soda" })
    await loadItemSales({ ...salesInput, endDate: new Date(Date.UTC(2026, 7, 20, 23, 59, 59)) })
    // The store set is sorted into the key: the same stores in another order hit.
    await loadItemSales({ ...salesInput, storeIds: ["gln", "holly"] })
    expect(redis.saved()).toHaveLength(5)
    expect(ITEM_SALES_LOAD).toBe("menuitem-sales:v2")
    for (const k of redis.saved()) {
      expect(k).toMatch(/^counter:menuitem-sales:v2:/)
      // The range's version ends the key.
      expect(k).toMatch(/:0\.[0-9a-z]+$/)
    }
  })

  it("a past range is kept CLOSED_RANGE_TTL; a write to its tables, or a day inside it, loads again", async () => {
    const redis = jsonRedis()
    redisState.client = redis
    await loadItemSales(salesInput)
    expect(redis.ttls.get(redis.saved()[0])).toBe(CLOSED_RANGE_TTL)
    const ran = queriesRun()
    await bumpDays(["2026-08-20"])
    await loadItemSales(salesInput)
    expect(queriesRun()).toBe(ran)
    await bumpDays(["2026-08-19"])
    await loadItemSales(salesInput)
    const ran2 = queriesRun()
    expect(ran2).toBeGreaterThan(ran)
    await bumpClosedGeneration()
    await loadItemSales(salesInput)
    expect(queriesRun()).toBeGreaterThan(ran2)
  })

  it("a range through today is kept ten minutes, not sixty seconds", async () => {
    vi.useFakeTimers({ toFake: ["Date"] })
    vi.setSystemTime(new Date("2026-08-19T19:00:00Z"))
    try {
      const redis = jsonRedis()
      redisState.client = redis
      await loadItemSales(salesInput)
      expect(redis.ttls.get(redis.saved()[0])).toBe(SAVED_OPEN_TTL)
      const ran = queriesRun()
      await loadItemSales(salesInput)
      expect(queriesRun()).toBe(ran)
      await bumpDays(["2026-08-19"])
      await loadItemSales(salesInput)
      expect(queriesRun()).toBeGreaterThan(ran)
    } finally {
      vi.useRealTimers()
    }
  })

  it("renders the page identically from a saved fold", async () => {
    redisState.client = jsonRedis()
    const first = await sectionsFor("smash-burger")
    const second = await sectionsFor("smash-burger")
    expect(first).toEqual(BEFORE["smash-burger"])
    expect(second).toEqual(first)
  })
})
