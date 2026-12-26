// The food line has one source: `loadDailyFoodCost`, food cost per store-day
// summed in the database as exact decimals. The statement (`getAllStoresPnL`)
// and Menu profit (`getSalesAndCogsRow`) both read it, so:
// - their totals cannot depend on the order the rows come back in (they could
//   before: the rows were added in JS in `findMany` order),
// - the two pages cannot disagree,
// - and the rows it adds are exactly the rows the food line always added.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: "u1", accountId: "acct-A", role: "OWNER" } })),
}))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    otterDailySummary: { findMany: vi.fn() },
    dailyCogsItem: { findMany: vi.fn() },
    storeFixedExpense: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/cache/cached", async (orig) => ({
  ...(await orig<typeof import("@/lib/cache/cached")>()),
  cached: vi.fn(async (_k: string, _t: number, _tags: string[], fn: () => unknown) => fn()),
}))
vi.mock("@/lib/counter/commission", async (orig) => ({
  ...(await orig<typeof import("@/lib/counter/commission")>()),
  loadOrderFeeGroups: vi.fn(async () => []),
}))
vi.mock("@/lib/counter/labor-cost", async (orig) => ({
  ...(await orig<typeof import("@/lib/counter/labor-cost")>()),
  loadLaborCost: vi.fn(async () => ({ stores: {}, total: 0, missingStoreDays: 0 })),
}))

import { prisma } from "@/lib/prisma"
import { cached } from "@/lib/cache/cached"
import { COGS_CODE, buildPeriods, type Granularity, type Period } from "@/lib/pnl"
import {
  getAllStoresPnL,
  getSalesAndCogsRow,
  loadDailyFoodCost,
} from "@/app/actions/store/pnl-actions"
import { numericSum, runDailyFoodCostSql } from "../../../helpers/daily-food-cost-sql"

type Row = {
  storeId: string
  date: Date
  itemName: string
  category: string
  qtySold: number
  salesRevenue: number
  lineCost: number
  status: "COSTED" | "UNMAPPED" | "MISSING_COST"
  recipeId: string | null
  partialCost: boolean
}

const storeAccount = new Map([
  ["s1", "acct-A"],
  ["s2", "acct-A"],
  ["x9", "acct-B"],
])

const store = (id: string, name: string) => ({
  id,
  name,
  accountId: "acct-A",
  isActive: true,
  fixedMonthlyLabor: null,
  fixedMonthlyRent: null,
  fixedMonthlyTowels: null,
  fixedMonthlyCleaning: null,
  uberCommissionRate: 0.2,
  doordashCommissionRate: 0.2,
  employerPayrollTaxRate: 0,
})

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

const DAY = 86_400_000
const day0 = Date.UTC(2026, 9, 31) // Oct 31: one day before the range

/**
 * Two of acct-A's stores and one of acct-B's, Oct 31..Nov 15 (one day each
 * side of the range), several rows per store-day: costed, MISSING_COST,
 * UNMAPPED carrying a cost the food line must skip, and Packaging.
 * `cost` decides whether line costs are arbitrary floats or exact binary
 * fractions.
 */
function fixture(cost: (rand: () => number) => number): Row[] {
  const rand = mulberry32(20261211)
  const rows: Row[] = []
  for (let d = 0; d < 16; d++) {
    const date = new Date(day0 + d * DAY)
    for (const storeId of ["s1", "s2", "x9"]) {
      for (let k = 0; k < 9; k++) {
        const status: Row["status"] = k === 7 ? "UNMAPPED" : k === 6 ? "MISSING_COST" : "COSTED"
        rows.push({
          storeId,
          date,
          itemName: `Item ${k}`,
          category: k % 2 ? "Sides" : "Mains",
          qtySold: 1 + k,
          salesRevenue: 10 + k,
          lineCost: cost(rand),
          status,
          recipeId: status === "UNMAPPED" ? null : `r${k}`,
          partialCost: k === 3,
        })
      }
      rows.push({
        storeId,
        date,
        itemName: "Packaging - 9x6",
        category: "Packaging",
        qtySold: 40,
        salesRevenue: 0,
        lineCost: cost(rand),
        status: "COSTED",
        recipeId: null,
        partialCost: false,
      })
    }
  }
  return rows
}

const floats = fixture((rand) => rand() * 97.3 + rand() * 1e-7)
/** Every cost a multiple of 1/64 under 128: every partial sum is exact in a double. */
const exact = fixture((rand) => Math.floor(rand() * 8192) / 64)

const ymd = (d: Date) => d.toISOString().slice(0, 10)

/** What the old row read returned for a `where`: stores, account, days, not Packaging. */
function rowsFor(rows: Row[], where: Record<string, unknown>): Row[] {
  const ids = (where.storeId as { in: string[] }).in
  const acct = (where.store as { accountId: string }).accountId
  const date = where.date as { gte: Date; lte: Date }
  const notCat = (where.category as { not?: string } | undefined)?.not
  return rows.filter(
    (r) =>
      ids.includes(r.storeId) &&
      storeAccount.get(r.storeId) === acct &&
      ymd(r.date) >= ymd(date.gte) &&
      ymd(r.date) <= ymd(date.lte) &&
      r.category !== notCat,
  )
}

