/*
 * Menu profit prints the same figures however its loads are read.
 *
 * The snapshot in `__snapshots__/menu-profit-figures.test.ts.snap` was taken
 * from the code as it stood BEFORE the lean reads (the full `DailyCogsItem`
 * row read behind the COGS row, and the elasticity read the page never
 * prints). Every section the page renders, `getSalesAndCogsRow` and
 * `getMenuEngineering` (default options, which other pages and the chat tool
 * call) must keep matching it exactly — pretty-format prints numbers in their
 * shortest round-trip form and keeps `-0`, so a match is bit for bit.
 *
 * One deliberate exception, 2026-12-11: the food line is now summed in the
 * database as exact decimals (`loadDailyFoodCost`) instead of added in JS in
 * row order, which the owner approved moving in its last bits once. The
 * `getSalesAndCogsRow` snapshot was regenerated for that: its COGS row moved
 * by at most a few units in the last place, and its second entry is now the
 * grouped query's bound values (stores, account, days, Packaging) instead of
 * the row read's `where`. Every rendered section stayed identical.
 *
 * A second one, 2026-12-28 (#558): the chart's height is dollars kept on each,
 * the figure the groups are split on, where it was percent kept. Only the
 * matrix points' `margin` and `detail` and the note under it moved.
 *
 * The fixture is the adversarial shape: three active stores and one closed
 * one, thirty-two days (one each side of the window), rows in a shuffled
 * "heap" order, several rows per store-day, non-round line costs, cents
 * revenue, UNMAPPED rows that carry a (wrong) cost, MISSING_COST and partly
 * costed rows, Packaging rows, and usable and unusable elasticity fits.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

type Row = Record<string, unknown>
type Where = Record<string, unknown>

const ACCOUNT = "acct-A"
const STORES = [
  { id: "s1", name: "Alpha", accountId: ACCOUNT, isActive: true },
  { id: "s2", name: "Bravo", accountId: ACCOUNT, isActive: true },
  { id: "s3", name: "Charlie", accountId: ACCOUNT, isActive: true },
  { id: "s4", name: "Delta (closed)", accountId: ACCOUNT, isActive: false },
].map((s) => ({
  ...s,
  fixedMonthlyLabor: null,
  fixedMonthlyRent: null,
  fixedMonthlyTowels: null,
  fixedMonthlyCleaning: null,
  uberCommissionRate: 0.2,
  doordashCommissionRate: 0.2,
  employerPayrollTaxRate: 0,
}))
const storeAccount = new Map(STORES.map((s) => [s.id, s.accountId]))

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

const ITEMS = [
  { itemName: "Signature Slider", category: "Sliders", recipeId: "r_slider", price: 13.49 },
  { itemName: "Double Slider", category: "Sliders", recipeId: "r_double", price: 16.99 },
  { itemName: "Fries", category: "Sides", recipeId: "r_fries", price: 4.99 },
  { itemName: "Cheese Fries", category: "Sides", recipeId: "r_cfries", price: 6.49 },
  { itemName: "Shake", category: "Drinks", recipeId: "r_shake", price: 7.25 },
  { itemName: "Soda", category: "Drinks", recipeId: "r_soda", price: 2.5 },
  { itemName: "Onion Rings", category: "Sides", recipeId: "r_rings", price: 5.75 },
  { itemName: "Kids Meal", category: "Combos", recipeId: "r_kids", price: 9.99 },
  { itemName: "Mystery Item", category: "Uncategorized", recipeId: null, price: 11.11 },
  { itemName: "Old Recipe Wrap", category: "Wraps", recipeId: "r_wrap", price: 10.5 },
]

function buildCogsRows(): Row[] {
  const rand = mulberry32(20261211)
  const rows: Row[] = []
  const day0 = Date.UTC(2026, 7, 31) // Aug 31: one day before the window
  for (let d = 0; d < 32; d++) {
    const date = new Date(day0 + d * 86_400_000)
    for (const s of STORES) {
      for (const it of ITEMS) {
        if (rand() < 0.15) continue
        const qty = 1 + Math.floor(rand() * 40)
        const revenue = Math.round(qty * it.price * 100) / 100
        let status = "COSTED"
        if (it.recipeId === null) status = "UNMAPPED"
        else if (it.itemName === "Old Recipe Wrap" && rand() < 0.5) status = "MISSING_COST"
        const unitCost = it.price * (0.18 + rand() * 0.2) + rand() * 1e-3
        const lineCost =
          status === "UNMAPPED"
            ? rand() < 0.5
              ? 0
              : 0.37 * qty // a modifier-only cost the statement must skip
            : status === "MISSING_COST"
              ? rand() * 0.9
              : unitCost * qty
        rows.push({
          storeId: s.id,
          date,
          itemName: it.itemName,
          category: it.category,
          recipeId: it.recipeId,
          qtySold: qty,
          salesRevenue: revenue,
          lineCost,
          status,
          partialCost: status === "COSTED" && rand() < 0.2,
          costSource: status === "COSTED" ? (rand() < 0.1 ? "override" : "invoice") : null,
        })
      }
      rows.push({
        storeId: s.id,
        date,
        itemName: "Packaging - medium",
        category: "Packaging",
        recipeId: null,
        qtySold: 30 + Math.floor(rand() * 30),
        salesRevenue: 0,
        lineCost: 3.1 + rand() * 9,
        status: "COSTED",
        partialCost: false,
        costSource: null,
      })
    }
  }
  // Heap order is not insertion order.
  for (let i = rows.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[rows[i], rows[j]] = [rows[j], rows[i]]
  }
  return rows
}

function buildSummaries(): Row[] {
  const rand = mulberry32(7)
  const rows: Row[] = []
  const day0 = Date.UTC(2026, 7, 31)
  for (let d = 0; d < 32; d++) {
    const date = new Date(day0 + d * 86_400_000)
    for (const s of STORES) {
      for (const platform of ["css-pos", "ubereats", "doordash"]) {
        const gross = Math.round((200 + rand() * 1500) * 100) / 100
        rows.push({
          storeId: s.id,
          date,
          platform,
          paymentMethod: "CARD",
          fpGrossSales: platform === "css-pos" ? gross : 0,
          tpGrossSales: platform === "css-pos" ? 0 : gross,
          fpTaxCollected: 1.11,
          tpTaxCollected: 0.37,
          fpDiscounts: -Math.round(rand() * 2000) / 100,
          tpDiscounts: -Math.round(rand() * 1000) / 100,
          fpServiceCharges: 0.1,
          tpServiceCharges: 0.2,
          tpRefundsAdjustments: -0.3,
          tpOrderCount: 2,
        })
      }
    }
  }
  return rows
}

const ELASTICITY = [
  { storeId: "s1", otterItemSkuId: "Signature Slider", elasticity: -1.31, fitR2: 0.55, sampleSize: 90, pricePointCount: 3 },
  { storeId: "s2", otterItemSkuId: "Fries", elasticity: -0.42, fitR2: 0.2, sampleSize: 30, pricePointCount: 2 },
  { storeId: "s1", otterItemSkuId: "Shake", elasticity: 0.3, fitR2: 0.6, sampleSize: 90, pricePointCount: 4 },
  { storeId: "s3", otterItemSkuId: "Soda", elasticity: -2, fitR2: 0.05, sampleSize: 90, pricePointCount: 4 },
]

const COGS = buildCogsRows()
const SUMMARIES = buildSummaries()

/** `YYYY-MM-DD` — how `@prisma/adapter-pg` binds a Date against a `@db.Date` column. */
const ymd = (d: Date) => d.toISOString().slice(0, 10)

