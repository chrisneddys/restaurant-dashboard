// The Food cost page and the assistant print the statement's food cost.
//
// The statement's food line is `loadDailyFoodCost` (food cost per store-day
// summed in the database as exact decimals). The Food cost page used to add
// every row's `lineCost` itself in `findMany` order, UNMAPPED rows included,
// with no account join; the assistant did the same over COSTED rows only. Now:
// - the page's total IS the daily statement's `cogsValue`, and its days ARE
//   the statement's COGS row;
// - the assistant buckets the same sums with the statement's own arithmetic,
//   so its per-store and combined food cost equal the statement's at the same
//   granularity, MISSING_COST included;
// - the page's category split is a numeric sum per category under the same
//   row rule (no UNMAPPED dollars, no Packaging, the account's stores only);
// - and none of it depends on the order the rows come back in.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(async () => ({ user: { id: "u1", accountId: "acct-A", role: "OWNER" } })),
}))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    otterDailySummary: { findMany: vi.fn() },
    dailyCogsItem: { findMany: vi.fn(), groupBy: vi.fn() },
    storeFixedExpense: { findMany: vi.fn() },
    invoice: { aggregate: vi.fn(), findFirst: vi.fn() },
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
vi.mock("@/app/actions/store/crud-actions", () => ({
  getStores: vi.fn(async () => [
    { id: "s1", name: "A", lifecycleStage: "open" },
    { id: "s2", name: "B", lifecycleStage: "open" },
  ]),
}))
vi.mock("@/lib/counter/price-move", async (orig) => ({
  ...(await orig<typeof import("@/lib/counter/price-move")>()),
  loadPriceMoves: vi.fn(async () => ({ moves: new Map() })),
}))
vi.mock("@/lib/counter/logged-waste", () => ({
  loadLoggedAdjustments: vi.fn(async () => ({
    dollars: { waste: 0, shrink: 0, return: 0, other: 0 },
    qty: { waste: 0, shrink: 0, return: 0, other: 0 },
    entries: { waste: 0, shrink: 0, return: 0, other: 0 },
  })),
}))
// Items are `getItemEconomics`' (its own tests); one item so the page has rows.
vi.mock("@/lib/counter/item-economics", async (orig) => ({
  ...(await orig<typeof import("@/lib/counter/item-economics")>()),
  getItemEconomics: vi.fn(async () => ({
    items: new Map([
      ["Item 0", { itemName: "Item 0", units: 3, costed: { units: 3, revenue: 30, collected: 30, cost: 9 } }],
    ]),
    menu: {},
    packagingCost: 0,
    discounts: new Map(),
  })),
}))
// The plain section's input is the page's window: read `cost` off it as is.
vi.mock("@/lib/counter/cogs-plain", () => ({ buildCogsPlain: vi.fn((o: unknown) => o) }))
vi.mock("@/lib/chat/owner-scope", () => ({ assertOwnerOwnsStores: vi.fn(async () => ["s1", "s2"]) }))

import { prisma } from "@/lib/prisma"
import { COGS_CODE, type Granularity } from "@/lib/pnl"
import { getAllStoresPnL } from "@/app/actions/store/pnl-actions"
import { loadCogs } from "@/lib/counter/cogs"
import { getCogsSectionPromises, getStoreCogsSectionPromises } from "@/lib/counter/adapters/cogs"
import { toQueryBounds } from "@/lib/counter/date-range"
import { hasData } from "@/lib/counter/section-data"
import { getPnlSummary } from "@/lib/chat/tools/pnl"
import type { ChatToolContext } from "@/lib/chat/tools/types"
import { numericSum, runDailyFoodCostSql } from "../../helpers/daily-food-cost-sql"
import { runCogsCategoriesSql } from "../../helpers/cogs-categories-sql"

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
  costSource: string | null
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
  targetCogsPct: 30,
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
 * Two of acct-A's stores and one of acct-B's, Oct 31..Nov 15: costed rows,
 * a MISSING_COST row with a partial cost, an UNMAPPED row CARRYING a cost (the
 * statement skips it, the old page added it), and Packaging.
 */
const ROWS: Row[] = (() => {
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
          lineCost: rand() * 97.3 + rand() * 1e-7,
          status,
          recipeId: status === "UNMAPPED" ? null : `r${k}`,
          partialCost: k === 3,
          costSource: status === "COSTED" ? "invoice" : null,
        })
      }
      rows.push({
        storeId,
        date,
        itemName: "Packaging - 9x6",
        category: "Packaging",
        qtySold: 40,
        salesRevenue: 0,
        lineCost: rand() * 5,
        status: "COSTED",
        recipeId: null,
        partialCost: false,
        costSource: null,
      })
    }
  }
  return rows
})()