/**
 * The food line as `summarizeDailyCogs(...).cogsValues` computed it before
 * this change, verbatim in effect: period lookup (endDate inclusive, -1
 * skipped), UNMAPPED skipped, `+=` in row order from zero.
 */
function oldCogsValues(rows: Row[], periods: Period[]): number[] {
  const out = periods.map(() => 0)
  for (const r of rows) {
    const t = r.date.getTime()
    const idx = periods.findIndex((p) => t >= p.startDate.getTime() && t <= p.endDate.getTime())
    if (idx === -1) continue
    if (r.status === "UNMAPPED") continue
    out[idx] += r.lineCost
  }
  return out
}

let current: Row[] = floats

function serve(rows: Row[]) {
  current = rows
}

beforeEach(() => {
  vi.clearAllMocks()
  current = floats
  vi.mocked(prisma.store.findMany).mockResolvedValue([store("s1", "A"), store("s2", "B")] as never)
  vi.mocked(prisma.storeFixedExpense.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.otterDailySummary.findMany).mockResolvedValue(
    Array.from({ length: 14 }, (_, i) => new Date(day0 + (i + 1) * DAY)).flatMap((date) =>
      ["s1", "s2"].map((storeId) => ({
        storeId,
        date,
        platform: "ONLINE",
        paymentMethod: "CARD",
        fpGrossSales: 2345.67,
        tpGrossSales: 0,
        fpTaxCollected: 0,
        tpTaxCollected: 0,
        fpDiscounts: 0,
        tpDiscounts: 0,
        fpServiceCharges: 0,
        tpServiceCharges: 0,
        tpRefundsAdjustments: 0,
        tpOrderCount: 3,
      })),
    ) as never,
  )
  vi.mocked(prisma.dailyCogsItem.findMany).mockImplementation((async (args: { where: Record<string, unknown> }) =>
    rowsFor(current, args.where)) as never)
  vi.mocked(prisma.$queryRaw).mockImplementation((async (sql: never) =>
    runDailyFoodCostSql(sql, current, storeAccount)) as never)
})

const startDate = new Date("2026-11-01T00:00:00.000Z")
const endDate = new Date("2026-11-14T00:00:00.000Z")
const row = (rows: Array<{ code: string; values: number[] }>, code: string) =>
  rows.find((r) => r.code === code)?.values ?? []

async function statement(granularity: Granularity) {
  const res = await getAllStoresPnL({ startDate, endDate, granularity })
  if ("error" in res) throw new Error(res.error)
  return res
}

async function lean(storeId: string | null) {
  const res = await getSalesAndCogsRow({ startDate, endDate, storeId })
  if ("error" in res) throw new Error(res.error)
  return res
}

/** Every food-cost figure either page prints or builds from, for the rows being served. */
async function figures() {
  const out: Record<string, unknown> = {}
  for (const g of ["daily", "weekly", "monthly"] as const) {
    const st = await statement(g)
    out[`${g}.consolidated`] = row(st.consolidatedRows, COGS_CODE)
    out[`${g}.combined`] = st.combined.cogsValue
    out[`${g}.combinedPct`] = st.combined.cogsPct
    out[`${g}.perPeriod`] = st.perPeriod.map((p) => p.cogsValue)
    for (const s of st.perStore) {
      out[`${g}.${s.storeId}.row`] = row(s.rows, COGS_CODE)
      out[`${g}.${s.storeId}.value`] = s.cogsValue
      out[`${g}.${s.storeId}.perPeriod`] = s.perPeriod.map((p) => p.cogsValue)
    }
  }
  const sum = (xs: number[]) => xs.reduce((t, v) => t + v, 0)
  for (const id of [null, "s1", "s2"]) {
    const l = await lean(id)
    out[`menu.${id}.row`] = l.cogsRow
    // What Menu profit prints: the row's sum, flipped.
    out[`menu.${id}.foodCost`] = -sum(l.cogsRow)
  }
  return out
}

const SEEDS = [1, 2, 3, 4, 5, 6]