function matches(row: Row, where: Where | undefined): boolean {
  if (!where) return true
  for (const [key, cond] of Object.entries(where)) {
    const value = row[key]
    if (cond === undefined) continue
    if (key === "store") {
      const acct = (cond as { accountId?: string }).accountId
      if (acct !== undefined && storeAccount.get(row.storeId as string) !== acct) return false
      continue
    }
    if (key === "date") {
      const c = cond as { gte?: Date; lte?: Date }
      const day = ymd(value as Date)
      if (c.gte && day < ymd(c.gte)) return false
      if (c.lte && day > ymd(c.lte)) return false
      continue
    }
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as { not?: unknown; in?: unknown[] }
      if ("not" in c && value === c.not) return false
      if (Array.isArray(c.in) && !c.in.includes(value)) return false
    } else if (value !== cond) {
      return false
    }
  }
  return true
}

const project = (row: Row, select: Record<string, boolean> | undefined) =>
  select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, row[k]])) : { ...row }

function groupBy(rows: Row[]) {
  return async (args: { by: string[]; where?: Where; _sum?: Record<string, boolean>; _count?: unknown }) => {
    const groups = new Map<string, Row>()
    for (const r of rows) {
      if (!matches(r, args.where)) continue
      const key = JSON.stringify(args.by.map((k) => (r[k] instanceof Date ? (r[k] as Date).toISOString() : r[k])))
      let g = groups.get(key)
      if (!g) {
        g = Object.fromEntries(args.by.map((k) => [k, r[k]]))
        g._sum = Object.fromEntries(Object.keys(args._sum ?? {}).map((k) => [k, null]))
        g._count = { _all: 0 }
        groups.set(key, g)
      }
      const sum = g._sum as Record<string, number | null>
      for (const k of Object.keys(sum)) sum[k] = (sum[k] ?? 0) + (r[k] as number)
      ;(g._count as { _all: number })._all += 1
    }
    return [...groups.values()]
  }
}