let current: Row[] = ROWS
const ymd = (d: Date) => d.toISOString().slice(0, 10)

beforeEach(() => {
  vi.clearAllMocks()
  current = ROWS
  vi.mocked(prisma.store.findMany).mockResolvedValue([store("s1", "A"), store("s2", "B")] as never)
  vi.mocked(prisma.storeFixedExpense.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.invoice.aggregate).mockResolvedValue({ _count: { _all: 0 }, _sum: { totalAmount: null } } as never)
  vi.mocked(prisma.invoice.findFirst).mockResolvedValue(null as never)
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
        fpOrderCount: 1,
        tpOrderCount: 3,
      })),
    ) as never,
  )
  // The statement's row read (gap lists, counts): stores, account, days, not Packaging.
  vi.mocked(prisma.dailyCogsItem.findMany).mockImplementation((async (args: { where: Record<string, unknown> }) => {
    const w = args.where
    const ids = (w.storeId as { in: string[] }).in
    const acct = (w.store as { accountId: string }).accountId
    const date = w.date as { gte: Date; lte: Date }
    return current.filter(
      (r) =>
        ids.includes(r.storeId) &&
        storeAccount.get(r.storeId) === acct &&
        ymd(r.date) >= ymd(date.gte) &&
        ymd(r.date) <= ymd(date.lte) &&
        r.category !== "Packaging",
    )
  }) as never)
  // The assistant's store-days with rows.
  vi.mocked(prisma.dailyCogsItem.groupBy).mockImplementation((async (args: { where: Record<string, unknown> }) => {
    const w = args.where
    const ids = (w.storeId as { in: string[] }).in
    const acct = (w.store as { accountId: string }).accountId
    const date = w.date as { gte: Date; lte: Date }
    const seen = new Map<string, { storeId: string; date: Date }>()
    for (const r of current) {
      if (!ids.includes(r.storeId) || storeAccount.get(r.storeId) !== acct) continue
      if (r.date < date.gte || r.date > date.lte || r.category === "Packaging") continue
      seen.set(`${r.storeId}|${ymd(r.date)}`, { storeId: r.storeId, date: r.date })
    }
    return [...seen.values()]
  }) as never)
  vi.mocked(prisma.$queryRaw).mockImplementation((async (sql: never) =>
    // Categories first: the food-cost stand-in answers any "DailyCogsItem" read.
    runCogsCategoriesSql(sql, current, storeAccount) ??
    runDailyFoodCostSql(sql, current, storeAccount) ??
    []) as never)
})

const range = { start: new Date(2026, 10, 1), end: new Date(2026, 10, 14) }
const bounds = toQueryBounds(range)

async function statement(granularity: Granularity, b = bounds) {
  const res = await getAllStoresPnL({ ...b, granularity })
  if ("error" in res) throw new Error(res.error)
  return res
}

async function pageCost(storeId: string | null): Promise<number> {
  const input = { range, storeId, accountId: "acct-A" }
  const plain = await (storeId === null
    ? getCogsSectionPromises(input).plain
    : getStoreCogsSectionPromises(input).plain)
  if (!hasData(plain)) throw new Error(`plain: ${JSON.stringify(plain)}`)
  return (plain.data as unknown as { cost: number }).cost
}

async function chat(granularity: Granularity) {
  const ctx = { ownerId: "u1", accountId: "acct-A", prisma } as unknown as ChatToolContext
  return getPnlSummary.execute(
    { dateRange: { from: "2026-11-01", to: "2026-11-14" }, granularity, comparePrevious: false },
    ctx,
  )
}

const chatBounds = { startDate: new Date("2026-11-01T00:00:00Z"), endDate: new Date("2026-11-14T00:00:00Z") }
const SEEDS = [1, 2, 3, 4, 5]

