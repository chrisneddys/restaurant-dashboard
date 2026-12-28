// The invoice side of the exact sums: `InvoiceLineItem.extendedPrice` (float8)
// added as exact numeric, in a stated order, converted once, in
//
//   loadUsage's purchased — total, per ingredient, per day
//   (adapters/product-usage.ts),
//   getPackagingCostData's purchased cost per container group (packaging-costs.ts).
//
// For each: the order the fake database (or `findMany`) returns the lines
// changes no output bit; on amounts a double holds exactly, every figure is
// the old row-by-row sum over the same lines (each module's own row rule).
//
// The fake database is `tests/helpers/purchase-numeric-sql.ts`.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: vi.fn(),
    canonicalIngredient: { findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    otterOrder: { groupBy: vi.fn(), findMany: vi.fn() },
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn(), getAccountStoreRows: vi.fn() }))
vi.mock("@/lib/recipe-cost", () => ({ batchRecipeCosts: vi.fn(async () => new Map()) }))
// No add-ons here: what they use has its own test (product-usage-add-ons).
vi.mock("@/lib/canonical-cost-batch", () => ({ batchCanonicalCosts: vi.fn(async () => new Map()) }))
vi.mock("@/lib/counter/adapters/bought-vs-sold", () => ({
  loadUseInputs: vi.fn(async () => ({ items: [], boughtAs: new Map(), book: {}, itemRecipe: () => undefined, addOnRecipe: () => undefined })),
  loadAddOnRows: vi.fn(async () => []),
}))

import { prisma } from "@/lib/prisma"
import { getAccountStoreRows, getScopedStores } from "@/lib/account-stores"
import { loadUsage } from "@/lib/counter/adapters/product-usage"
import { float8NumericText, getPackagingCostData } from "@/lib/packaging-costs"
import { DecimalSum } from "@/lib/exact-sum"
import { answerPurchaseNumericSql, type PurchaseLine } from "../../helpers/purchase-numeric-sql"
import { numericSum } from "../../helpers/daily-food-cost-sql"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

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
const ymd = (d: Date) => d.toISOString().slice(0, 10)

/**
 * Lines on Oct 1..Nov 20: account A's two stores, unassigned invoices,
 * another account's store, a REJECTED status, unmatched lines, returns
 * (negative amounts) and several lines per ingredient per day.
 */
function fixture(money: (rand: () => number) => number): PurchaseLine[] {
  const rand = mulberry32(20261212)
  const lines: PurchaseLine[] = []
  for (let d = 0; d < 51; d++) {
    const invoiceDate = new Date(Date.UTC(2026, 9, 1) + d * DAY)
    for (const [accountId, storeId] of [["acct-A", "s1"], ["acct-A", "s2"], ["acct-A", null], ["acct-B", "x9"]] as const) {
      const n = 2 + Math.floor(rand() * 4)
      for (let i = 0; i < n; i++) {
        const r = rand()
        lines.push({
          accountId,
          storeId,
          invoiceDate,
          status: r < 0.1 ? "REJECTED" : r < 0.5 ? "MATCHED" : "PENDING",
          canonicalIngredientId: rand() < 0.1 ? null : ["ci_a", "ci_b", "ci_c", "ci_d"][Math.floor(rand() * 4)],
          extendedPrice: (rand() < 0.08 ? -1 : 1) * money(rand) * 80,
        })
      }
    }
  }
  return lines
}

const FLOATS = fixture((rand) => rand() + rand() * 1e-7)
/** Every amount a multiple of 1/64: every sum of them is exact in a double. */
const EXACT = fixture((rand) => Math.floor(rand() * 4096) / 64)

let current: PurchaseLine[] = []

/** Bit-exact text of a result: JSON keeps every double's shortest round trip. */
const bits = (v: unknown) => JSON.stringify(v)
const total = (ls: PurchaseLine[]) => ls.reduce((t, l) => t + l.extendedPrice, 0)
const purchase = (l: PurchaseLine) => l.canonicalIngredientId !== null && l.status !== "REJECTED"

beforeEach(() => {
  vi.clearAllMocks()
  asMock(prisma.$queryRaw).mockImplementation(async (...args: unknown[]) => answerPurchaseNumericSql(args, current) ?? [])
  asMock(getScopedStores).mockResolvedValue([{ id: "s1" }, { id: "s2" }])
})

const SEEDS = [1, 2, 3, 4, 5]

/* ── float8NumericText ─────────────────────────────────────────────────── */