describe("food cost: one database sum behind both pages", () => {
  it("every figure is bit-identical however the rows are ordered", async () => {
    serve(floats)
    const base = await figures()
    for (const seed of SEEDS) {
      serve(shuffled(floats, seed))
      // toEqual compares numbers with Object.is: bit for bit, -0 included.
      expect(await figures()).toEqual(base)
    }
  })

  it("…which the old row-order arithmetic was not (so the test above is not vacuous)", () => {
    const periods = buildPeriods(startDate, endDate, "monthly")
    const where = {
      storeId: { in: ["s1", "s2"] },
      store: { accountId: "acct-A" },
      date: { gte: startDate, lte: endDate },
      category: { not: "Packaging" },
    }
    const totals = new Set(
      [floats, ...SEEDS.map((s) => shuffled(floats, s))].map((rows) => oldCogsValues(rowsFor(rows, where), periods)[0]),
    )
    expect(totals.size).toBeGreaterThan(1)
  })

  it("the statement and Menu profit read the same food line", async () => {
    for (const rows of [floats, shuffled(floats, 9)]) {
      serve(rows)
      const st = await statement("daily")
      expect((await lean(null)).cogsRow).toEqual(row(st.consolidatedRows, COGS_CODE))
      for (const s of st.perStore) expect((await lean(s.storeId)).cogsRow).toEqual(row(s.rows, COGS_CODE))
    }
  })

  it("adds exactly the rows the food line always added (exact fixture: old and new must be equal)", async () => {
    serve(shuffled(exact, 3))
    for (const g of ["daily", "weekly", "monthly"] as const) {
      const st = await statement(g)
      const periods = st.periods
      const want = (ids: string[]) =>
        oldCogsValues(
          rowsFor(current, {
            storeId: { in: ids },
            store: { accountId: "acct-A" },
            date: { gte: periods[0].startDate, lte: periods[periods.length - 1].endDate },
            category: { not: "Packaging" },
          }),
          periods,
        )
      for (const s of st.perStore) {
        expect(row(s.rows, COGS_CODE).map((v) => -v)).toEqual(want([s.storeId]))
        expect(s.cogsValue).toBe(want([s.storeId]).reduce((a, b) => a + b, 0))
      }
      expect(row(st.consolidatedRows, COGS_CODE).map((v) => -v)).toEqual(want(["s1", "s2"]))
      expect(st.combined.cogsValue).toBe(want(["s1", "s2"]).reduce((a, b) => a + b, 0))
    }
    // And the fixture does exercise every exclusion: the unfiltered total is different.
    const everything = current.reduce((t, r) => t + r.lineCost, 0)
    expect((await statement("monthly")).combined.cogsValue).not.toBe(everything)
  })

  it("leaves out another account's rows (the join on Store, by accountId)", async () => {
    serve(floats)
    // Even handed another account's store id, only acct-A's rows are summed.
    const got = await loadDailyFoodCost("acct-A", ["s1", "x9"], startDate, endDate)
    expect(got.length).toBeGreaterThan(0)
    expect(new Set(got.map((r) => r.storeId))).toEqual(new Set(["s1"]))
    const sql = vi.mocked(prisma.$queryRaw).mock.calls.at(-1)![0] as unknown as { sql: string; values: unknown[] }
    expect(sql.sql).toContain(`JOIN "Store" s ON s."id" = d."storeId"`)
    expect(sql.sql).toContain(`s."accountId" = `)
    expect(sql.values[1]).toBe("acct-A")
  })

  it("is one grouped query: the food-cost filter, by store-day, in a fixed order", async () => {
    await loadDailyFoodCost("acct-A", ["s2", "s1"], startDate, endDate)
    const sql = vi.mocked(prisma.$queryRaw).mock.calls.at(-1)![0] as unknown as { sql: string; values: unknown[] }
    expect(sql.sql).toContain(`SUM(d."lineCost"::numeric)::text`)
    expect(sql.sql).toContain(`d."status" <> 'UNMAPPED'`)
    expect(sql.sql).toContain(`d."category" <> `)
    expect(sql.sql).toContain(`GROUP BY d."storeId", d."date"`)
    expect(sql.sql).toContain(`ORDER BY d."storeId", d."date"`)
    expect(sql.values).toEqual([["s2", "s1"], "acct-A", "2026-11-01", "2026-11-14", "Packaging"])
  })

  it("a statement miss reads the rows once and the sums once; Menu profit reads only the sums", async () => {
    await statement("daily")
    expect(prisma.dailyCogsItem.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1)
    vi.mocked(prisma.dailyCogsItem.findMany).mockClear()
    vi.mocked(prisma.$queryRaw).mockClear()
    await lean(null)
    expect(prisma.dailyCogsItem.findMany).not.toHaveBeenCalled()
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1)
  })

  it("saves the statement under pnl11 (a pnl10 entry has no card fees or cancelled orders)", async () => {
    const keys: string[] = []
    vi.mocked(cached).mockImplementationOnce(async (key, _t, _tags, fn) => {
      keys.push(key)
      return fn()
    })
    await statement("daily")
    expect(keys[0].startsWith("pnl11:account:acct-A:")).toBe(true)
  })
})

describe("the Postgres stand-in", () => {
  it("adds as numeric does: float8 cast at 15 digits, then exact", () => {
    // Checked on the production server (PG 17): (0.1::float8 + 0.2::float8)::numeric = 0.3
    expect(numericSum([0.1, 0.2])).toBe("0.3")
    expect(numericSum([0.30000000000000004])).toBe("0.3")
    expect(Number(numericSum([1e-7, 123.456, -0.5]))).toBe(122.9560001)
    expect(Number(numericSum([1.5, 2.25]))).toBe(3.75)
  })
})
