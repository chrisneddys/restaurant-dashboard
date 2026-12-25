// One read per table for every store in a render (Inventory's home drafts,
// Decisions' run-out): the contexts, forecasts and vendors built together
// must deep-equal the ones each store built alone, with fewer queries.
import { beforeEach, describe, expect, it, vi } from "vitest"

// A render's `cache`: memoized per arguments while `render.on`, a plain call
// otherwise (as outside a request). `render.reset()` starts a new request.
const render = vi.hoisted(() => {
  const stores: Array<Map<string, unknown>> = []
  return {
    on: false,
    stores,
    reset() {
      for (const s of stores) s.clear()
    },
  }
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

const db = vi.hoisted(() => ({
  calls: [] as string[],
  raw: [] as string[],
}))

type W = Record<string, unknown>
const at = (d: string) => new Date(`${d}T00:00:00.000Z`)
const ts = (d: string, h = 9) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00.000Z`)

// ── An in-memory copy of the rows these loaders read ────────────────────────
const S = ["s1", "s2", "s3"]
const mappings = S.flatMap((s, i) => [
  { storeId: s, otterItemName: "Burger", recipeId: "r-burger" },
  { storeId: s, otterItemName: i === 1 ? "Fries L" : "Fries", recipeId: "r-fries" },
])
const counts = [
  { id: "c1", storeId: "s1", status: "COMPLETED", countedAt: ts("2026-11-10") },
  { id: "c2", storeId: "s1", status: "COMPLETED", countedAt: ts("2026-11-17") },
  { id: "c3", storeId: "s2", status: "COMPLETED", countedAt: ts("2026-11-03") },
  { id: "c4", storeId: "s2", status: "IN_PROGRESS", countedAt: ts("2026-11-19") },
  { id: "c5", storeId: "s3", status: "COMPLETED", countedAt: ts("2026-11-18") },
]
const lines = [
  { stockCountId: "c1", canonicalIngredientId: "beef", qtyInRecipeUnit: 40, nativeUnit: null },
  { stockCountId: "c1", canonicalIngredientId: "bun", qtyInRecipeUnit: 90, nativeUnit: "partial" },
  { stockCountId: "c2", canonicalIngredientId: "beef", qtyInRecipeUnit: 31.5, nativeUnit: "lb" },
  { stockCountId: "c2", canonicalIngredientId: "potato", qtyInRecipeUnit: 12.25, nativeUnit: null },
  { stockCountId: "c3", canonicalIngredientId: "beef", qtyInRecipeUnit: 22, nativeUnit: null },
  { stockCountId: "c4", canonicalIngredientId: "beef", qtyInRecipeUnit: 5, nativeUnit: null },
  { stockCountId: "c5", canonicalIngredientId: "bun", qtyInRecipeUnit: 60, nativeUnit: null },
]
const invoices = [
  { id: "i1", storeId: "s1", invoiceDate: ts("2026-11-12"), vendorName: "Sysco", accountId: "a1" },
  { id: "i2", storeId: "s1", invoiceDate: null, vendorName: "Restaurant Depot", accountId: "a1" },
  { id: "i3", storeId: "s2", invoiceDate: ts("2026-11-05"), vendorName: "US Foods", accountId: "a1" },
  { id: "i4", storeId: "s3", invoiceDate: ts("2026-11-19"), vendorName: "Sysco", accountId: "a1" },
]
const invoiceLines = [
  { invoiceId: "i1", canonicalIngredientId: "beef", quantity: 10, unit: "lb" },
  { invoiceId: "i1", canonicalIngredientId: null, quantity: 1, unit: "ea" },
  { invoiceId: "i2", canonicalIngredientId: "beef", quantity: 5, unit: "lb" },
  { invoiceId: "i3", canonicalIngredientId: "potato", quantity: 50, unit: "lb" },
  { invoiceId: "i4", canonicalIngredientId: "bun", quantity: 3, unit: "case" },
]
const adjustments = [
  { storeId: "s1", canonicalIngredientId: "beef", reason: "WASTE", qty: 1.5, occurredAt: ts("2026-11-14", 15) },
  { storeId: "s2", canonicalIngredientId: "potato", reason: "THEFT", qty: 2, occurredAt: ts("2026-11-06") },
  { storeId: "s3", canonicalIngredientId: "bun", reason: "WASTE", qty: 4, occurredAt: ts("2026-11-21") },
]
const sales = S.flatMap((s, si) =>
  ["2026-10-01", "2026-10-28", "2026-11-04", "2026-11-09", "2026-11-12", "2026-11-17", "2026-11-18", "2026-11-19", "2026-11-20", "2026-11-21"].flatMap(
    (d, di) => [
      { storeId: s, date: at(d), itemName: "Burger", fpQuantitySold: 3 + di + si, tpQuantitySold: di % 3 },
      { storeId: s, date: at(d), itemName: si === 1 ? "Fries L" : "Fries", fpQuantitySold: 7 + si, tpQuantitySold: 1 },
    ],
  ),
)
const forecastMenu = S.flatMap((s, si) =>
  ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23"].flatMap((d, di) => [
    { storeId: s, otterItemSkuId: "Burger", forecastDate: at(d), predictedQty: 10 + di + si, generatedAt: ts("2026-11-19", 2) },
    { storeId: s, otterItemSkuId: "Burger", forecastDate: at(d), predictedQty: 99, generatedAt: ts("2026-11-18", 2) },
    { storeId: s, otterItemSkuId: "Unmapped", forecastDate: at(d), predictedQty: 1, generatedAt: ts("2026-11-19", 2) },
  ]),
)
const ingredients = [
  { id: "beef", accountId: "a1", recipeUnit: "oz" },
  { id: "bun", accountId: "a1", recipeUnit: "ea" },
  { id: "potato", accountId: "a1", recipeUnit: "oz" },
  { id: "other", accountId: "a2", recipeUnit: "ea" },
]

/** Every store here is account a1's. */
const accountOf = (storeId: string | null) => (storeId && S.includes(storeId) ? "a1" : null)
/** A `store: { accountId }` filter, when the query carries one, must match the store's account. */
const accountMatch = (where: W | undefined, storeId: string | null) => {
  const st = where?.store as { accountId?: string } | undefined
  return !st?.accountId || st.accountId === accountOf(storeId)
}
const storeMatch = (want: unknown, id: string | null) =>
  typeof want === "string" ? want === id : (want as { in: string[] }).in.includes(id as string)
const dateMatch = (want: W | undefined, d: Date) => {
  if (!want) return true
  const t = d.getTime()
  if (want.gt && !(t > (want.gt as Date).getTime())) return false
  if (want.gte && !(t >= (want.gte as Date).getTime())) return false
  if (want.lt && !(t < (want.lt as Date).getTime())) return false
  if (want.lte && !(t <= (want.lte as Date).getTime())) return false
  return true
}
/** `select` projection, recursive for relation selects. */
function pick(row: W, select: W): W {
  const out: W = {}
  for (const [k, v] of Object.entries(select)) {
    if (v === true) out[k] = row[k]
    else out[k] = pick(row[k] as W, (v as { select: W }).select)
  }
  return out
}
const log = (name: string) => db.calls.push(name)

vi.mock("@/lib/prisma", () => ({
  prisma: {
    recipe: {
      findMany: vi.fn(async () => {
        log("Recipe.findMany")
        return [
          { id: "r-burger", ingredients: [{ quantity: 4, unit: "oz", canonicalIngredientId: "beef", componentRecipeId: null }, { quantity: 1, unit: "ea", canonicalIngredientId: "bun", componentRecipeId: null }] },
          { id: "r-fries", ingredients: [{ quantity: 6.5, unit: "oz", canonicalIngredientId: "potato", componentRecipeId: null }] },
        ]
      }),
    },
    otterItemMapping: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        log("OtterItemMapping.findMany")
        return mappings.filter((m) => storeMatch(where.storeId, m.storeId) && accountMatch(where, m.storeId)).map((m) => pick(m, select))
      }),
    },
    stockCountLine: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        log("StockCountLine.findMany")
        const sc = where.stockCount as W
        return lines
          .map((l) => ({ ...l, stockCount: counts.find((c) => c.id === l.stockCountId)! }))
          .filter((l) => l.nativeUnit !== "partial" && l.stockCount.status === sc.status && storeMatch(sc.storeId, l.stockCount.storeId) && accountMatch(sc, l.stockCount.storeId))
          .sort((a, b) => b.stockCount.countedAt.getTime() - a.stockCount.countedAt.getTime())
          .map((l) => pick(l as unknown as W, select))
      }),
    },
    invoiceLineItem: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        log("InvoiceLineItem.findMany")
        const inv = where.invoice as W
        return invoiceLines
          .map((l) => ({ ...l, invoice: invoices.find((i) => i.id === l.invoiceId)! }))
          .filter((l) => l.canonicalIngredientId !== null && storeMatch(inv.storeId, l.invoice.storeId) && accountMatch(inv, l.invoice.storeId))
          .map((l) => pick(l as unknown as W, select))
      }),
    },
    inventoryAdjustment: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        log("InventoryAdjustment.findMany")
        return adjustments.filter((a) => storeMatch(where.storeId, a.storeId) && accountMatch(where, a.storeId)).map((a) => pick(a, select))
      }),
    },
    otterMenuItem: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        log("OtterMenuItem.findMany")
        const ors = (where.OR as W[] | undefined) ?? [where]
        return sales
          .filter((r) => ors.some((o) => o.storeId === r.storeId && accountMatch(o, r.storeId) && dateMatch(o.date as W, r.date)))
          .sort((a, b) => a.date.getTime() - b.date.getTime())
          .map((r) => pick(r, select))
      }),
      groupBy: vi.fn(async ({ by, where }: { by: string[]; where: W }) => {
        log("OtterMenuItem.groupBy")
        const ors = (where.OR as W[] | undefined) ?? [where]
        const groups = new Map<string, W & { _sum: { fpQuantitySold: number; tpQuantitySold: number } }>()
        for (const r of sales) {
          if (!ors.some((o) => o.storeId === r.storeId && accountMatch(o, r.storeId) && dateMatch(o.date as W, r.date))) continue
          const key = by.map((k) => (r as W)[k]).join("|")
          const g = groups.get(key) ?? { ...Object.fromEntries(by.map((k) => [k, (r as W)[k]])), _sum: { fpQuantitySold: 0, tpQuantitySold: 0 } }
          g._sum.fpQuantitySold += r.fpQuantitySold
          g._sum.tpQuantitySold += r.tpQuantitySold
          groups.set(key, g)
        }
        return [...groups.values()]
      }),
    },
    forecastMenuItem: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        log("ForecastMenuItem.findMany")
        return forecastMenu
          .filter((r) => storeMatch(where.storeId, r.storeId) && accountMatch(where, r.storeId) && dateMatch(where.forecastDate as W, r.forecastDate))
          .map((r) => pick(r, select))
      }),
    },
    canonicalIngredient: {
      findMany: vi.fn(async ({ where, select }: { where: W; select: W }) => {
        log("CanonicalIngredient.findMany")
        const ids = (where.id as { in: string[] } | undefined)?.in
        return ingredients.filter((i) => i.accountId === where.accountId && (!ids || ids.includes(i.id))).map((i) => pick(i, select))
      }),
    },
    $queryRaw: vi.fn(async (strings: TemplateStringsArray | { strings: string[]; values: unknown[] }, ...vals: unknown[]) => {
      // Latest vendors: newest invoice per (store, ingredient), as the SQL picks it.
      const tagged = Array.isArray(strings)
      const sql = tagged ? (strings as TemplateStringsArray).join("?") : (strings as { strings: string[] }).strings.join("?")
      const values: unknown[] = tagged ? vals : (strings as { values: unknown[] }).values
      // A fragment handed in as a value (the sales read's `WITH`) is part of the statement too.
      const inner = tagged && vals[0] && typeof vals[0] === "object" && "strings" in (vals[0] as object) ? (vals[0] as { strings: string[] }).strings.join("?") : ""
      db.raw.push(inner + sql)
      if (sql.includes(`"OtterMenuItem"`)) {
        // A context's sales with its cutoff worked out in the read (`readSalesCut`):
        // the asks are the `VALUES` rows (k, account, store, asOf, floor), then the unconverted unit.
        log(sql.includes("LEFT JOIN LATERAL") ? "raw.sales-before" : "raw.sales-recent")
        const cutVals = (vals[0] as { values: unknown[] }).values
        const asksIn: Array<{ k: number; acct: string; store: string; asOf: Date; floor: Date }> = []
        for (let i = 0; i + 5 <= cutVals.length - 1; i += 5) {
          const [k, acct, store, asOf, floor] = cutVals.slice(i, i + 5) as [number, string, string, Date, Date]
          asksIn.push({ k, acct, store, asOf, floor })
        }
        const cutOf = (a: (typeof asksIn)[number]) => {
          const last = new Map<string, number>()
          for (const l of lines) {
            const c = counts.find((x) => x.id === l.stockCountId)!
            if (c.storeId !== a.store || accountOf(c.storeId) !== a.acct || c.status !== "COMPLETED") continue
            if (c.countedAt.getTime() > a.asOf.getTime() || l.nativeUnit === "partial") continue
            last.set(l.canonicalIngredientId, Math.max(last.get(l.canonicalIngredientId) ?? -Infinity, c.countedAt.getTime()))
          }
          // date_trunc('day', MIN(last_at) - interval '12 hours')
          const oldest = Math.min(...last.values())
          return new Date(Math.min(a.floor.getTime(), Math.floor((oldest - 43_200_000) / 86_400_000) * 86_400_000))
        }
        const mine = (a: (typeof asksIn)[number]) => sales.filter((r) => r.storeId === a.store && accountOf(r.storeId) === a.acct)
        if (sql.includes("LEFT JOIN LATERAL")) {
          type Before = { k: number; cutoff: Date; itemName: string | null; fpQuantitySold: number | null; tpQuantitySold: number | null }
          return asksIn.flatMap((a): Before[] => {
            const cutoff = cutOf(a)
            const sums = new Map<string, { fp: number; tp: number }>()
            for (const r of mine(a)) {
              if (r.date.getTime() > cutoff.getTime()) continue
              const g = sums.get(r.itemName) ?? { fp: 0, tp: 0 }
              g.fp += r.fpQuantitySold
              g.tp += r.tpQuantitySold
              sums.set(r.itemName, g)
            }
            if (sums.size === 0) return [{ k: a.k, cutoff, itemName: null, fpQuantitySold: null, tpQuantitySold: null }]
            return [...sums].map(([itemName, g]) => ({ k: a.k, cutoff, itemName, fpQuantitySold: g.fp, tpQuantitySold: g.tp }))
          })
        }
        return asksIn
          .flatMap((a) => {
            const cutoff = cutOf(a)
            return mine(a)
              .filter((r) => r.date.getTime() > cutoff.getTime() && r.date.getTime() <= a.asOf.getTime())
              .map((r) => ({ k: a.k, date: r.date, itemName: r.itemName, fpQuantitySold: r.fpQuantitySold, tpQuantitySold: r.tpQuantitySold }))
          })
          .sort((x, y) => x.date.getTime() - y.date.getTime())
      }
      log("raw")
      const many = sql.includes(`DISTINCT ON (i."storeId"`)
      const storeIds = many ? (values.slice(0, values.length - 2) as string[]) : [values[0] as string]
      const out = new Map<string, { storeId: string; canonicalIngredientId: string; vendorName: string; d: number }>()
      for (const l of invoiceLines) {
        const inv = invoices.find((i) => i.id === l.invoiceId)!
        if (!l.canonicalIngredientId || !storeIds.includes(inv.storeId)) continue
        const key = `${inv.storeId}|${l.canonicalIngredientId}`
        // DESC NULLS FIRST: a null date sorts first, so it wins.
        const d = inv.invoiceDate === null ? Infinity : inv.invoiceDate.getTime()
        const held = out.get(key)
        if (!held || d > held.d) out.set(key, { storeId: inv.storeId, canonicalIngredientId: l.canonicalIngredientId, vendorName: inv.vendorName, d })
      }
      return [...out.values()]
        .sort((a, b) => a.storeId.localeCompare(b.storeId) || a.canonicalIngredientId.localeCompare(b.canonicalIngredientId))
        .map(({ d: _d, ...r }) => r)
    }),
  },
}))

import { loadStoreInventoryContext, loadStoreRows } from "@/lib/inventory/store-inventory-context"
import { computeForecastShapedDepletion } from "@/lib/inventory/forecast-depletion"
import { loadLatestVendors } from "@/lib/inventory/latest-vendors"

const asOf = ts("2026-11-20", 20)
const asks = [
  { storeId: "s1", asOf },
  { storeId: "s2", asOf },
  { storeId: "s3", asOf },
  // The same store again as of its last count: another cutoff, another sum.
  { storeId: "s1", asOf: ts("2026-11-17", 9) },
]

/** Every loader under test, for every ask. */
const loadAll = () =>
  Promise.all([
    Promise.all(asks.map((a) => loadStoreInventoryContext({ storeId: a.storeId, accountId: "a1", asOf: a.asOf }))),
    Promise.all(S.map((s) => loadStoreRows("a1", s))),
    Promise.all(
      S.map((s) =>
        computeForecastShapedDepletion({ accountId: "a1", storeIds: [s], ingredientIds: ["beef", "bun", "potato", "other"], from: ts("2026-11-20", 5), days: 3 }),
      ),
    ),
    Promise.all(S.map((s) => loadLatestVendors("a1", s))),
  ])

const ops = () => {
  const n: Record<string, number> = {}
  for (const c of db.calls) n[c] = (n[c] ?? 0) + 1
  return n
}

beforeEach(() => {
  db.calls.length = 0
  db.raw.length = 0
  render.reset()
})

describe("inventory reads shared across stores in one render", () => {
  it("builds every context, forecast and vendor list exactly as each store alone did, in fewer reads", async () => {
    render.on = false
    const alone = await loadAll()
    const aloneOps = ops()
    // Alone: every store and every context reads for itself.
    expect(aloneOps["OtterMenuItem.findMany"]).toBe(4)
    expect(aloneOps["OtterMenuItem.groupBy"]).toBe(4)
    expect(aloneOps["StockCountLine.findMany"]).toBe(4 + 3)
    expect(aloneOps.raw).toBe(3)

    db.calls.length = 0
    render.reset()
    render.on = true
    const together = await loadAll()
    render.on = false

    expect(together).toEqual(alone)
    // Through JSON too: no extra field (a store id) rides along in any row.
    expect(JSON.stringify(together[0].map((c) => ({ ...c, recipeGraph: [...c.recipeGraph] })))).toBe(
      JSON.stringify(alone[0].map((c) => ({ ...c, recipeGraph: [...c.recipeGraph] }))),
    )
    expect(JSON.stringify(together[1])).toBe(JSON.stringify(alone[1]))
    expect(JSON.stringify(together[3])).toBe(JSON.stringify(alone[3]))

    expect(ops()).toEqual({
      "Recipe.findMany": 1,
      // On hand and the forecast read the same links: one read.
      "OtterItemMapping.findMany": 1,
      "StockCountLine.findMany": 1,
      "InvoiceLineItem.findMany": 1,
      "InventoryAdjustment.findMany": 1,
      // Every context's sales, its cutoff worked out in the read, with
      // the count lines rather than after them: one read of the days, one
      // of the older sums (s1 twice with two cutoffs is two rows of one read).
      "raw.sales-recent": 1,
      "raw.sales-before": 1,
      "ForecastMenuItem.findMany": 1,
      "CanonicalIngredient.findMany": 1,
      raw: 1,
    })
  })

  it("keeps the one-store queries when a store is read alone in a render", async () => {
    const { prisma } = await import("@/lib/prisma")
    vi.mocked(prisma.otterMenuItem.findMany).mockClear()
    render.on = true
    const ctx = await loadStoreInventoryContext({ storeId: "s2", accountId: "a1", asOf })
    await loadLatestVendors("a1", "s2")
    render.on = false
    // A store alone in a render still asks for its sales with the count lines: one pair, its own.
    expect(ops()["raw.sales-recent"]).toBe(1)
    expect(ops()["raw.sales-before"]).toBe(1)
    expect(prisma.otterMenuItem.findMany).not.toHaveBeenCalled()
    const alone = await loadStoreInventoryContext({ storeId: "s2", accountId: "a1", asOf })
    expect(ctx).toEqual(alone)
    const adj = vi.mocked(prisma.inventoryAdjustment.findMany).mock.calls.at(-1)![0] as { where: W }
    expect(adj.where.storeId).toBe("s2")
    expect(db.raw.at(-1)).toContain(`DISTINCT ON (l."canonicalIngredientId")`)
  })

  it("tells each store only its own rows when several share a read", async () => {
    render.on = true
    const [r1, r3] = await Promise.all([loadStoreRows("a1", "s1"), loadStoreRows("a1", "s3")])
    render.on = false
    expect(r1.adjustments.map((a) => a.qty)).toEqual([1.5])
    expect(r3.adjustments.map((a) => a.qty)).toEqual([4])
    expect(r1.countLines.map((l) => l.qtyInRecipeUnit)).toEqual([31.5, 12.25, 40])
    expect(r3.deliveryLines.map((l) => l.quantity)).toEqual([3])
  })

  it("filters every read by the account, so another account's store reads nothing", async () => {
    const { prisma } = await import("@/lib/prisma")
    vi.mocked(prisma.otterItemMapping.findMany).mockClear()
    vi.mocked(prisma.stockCountLine.findMany).mockClear()
    vi.mocked(prisma.invoiceLineItem.findMany).mockClear()
    vi.mocked(prisma.inventoryAdjustment.findMany).mockClear()
    vi.mocked(prisma.otterMenuItem.findMany).mockClear()
    vi.mocked(prisma.otterMenuItem.groupBy).mockClear()
    render.on = true
    const [mine, theirs] = await Promise.all([
      loadStoreInventoryContext({ storeId: "s1", accountId: "a1", asOf }),
      loadStoreInventoryContext({ storeId: "s2", accountId: "a2", asOf }),
    ])
    render.on = false
    expect(mine.lastCountByIngredient.size).toBeGreaterThan(0)
    expect(theirs.lastCountByIngredient.size).toBe(0)
    expect(theirs.deliveriesByIngredient.size).toBe(0)
    expect(theirs.adjustmentsByIngredient.size).toBe(0)
    expect(theirs.recipeByItemName.size).toBe(0)
    expect(theirs.sales).toEqual([])
    expect(theirs.salesBefore).toEqual([])
    // The sales read joins "Store" on each context's own account.
    const salesSql = db.raw.filter((q) => q.includes(`"OtterMenuItem"`))
    expect(salesSql.length).toBeGreaterThanOrEqual(2)
    for (const q of salesSql) {
      expect(q).toMatch(/JOIN "Store" s ON s\."id" = m\."storeId" AND s\.\? = cut\.acct/)
      expect(q).toMatch(/st\."accountId" = a\.acct/)
    }
    const wheres: W[] = [
      ...vi.mocked(prisma.otterItemMapping.findMany).mock.calls.map((c) => (c[0] as { where: W }).where),
      ...vi.mocked(prisma.stockCountLine.findMany).mock.calls.map((c) => (c[0] as { where: W }).where.stockCount as W),
      ...vi.mocked(prisma.invoiceLineItem.findMany).mock.calls.map((c) => (c[0] as { where: W }).where.invoice as W),
      ...vi.mocked(prisma.inventoryAdjustment.findMany).mock.calls.map((c) => (c[0] as { where: W }).where),
      ...[...vi.mocked(prisma.otterMenuItem.findMany).mock.calls, ...vi.mocked(prisma.otterMenuItem.groupBy).mock.calls].flatMap(
        (c) => ((c[0] as { where: W }).where.OR as W[] | undefined) ?? [(c[0] as { where: W }).where],
      ),
    ]
    expect(wheres.length).toBeGreaterThanOrEqual(6)
    for (const w of wheres) expect(w.store).toEqual({ accountId: expect.any(String) })
  })
})
