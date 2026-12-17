// Inventory's home asks every store for its newest finished inventories (Not
// accounted for and each store's draft) and for its orders (each draft's
// flow, each Not accounted for flow, Bought vs sold): asked together in one
// render, each is one read for every store, and each caller still gets what
// its own read gave. Alone, and outside a render, the original queries run.
import { beforeEach, describe, expect, it, vi } from "vitest"

const render = vi.hoisted(() => {
  const stores: Array<Map<string, unknown>> = []
  return { on: false, stores, reset: () => stores.forEach((s) => s.clear()) }
})
vi.mock("react", async (orig) => {
  const actual = await orig<typeof import("react")>()
  return {
    ...actual,
    cache: <A extends unknown[], R>(fn: (...a: A) => R) => {
      const memo = new Map<string, unknown>()
      render.stores.push(memo)
      return (...a: A): R => {
        if (!render.on) return fn(...a)
        const key = JSON.stringify(a)
        if (!memo.has(key)) memo.set(key, fn(...a))
        return memo.get(key) as R
      }
    },
  }
})

type W = Record<string, unknown>
type Sql = { strings: string[]; values: unknown[]; sql?: string }
const raw: Sql[] = []
const findMany: W[] = []
const ts = (d: string) => new Date(`${d}T12:00:00.000Z`)

const counts = [
  { id: "a", storeId: "s1", countedAt: ts("2026-12-01") },
  { id: "b", storeId: "s1", countedAt: ts("2026-12-08") },
  { id: "c", storeId: "s1", countedAt: ts("2026-11-24") },
  { id: "d", storeId: "s2", countedAt: ts("2026-12-07") },
  { id: "e", storeId: "s3", countedAt: ts("2026-12-09") },
  { id: "f", storeId: "s3", countedAt: ts("2026-12-02") },
]
const newestTwo = (storeId: string) =>
  counts.filter((c) => c.storeId === storeId).sort((x, y) => y.countedAt.getTime() - x.countedAt.getTime()).slice(0, 2)

/** What the sold SQL would answer, per ask: rows tagged with the ask's stores and first bound. */
const soldRow = (storeId: string, mark: Date, k?: number) => ({
  ...(k === undefined ? {} : { k }),
  storeId,
  seg: 0n,
  canceled: false,
  name: `item@${mark.toISOString()}`,
  qty: 2,
})
const addOnRow = (storeId: string, mark: Date, k?: number) => ({
  ...(k === undefined ? {} : { k }),
  storeId,
  seg: 1,
  canceled: true,
  parentName: "Burger",
  skuId: null,
  name: `addon@${mark.toISOString()}`,
  subHeader: null,
  uses: 3,
})