describe("the Food cost page prints the statement's food cost", () => {
  it("its total is the daily statement's cogsValue, bit for bit, for every scope and row order", async () => {
    for (const rows of [ROWS, ...SEEDS.map((s) => shuffled(ROWS, s))]) {
      current = rows
      const st = await statement("daily")
      expect(await pageCost(null)).toBe(st.combined.cogsValue)
      for (const s of st.perStore) expect(await pageCost(s.storeId)).toBe(s.cogsValue)
    }
  })

  it("leaves out UNMAPPED cost, Packaging and another account's rows (the old page added the first)", async () => {
    const st = await statement("daily")
    const inRange = ROWS.filter((r) => ymd(r.date) >= "2026-11-01" && ymd(r.date) <= "2026-11-14")
    const old = inRange
      .filter((r) => (r.storeId === "s1" || r.storeId === "s2") && r.category !== "Packaging")
      .reduce((t, r) => t + r.lineCost, 0)
    expect(Math.abs(old - st.combined.cogsValue)).toBeGreaterThan(1)
    const exact = Number(
      numericSum(
        inRange
          .filter((r) => storeAccount.get(r.storeId) === "acct-A" && r.category !== "Packaging" && r.status !== "UNMAPPED")
          .map((r) => r.lineCost),
      ),
    )
    expect(await pageCost(null)).toBeCloseTo(exact, 6)
  })

  it("its categories are numeric sums under the same rule, the same whatever the row order", async () => {
    const window = async () =>
      (await loadCogs({ range, storeId: null, accountId: "acct-A", sales: 1, cost: 0 })).window
    const base = await window()
    for (const seed of SEEDS) {
      current = shuffled(ROWS, seed)
      expect(await window()).toEqual(base)
    }
    const inRange = ROWS.filter(
      (r) =>
        ymd(r.date) >= "2026-11-01" &&
        ymd(r.date) <= "2026-11-14" &&
        storeAccount.get(r.storeId) === "acct-A",
    )
    for (const c of base.categories) {
      expect(c.cost).toBe(
        Number(numericSum(inRange.filter((r) => r.category === c.category && r.status !== "UNMAPPED").map((r) => r.lineCost))),
      )
    }
    expect(base.categories.map((c) => c.category).sort()).toEqual(["Mains", "Sides"])
    // UNMAPPED and partial rows are still counted as lines.
    expect(base.unmappedLines).toBe(inRange.filter((r) => r.status === "UNMAPPED").length)
    expect(base.partialLines).toBe(inRange.filter((r) => r.partialCost).length)
    // One query for the categories, joined to the account.
    const sql = vi.mocked(prisma.$queryRaw).mock.calls.map((c) => c[0] as unknown as { sql: string; values: unknown[] })
      .find((q) => q.sql.includes(`GROUP BY d."category"`))!
    expect(sql.sql).toContain(`JOIN "Store" s ON s."id" = d."storeId"`)
    expect(sql.sql).toContain(`FILTER (WHERE d."status" <> 'UNMAPPED')`)
    expect(sql.values).toEqual([["s1", "s2"], "acct-A", "2026-11-01", "2026-11-14", "Packaging"])
  })
})

describe("the assistant's P&L prints the statement's food cost", () => {
  it("per store, combined and per period, at every granularity and row order", async () => {
    for (const rows of [ROWS, ...SEEDS.map((s) => shuffled(ROWS, s))]) {
      current = rows
      for (const g of ["daily", "weekly", "monthly"] as const) {
        const st = await statement(g, chatBounds)
        const res = await chat(g)
        expect(res.totals.cogsDollars).toBe(st.combined.cogsValue)
        expect(res.rows.find((r) => r.code === COGS_CODE)!.values).toEqual(
          st.consolidatedRows.find((r) => r.code === COGS_CODE)!.values,
        )
        for (const s of st.perStore) {
          expect(res.perStore!.find((p) => p.storeId === s.storeId)!.totals.cogsDollars).toBe(s.cogsValue)
        }
      }
    }
  })

  it("counts MISSING_COST rows, as the statement does (it used to count COSTED only)", async () => {
    const res = await chat("daily")
    const inRange = ROWS.filter(
      (r) =>
        ymd(r.date) >= "2026-11-01" &&
        ymd(r.date) <= "2026-11-14" &&
        storeAccount.get(r.storeId) === "acct-A" &&
        r.category !== "Packaging",
    )
    const costedOnly = inRange.filter((r) => r.status === "COSTED").reduce((t, r) => t + r.lineCost, 0)
    const missing = inRange.filter((r) => r.status === "MISSING_COST").reduce((t, r) => t + r.lineCost, 0)
    expect(res.totals.cogsDollars).toBeCloseTo(costedOnly + missing, 6)
    expect(res.totals.cogsDollars - costedOnly).toBeGreaterThan(1)
  })

  it("filters every row read by the account", async () => {
    await chat("daily")
    const groupBy = vi.mocked(prisma.dailyCogsItem.groupBy).mock.calls[0][0] as unknown as { where: Record<string, unknown> }
    expect(groupBy.where.store).toEqual({ accountId: "acct-A" })
    const summaries = vi.mocked(prisma.otterDailySummary.findMany).mock.calls.at(-1)![0] as unknown as { where: Record<string, unknown> }
    expect(summaries.where.store).toEqual({ accountId: "acct-A" })
    const sums = vi.mocked(prisma.$queryRaw).mock.calls.map((c) => c[0] as unknown as { sql: string; values: unknown[] })
      .find((q) => q.sql.includes(`SUM(d."lineCost"::numeric)::text AS "cost"`))!
    expect(sums.values[1]).toBe("acct-A")
  })
})