const calls: Array<{ model: string; op: string; where?: unknown }> = []
const log = (model: string, op: string) => (args: { where?: unknown } = {}) => {
  calls.push({ model, op, where: args.where })
}

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    otterDailySummary: { findMany: vi.fn() },
    dailyCogsItem: { findMany: vi.fn(), groupBy: vi.fn(), aggregate: vi.fn() },
    menuItemElasticity: { findMany: vi.fn() },
    storeFixedExpense: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/cache/redis", () => ({ getRedis: () => null }))
vi.mock("@/lib/auth-scope", () => ({
  getSession: vi.fn(async () => ({ user: { id: "u1", accountId: "acct-A", role: "OWNER" } })),
}))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: () => true }))
vi.mock("@/lib/counter/item-discounts", async (orig) => ({
  ...(await orig<typeof import("@/lib/counter/item-discounts")>()),
  getItemDiscounts: vi.fn(async () => {
    const entry = (g: number, dsc: number) => ({ gross: g, discount: dsc })
    return new Map([
      [
        "Signature Slider",
        {
          ...entry(30000, 9000.33),
          byPlatform: new Map(),
          byStore: new Map([
            ["s1", entry(10000, 5000)],
            ["s2", entry(10000, 4000.33)],
          ]),
        },
      ],
      [
        "Shake",
        { ...entry(9000, 450.45), byPlatform: new Map(), byStore: new Map([["s3", entry(3000, 450.45)]]) },
      ],
    ])
  }),
}))

import { prisma } from "@/lib/prisma"
import { runDailyFoodCostSql } from "../../../helpers/daily-food-cost-sql"
import { answerCogsNumericSql } from "../../../helpers/cogs-numeric-sql"
import { getSalesAndCogsRow } from "@/app/actions/store/pnl-actions"
import { getMenuEngineering } from "@/app/actions/forecasts/menu-engineering-actions"
import { placeMatrix } from "@/lib/counter/matrix-geometry"
import { getMenuProfitSections } from "@/lib/counter/adapters/menu-profit"

beforeEach(() => {
  calls.length = 0
  vi.mocked(prisma.store.findMany).mockImplementation((async (args: { where?: Where } = {}) => {
    log("store", "findMany")(args)
    return STORES.filter((s) => !args.where?.accountId || s.accountId === args.where.accountId).sort((a, b) =>
      a.name.localeCompare(b.name),
    )
  }) as never)
  vi.mocked(prisma.otterDailySummary.findMany).mockImplementation((async (
    args: { where?: Where; select?: Record<string, boolean> } = {},
  ) => {
    log("otterDailySummary", "findMany")(args)
    const ids = (args.where?.storeId as { in: string[] }).in
    return SUMMARIES.filter((r) => ids.includes(r.storeId as string) && matches(r, { ...args.where, storeId: undefined }))
      .map((r) => project(r, args.select))
  }) as never)
  vi.mocked(prisma.dailyCogsItem.findMany).mockImplementation((async (
    args: { where?: Where; select?: Record<string, boolean> } = {},
  ) => {
    log("dailyCogsItem", "findMany")(args)
    return COGS.filter((r) => matches(r, args.where)).map((r) => project(r, args.select))
  }) as never)
  // The food line's grouped sum (`loadDailyFoodCost`), as Postgres runs it.
  // The food line's grouped sum (`loadDailyFoodCost`) and the item fold's
  // (`getItemEconomics`), both as Postgres runs them: exact numeric sums.
  vi.mocked(prisma.$queryRaw).mockImplementation((async (sql: { values: unknown[] }) => {
    calls.push({ model: "raw", op: "$queryRaw", where: sql.values })
    return (
      answerCogsNumericSql([sql], COGS as never, { storeAccount }) ??
      runDailyFoodCostSql(sql, COGS as never, storeAccount)
    )
  }) as never)
  const gb = groupBy(COGS)
  vi.mocked(prisma.dailyCogsItem.groupBy).mockImplementation((async (args: Parameters<typeof gb>[0]) => {
    log("dailyCogsItem", "groupBy")(args)
    return gb(args)
  }) as never)
  vi.mocked(prisma.dailyCogsItem.aggregate).mockImplementation((async (args: { where?: Where }) => {
    log("dailyCogsItem", "aggregate")(args)
    const hit = COGS.filter((r) => matches(r, args.where))
    return {
      _sum: {
        salesRevenue: hit.length ? hit.reduce((t, r) => t + (r.salesRevenue as number), 0) : null,
      },
    }
  }) as never)
  vi.mocked(prisma.menuItemElasticity.findMany).mockImplementation((async (
    args: { where?: Where; select?: Record<string, boolean> } = {},
  ) => {
    log("menuItemElasticity", "findMany")(args)
    const ids = (args.where?.storeId as { in: string[] }).in
    return ELASTICITY.filter((e) => ids.includes(e.storeId)).map((e) => project(e, args.select))
  }) as never)
})