const billReads: unknown[] = []
const billLines = Array.from({ length: 40 }, (_, i) => ({
  canonicalIngredientId: i % 3 === 0 ? "tomato" : "beef",
  quantity: i % 7 === 0 ? 0 : 1 + (i % 4),
  unit: "lb",
  extendedPrice: i % 5 === 0 ? 0 : 10 + i,
  unitPrice: 3,
  invoice: { id: `inv${i % 9}`, storeId: i % 2 ? "s1" : "s2", invoiceDate: new Date(Date.UTC(2026, 9, 1 + i * 2)), status: "APPROVED", vendorName: "Sysco" },
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockCount: {
      findMany: vi.fn(async (args: W) => {
        findMany.push(args)
        const where = args.where as { storeId: string }
        return newestTwo(where.storeId).map(({ id, countedAt }) => ({ id, countedAt }))
      }),
    },
    invoiceLineItem: {
      findMany: vi.fn(async (args: { where: { canonicalIngredientId: { in: string[] }; invoice: { accountId: string; invoiceDate: { gte: Date; lte?: Date; lt?: Date } } } }) => {
        billReads.push(args)
        const w = args.where
        const d = w.invoice.invoiceDate
        // A @db.Date column against a bound: Postgres compares the bound's UTC date.
        const day = (x: Date) => x.toISOString().slice(0, 10)
        return billLines.filter((l) => {
          const k = day(l.invoice.invoiceDate)
          return w.canonicalIngredientId.in.includes(l.canonicalIngredientId) && w.invoice.accountId === "a1" &&
            k >= day(d.gte) && (!d.lte || k <= day(d.lte)) && (!d.lt || k < day(d.lt))
        })
      }),
    },
    $queryRaw: vi.fn(async (q: Sql | TemplateStringsArray, ...vals: unknown[]) => {
      // Through Prisma's own `sql`, so nested fragments are flattened as the client does.
      const { Prisma } = await import("@/generated/prisma/client")
      const sql = (Array.isArray(q) ? Prisma.sql(q as TemplateStringsArray, ...vals) : q) as unknown as Sql & { sql: string }
      const text = sql.sql
      raw.push({ strings: sql.strings, values: sql.values, sql: text })
      if (text.includes('FROM "StockCount" c')) {
        const ids = (sql.values as unknown[]).filter((v): v is string => typeof v === "string" && v.startsWith("s"))
        return ids.flatMap((id) => newestTwo(id).map((c) => ({ id: c.id, storeId: c.storeId, countedAt: c.countedAt })))
      }
      const addOns = text.includes("OtterOrderSubItem")
      if (text.includes("VALUES")) {
        // One row per ask: k, its stores, its marks.
        const asks = (sql.values as unknown[]).reduce<Array<{ k: number; stores: string[]; first: Date }>>((acc, v) => {
          if (typeof v === "number") acc.push({ k: v, stores: [], first: new Date(0) })
          else if (Array.isArray(v)) acc.at(-1)!.stores = v as string[]
          else if (v instanceof Date && acc.at(-1)!.first.getTime() === 0) acc.at(-1)!.first = v
          return acc
        }, [])
        return asks.flatMap((a) => a.stores.map((s) => (addOns ? addOnRow(s, a.first, a.k) : soldRow(s, a.first, a.k))))
      }
      const stores = (sql.values as unknown[]).find((v) => Array.isArray(v)) as string[]
      const first = (sql.values as unknown[]).find((v) => v instanceof Date) as Date
      return stores.map((s) => (addOns ? addOnRow(s, first) : soldRow(s, first)))
    }),
  },
}))

import { newestFinishedCounts } from "@/lib/counter/adapters/inventory-home-counts"
import { loadBills, loadSoldRows } from "@/lib/counter/adapters/bought-vs-sold"

beforeEach(() => {
  billReads.length = 0
  raw.length = 0
  findMany.length = 0
  render.reset()
  render.on = false
})

describe("newestFinishedCounts", () => {
  it("one windowed read for every store of a render, each store its own newest two, newest first", async () => {
    const alone = await Promise.all(["s1", "s2", "s3"].map((s) => newestFinishedCounts("a1", s)))
    expect(findMany).toHaveLength(3)
    expect(findMany[0]).toEqual({
      where: { storeId: "s1", store: { accountId: "a1" }, status: "COMPLETED" },
      orderBy: { countedAt: "desc" },
      take: 2,
      select: { id: true, countedAt: true, completedAt: true, lines: { select: { updatedAt: true }, orderBy: { updatedAt: "desc" }, take: 1 } },
    })
    findMany.length = 0
    render.on = true
    const together = await Promise.all(["s1", "s2", "s3", "s1"].map((s) => newestFinishedCounts("a1", s)))
    expect(findMany).toHaveLength(0)
    expect(raw).toHaveLength(1)
    expect(raw[0]!.sql).toContain("ROW_NUMBER() OVER (PARTITION BY c.\"storeId\" ORDER BY c.\"countedAt\" DESC)")
    expect(raw[0]!.sql).toContain('s."accountId" = ?')
    expect(raw[0]!.values).toContain("a1")
    expect(together).toEqual([...alone, alone[0]])
    expect(together[0]).toEqual([{ id: "b", countedAt: ts("2026-12-08"), flowAt: ts("2026-12-08") }, { id: "a", countedAt: ts("2026-12-01"), flowAt: ts("2026-12-01") }])
    // Each count's last line, read in the same query: where a late one's stretch is cut.
    expect(raw[0]!.sql).toContain('MAX(l."updatedAt")')
  })

  it("a store asked alone in a render reads the one-store query", async () => {
    render.on = true
    await newestFinishedCounts("a1", "s2")
    expect(raw).toHaveLength(0)
    expect(findMany).toHaveLength(1)
  })
})