describe("float8NumericText", () => {
  it("writes a double as Postgres's float8::numeric would hold it, with no exponent", () => {
    expect(float8NumericText(12.5)).toBe("12.5000000000000")
    expect(float8NumericText(0.1)).toBe("0.100000000000000")
    // 0.1 + 0.2 is 0.30000000000000004 as a double; 15 digits hold 0.3.
    expect(float8NumericText(0.1 + 0.2)).toBe("0.300000000000000")
    expect(float8NumericText(-1.5e-7)).toBe("-0.000000150000000000000")
    expect(float8NumericText(1.25e21)).toBe("1250000000000000000000")
    expect(float8NumericText(-0)).toBe("0.00000000000000")
    expect(float8NumericText(Number.NaN)).toBe("NaN")
  })

  it("adds to the fake Postgres's exact numeric sum", () => {
    const vs = FLOATS.slice(0, 400).map((l) => l.extendedPrice)
    const s = new DecimalSum()
    for (const v of vs) s.add(float8NumericText(v))
    expect(s.toNumber()).toBe(Number(numericSum(vs)))
  })
})

/* ── loadUsage: purchased ──────────────────────────────────────────────── */

describe("loadUsage · purchased", () => {
  beforeEach(() => {
    asMock(prisma.canonicalIngredient.findMany).mockResolvedValue([])
  })
  const load = (storeId: string | null) =>
    loadUsage({ accountId: "acct-A", storeId, range: { start: new Date(2026, 10, 1), end: new Date(2026, 10, 14) } })

  it("the line order changes no output bit", async () => {
    for (const storeId of [null, "s1"]) {
      if (storeId) asMock(getScopedStores).mockResolvedValue([{ id: "s1" }])
      const outs = new Set<string>()
      for (const seed of SEEDS) {
        current = shuffled(FLOATS, seed)
        const d = await load(storeId)
        outs.add(bits({ purchased: d.purchased, rows: d.rows, series: d.series }))
      }
      expect(outs.size).toBe(1)
    }
  })

  it("on exact values, every purchased figure is the old sum (all stores: the account's stores and unassigned invoices)", async () => {
    current = shuffled(EXACT, 9)
    const d = await load(null)
    const inRange = (l: PurchaseLine) => ymd(l.invoiceDate!) >= "2026-11-01" && ymd(l.invoiceDate!) <= "2026-11-14"
    const kept = EXACT.filter(
      (l) => l.accountId === "acct-A" && (l.storeId === null || ["s1", "s2"].includes(l.storeId)) && purchase(l) && inRange(l),
    )
    expect(d.purchased).toBe(total(kept))
    for (const cid of ["ci_a", "ci_b", "ci_c", "ci_d"]) {
      expect(d.rows.find((r) => r.id === cid)!.purchased).toBe(total(kept.filter((l) => l.canonicalIngredientId === cid)))
    }
    expect(d.series).toHaveLength(14)
    for (const s of d.series) {
      expect(s.purchased).toBe(total(kept.filter((l) => ymd(l.invoiceDate!) === s.day)))
    }
  })
})

/* ── getPackagingCostData: purchased cost ──────────────────────────────── */

const CONTAINERS = [
  "container foam 6x6x3 medium hinged square",
  "container foam 6x6x3 medium white bagged",
  "container foam hinged white 9x6.5x2.5",
  "container foam 1-compartment bagged",
]

function invoiceLines(money: (rand: () => number) => number) {
  const rand = mulberry32(77)
  return Array.from({ length: 240 }, (_, i) => ({
    quantity: 1 + (i % 3),
    unit: "CS",
    packSize: null,
    unitSize: null,
    unitSizeUom: null,
    extendedPrice: (rand() < 0.08 ? -1 : 1) * money(rand) * 60,
    canonicalIngredient: { name: CONTAINERS[i % CONTAINERS.length] },
  }))
}
const LINE_FLOATS = invoiceLines((rand) => rand() + rand() * 1e-7)
const LINE_EXACT = invoiceLines((rand) => Math.floor(rand() * 4096) / 64)

describe("getPackagingCostData · purchased cost", () => {
  beforeEach(() => {
    current = []
    asMock(getAccountStoreRows).mockResolvedValue([{ id: "s1", name: "Hollywood" }])
    asMock(prisma.otterOrder.groupBy).mockResolvedValue([])
    asMock(prisma.otterOrder.findMany).mockResolvedValue([])
  })
  const load = () => getPackagingCostData({ accountId: "acct-A", startDate: "2026-11-01", endDate: "2026-11-14" })

  it("the line order changes no output bit", async () => {
    const outs = new Set<string>()
    for (const seed of SEEDS) {
      asMock(prisma.invoiceLineItem.findMany).mockResolvedValue(shuffled(LINE_FLOATS, seed))
      outs.add(bits((await load())!.validation))
    }
    expect(outs.size).toBe(1)
  })

  it("on exact values, each group's purchased cost is the old sum", async () => {
    asMock(prisma.invoiceLineItem.findMany).mockResolvedValue(shuffled(LINE_EXACT, 9))
    const d = (await load())!
    const groupOf = { medium_6x6: CONTAINERS.slice(0, 2), large_9x6: [CONTAINERS[2]], one_compartment: [CONTAINERS[3]] }
    for (const v of d.validation) {
      const mine = LINE_EXACT.filter((l) => groupOf[v.group].includes(l.canonicalIngredient.name))
      expect(v.purchasedCost).toBe(mine.reduce((t, l) => t + l.extendedPrice, 0))
    }
  })
})