const range = { start: new Date(2026, 8, 1), end: new Date(2026, 8, 30) }
const statementBounds = {
  startDate: new Date(Date.UTC(2026, 8, 1)),
  endDate: new Date(Date.UTC(2026, 8, 30, 23, 59, 59)),
}

describe("menu profit · figures unchanged by the lean reads", () => {
  it("getSalesAndCogsRow, every store and one store", async () => {
    const all = await getSalesAndCogsRow({ ...statementBounds, storeId: null })
    const one = await getSalesAndCogsRow({ ...statementBounds, storeId: "s2" })
    expect({ all, one }).toMatchSnapshot()
    // The food cost is the statement's database sum, account-scoped: one
    // grouped query per call, bound to the stores, the account and the days.
    expect(calls.filter((c) => c.model === "dailyCogsItem")).toEqual([])
    const reads = calls.filter((c) => c.model === "raw").map((c) => c.where)
    expect(reads).toMatchSnapshot()
  })

  it("getMenuEngineering with its default options (other pages, the chat tool)", async () => {
    const all = await getMenuEngineering({ lookbackDays: 29, asOf: range.end })
    const one = await getMenuEngineering({ storeId: "s1", lookbackDays: 29, asOf: range.end })
    expect({ all, one }).toMatchSnapshot()
  })

  it("every section Menu profit renders, every store and one store", async () => {
    const all = await getMenuProfitSections({ range, storeId: null, accountId: ACCOUNT })
    const one = await getMenuProfitSections({ range, storeId: "s3", accountId: ACCOUNT })
    expect({ all, one }).toMatchSnapshot()
  })

  it("every dot sits on its group's side of both lines (#558)", async () => {
    const { matrix } = await getMenuProfitSections({ range, storeId: null, accountId: ACCOUNT })
    if (matrix.status !== "ready") throw new Error(matrix.status)
    const placed = placeMatrix(matrix.data)
    expect(placed.points.length).toBeGreaterThan(4)
    for (const p of placed.points) {
      expect(p.bottom >= placed.splitBottom, p.label).toBe(p.quadrant === "STAR" || p.quadrant === "PUZZLE")
      expect(p.left >= placed.splitLeft, p.label).toBe(p.quadrant === "STAR" || p.quadrant === "PLOWHORSE")
    }
  })

  it("withElasticity: false is the default answer with the two elasticity fields null, and no fit read", async () => {
    const full = await getMenuEngineering({ lookbackDays: 29, asOf: range.end })
    vi.mocked(prisma.menuItemElasticity.findMany).mockClear()
    const lean = await getMenuEngineering({ lookbackDays: 29, asOf: range.end, withElasticity: false })
    expect(prisma.menuItemElasticity.findMany).not.toHaveBeenCalled()
    if (!full?.ok || !lean?.ok) throw new Error("expected ok")
    // The fixture does attach fits, so this is not vacuous.
    expect(full.data.rows.some((r) => r.elasticity !== null)).toBe(true)
    expect(lean.data).toEqual({
      ...full.data,
      rows: full.data.rows.map((r) => ({ ...r, elasticity: null, elasticityConfidence: null })),
    })
  })

  it("a miss reads no elasticity and no cost rows: the food cost is one grouped sum", async () => {
    vi.mocked(prisma.dailyCogsItem.findMany).mockClear()
    vi.mocked(prisma.menuItemElasticity.findMany).mockClear()
    await getMenuProfitSections({ range, storeId: null, accountId: ACCOUNT })
    expect(prisma.menuItemElasticity.findMany).not.toHaveBeenCalled()
    expect(prisma.dailyCogsItem.findMany).not.toHaveBeenCalled()
    const raw = vi.mocked(prisma.$queryRaw).mock.calls.at(-1)![0] as unknown as { values: unknown[] }
    expect(raw.values[1]).toBe(ACCOUNT)
    const counts: Record<string, number> = {}
    for (const c of calls) counts[`${c.model}.${c.op}`] = (counts[`${c.model}.${c.op}`] ?? 0) + 1
    expect(counts).toEqual({
      "store.findMany": expect.any(Number),
      "otterDailySummary.findMany": 1,
      // The food line's sum and the item fold's (`getItemEconomics`, a raw
      // numeric GROUP BY since 2026-12-11 — it was the second groupBy).
      "raw.$queryRaw": 2,
      "dailyCogsItem.groupBy": 1,
      "dailyCogsItem.aggregate": 1,
    })
  })
})