describe("loadSoldRows", () => {
  const m = (d: string) => new Date(`${d}T18:00:00.000Z`)
  const asks = [
    { accountId: "a1", storeIds: ["s1"], marks: [m("2026-12-01"), m("2026-12-08"), m("2026-12-11")] },
    { accountId: "a1", storeIds: ["s2"], marks: [m("2026-12-07"), m("2026-12-11")] },
    { accountId: "a1", storeIds: ["s1"], marks: [m("2026-11-24"), m("2026-12-01")] },
    { accountId: "a1", storeIds: ["s1", "s2", "s3"], marks: [m("2026-11-10"), m("2026-11-17"), m("2026-11-24"), m("2026-12-11")] },
  ]

  it("every call of a render shares one pair of reads, and gets the rows its own pair gave", async () => {
    const alone = await Promise.all(asks.map((a) => loadSoldRows(a)))
    expect(raw).toHaveLength(asks.length * 2)
    expect(raw.every((r) => !r.sql!.includes("VALUES"))).toBe(true)
    raw.length = 0
    render.on = true
    const together = await Promise.all(asks.map((a) => loadSoldRows(a)))
    expect(raw).toHaveLength(2)
    for (const r of raw) {
      expect(r.sql).toContain("VALUES")
      expect(r.sql).toContain("LATERAL")
      expect(r.values).toContain("a1")
    }
    expect(together).toEqual(alone)
    // No `k` rides along, and the fields come in the one-call order.
    expect(JSON.stringify(together)).toBe(JSON.stringify(alone))
    expect(together[1]!.items).toEqual([{ storeId: "s2", seg: 0, canceled: false, name: expect.any(String), qty: 2 }])
  })

  it("a call alone in a render reads the pair it always did", async () => {
    render.on = true
    await loadSoldRows(asks[0]!)
    expect(raw).toHaveLength(2)
    expect(raw.every((r) => !r.sql!.includes("VALUES"))).toBe(true)
  })
})

describe("loadBills", () => {
  const items = [
    { ingredientId: "tomato", unit: "lb" },
    { ingredientId: "beef", unit: "lb" },
  ] as unknown as Parameters<typeof loadBills>[0]["items"]
  const packs = new Map() as Parameters<typeof loadBills>[0]["packs"]
  // Each flow's start (month-floored) and Bought vs sold's (a week start on
  // the restaurant's clock, not a UTC midnight), all open-ended; one bounded.
  const asks = [
    { from: new Date("2026-11-01T00:00:00Z"), to: null },
    { from: new Date("2026-10-01T00:00:00Z"), to: null },
    { from: new Date("2026-10-13T07:00:00Z"), to: null },
    { from: new Date("2026-10-20T19:30:00Z"), to: new Date("2026-11-17T08:00:00Z") },
  ]

  it("every call of a render reads the lines once, from the earliest day, and gets its own days back", async () => {
    const alone = await Promise.all(asks.map((a) => loadBills({ accountId: "a1", items, packs, ...a })))
    expect(billReads).toHaveLength(asks.length)
    billReads.length = 0
    render.on = true
    const together = await Promise.all(asks.map((a) => loadBills({ accountId: "a1", items, packs, ...a })))
    expect(billReads).toHaveLength(1)
    expect(together).toEqual(alone)
    expect(alone[2]!.every((b) => b.day >= "2026-10-13")).toBe(true)
    expect(alone[2]!.some((b) => b.day === "2026-10-13")).toBe(true)
    expect(alone[3]!.every((b) => b.day >= "2026-10-20" && b.day < "2026-11-17")).toBe(true)
  })
})
