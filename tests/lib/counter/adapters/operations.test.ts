// operations adapter — one page, one scope.
//
// The stock-count queries here scoped to `getScopedStores(accountId, storeId)`
// from the first day. The seven invoice-side queries beside them filtered on
// `accountId` alone, so picking Hollywood off the store switcher left the
// invoice spend, the review count, the unmatched-line count, the ingredient
// spend, the packaging spend and the vendor count reading account-wide —
// beside a stock-count figure that was Hollywood's. Nothing on the page said
// which number was which.
//
// The filter is deliberately NOT applied when no store is picked: `Invoice`
// carries a nullable `storeId`, so an `IN (...)` on the all-stores view would
// drop every invoice never assigned to one.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoice: { count: vi.fn(), aggregate: vi.fn(), findFirst: vi.fn(), findMany: vi.fn() },
    canonicalIngredient: { findFirst: vi.fn() },
    recipe: { count: vi.fn(), findFirst: vi.fn() },
    stockCount: { groupBy: vi.fn() },
    stockCountLine: { count: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))
vi.mock("@/lib/account-stores", () => ({ getScopedStores: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { getScopedStores } from "@/lib/account-stores"
import { getOperationsSectionPromises } from "@/lib/counter/adapters/operations"

const range = { start: new Date(2026, 7, 18), end: new Date(2026, 7, 24) }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getScopedStores).mockResolvedValue([{ id: "holly", name: "Hollywood" }] as never)
  vi.mocked(prisma.invoice.count).mockResolvedValue(0 as never)
  vi.mocked(prisma.invoice.aggregate).mockResolvedValue({ _sum: { totalAmount: 0 } } as never)
  vi.mocked(prisma.invoice.findFirst).mockResolvedValue(null as never)
  vi.mocked(prisma.invoice.findMany).mockResolvedValue([] as never)
  vi.mocked(prisma.canonicalIngredient.findFirst).mockResolvedValue(null as never)
  vi.mocked(prisma.recipe.count).mockResolvedValue(0 as never)
  vi.mocked(prisma.recipe.findFirst).mockResolvedValue(null as never)
  vi.mocked(prisma.stockCount.groupBy).mockResolvedValue([] as never)
  vi.mocked(prisma.stockCountLine.count).mockResolvedValue(0 as never)
  // One row shape answers every raw read: the counts, the spends and the
  // vendor spellings (`SELECT DISTINCT "vendorName"`).
  vi.mocked(prisma.$queryRaw).mockResolvedValue([{ n: 0, spend: 0, vendorName: "Sysco" }] as never)
})

async function load(storeId: string | null) {
  const s = getOperationsSectionPromises({
    storeId,
    accountId: "acct_1",
    range,
    today: new Date(2026, 7, 24),
  })
  await Promise.all([s.headline, s.work, s.areas])
}

/** Every `where` a Prisma invoice query was called with, this load. */
function invoiceWheres(): Array<Record<string, unknown>> {
  return [
    ...vi.mocked(prisma.invoice.count).mock.calls,
    ...vi.mocked(prisma.invoice.aggregate).mock.calls,
    ...vi.mocked(prisma.invoice.findFirst).mock.calls,
    ...vi.mocked(prisma.invoice.findMany).mock.calls,
  ].map((c) => (c[0] as { where: Record<string, unknown> }).where)
}

/**
 * The SQL text of every raw query this load ran, with its interpolated
 * fragments spliced back in — the store filter arrives as a `Prisma.sql`
 * VALUE, so it is not in the template's own strings.
 */
function rawSql(): string[] {
  const text = (v: unknown): string => {
    if (Array.isArray(v)) return v.join("?")
    if (v && typeof v === "object" && "strings" in v) {
      const frag = v as { strings: string[]; values: unknown[] }
      return frag.strings.map((str, i) => str + (i < frag.values.length ? text(frag.values[i]) : "")).join("")
    }
    return ""
  }
  return vi.mocked(prisma.$queryRaw).mock.calls.map((c) => {
    const strings = c[0] as unknown as string[]
    const values = c.slice(1)
    return strings.map((str, i) => str + (i < values.length ? text(values[i]) : "")).join("")
  })
}

describe("operations — a picked store scopes the invoice side too", () => {
  it("puts the store on every Prisma invoice query", async () => {
    await load("holly")
    const wheres = invoiceWheres()
    // count, aggregate, findFirst. The vendor spellings are a raw DISTINCT now.
    expect(wheres).toHaveLength(3)
    for (const w of wheres) {
      expect(w.accountId).toBe("acct_1")
      expect(w.storeId).toEqual({ in: ["holly"] })
    }
  })

  it("puts it on the raw invoice queries too", async () => {
    await load("holly")
    const sql = rawSql()
    // unmatched lines, ingredient spend, packaging spend, vendor spellings.
    expect(sql).toHaveLength(4)
    expect(sql.filter((t) => t.includes('SELECT DISTINCT i."vendorName"'))).toHaveLength(1)
    for (const text of sql) expect(text).toContain('i."storeId" IN')
  })
})

describe("operations — no store picked stays account-wide", () => {
  it("does not filter on a nullable column the all-stores view needs to keep", async () => {
    await load(null)
    for (const w of invoiceWheres()) {
      expect(w.accountId).toBe("acct_1")
      expect(w.storeId).toBeUndefined()
    }
    for (const text of rawSql()) expect(text).not.toContain('i."storeId" IN')
  })
})

describe("operations — a store id that is not on this account", () => {
  it("loads, rather than throwing, when the scope resolves to no stores", async () => {
    // `?store=` comes off the URL unvalidated and `getScopedStores` filters a
    // foreign or stale id to nothing. `Prisma.join([])` THROWS a TypeError
    // rather than producing an empty list, so the unguarded join took the
    // whole page down — on a stale bookmark, of all things.
    vi.mocked(getScopedStores).mockResolvedValue([] as never)
    await expect(load("a-store-on-another-account")).resolves.toBeUndefined()
  })

  it("matches no invoices rather than every invoice on the account", async () => {
    // The dangerous repair is to drop the clause: that would silently widen
    // the page from "one store" to "the whole account" on the same stale id.
    vi.mocked(getScopedStores).mockResolvedValue([] as never)
    await load("a-store-on-another-account")

    for (const w of invoiceWheres()) {
      expect(w.storeId).toEqual({ in: [] })
    }
    const scoped = rawSql().filter((q) => q.includes('"Invoice"') || q.includes("i."))
    expect(scoped.length).toBeGreaterThan(0)
    for (const q of scoped) {
      expect(q).toContain("AND FALSE")
      expect(q).not.toContain('i."storeId" IN ()')
    }
  })
})

describe("operations — stock counts are tallied, not loaded", () => {
  it("reads one grouped tally scoped to the account, and gets the same four figures", async () => {
    vi.mocked(prisma.stockCount.groupBy).mockResolvedValue([
      { status: "IN_PROGRESS", _count: { _all: 2 }, _max: { createdAt: new Date("2026-08-20T10:00:00Z") } },
      { status: "COMPLETED", _count: { _all: 3 }, _max: { createdAt: new Date("2026-08-22T10:00:00Z") } },
    ] as never)
    const s = getOperationsSectionPromises({ storeId: null, accountId: "acct_1", range, today: new Date(2026, 7, 24) })
    const areas = await s.areas
    if (areas.status !== "ready") throw new Error(`areas not ready: ${areas.status}`)
    const rows = JSON.stringify(areas.data)
    // 2 in progress, and the newest count's day is the "last touched" of both count rows.
    expect(rows).toContain('"area":"Stock counts","waiting":"2 to finish","open":{"v":"2","cls":"hot"},"what":"to finish","worth":"—","touched":"Aug 22"')
    expect(rows).toContain('"area":"Inventory"')
    expect(rows).toContain('"waiting":"nothing to check"')
    expect(prisma.stockCount.groupBy).toHaveBeenCalledTimes(1)
    expect(vi.mocked(prisma.stockCount.groupBy).mock.calls[0][0]).toMatchObject({
      by: ["status"],
      where: { storeId: { in: ["holly"] }, store: { accountId: "acct_1" } },
    })
  })
})

describe("operations — the sentence", () => {
  it("names each thing to do instead of adding unlike counts together", async () => {
    vi.mocked(prisma.invoice.count).mockResolvedValueOnce(12 as never)
    vi.mocked(prisma.recipe.count).mockResolvedValueOnce(60 as never)
    vi.mocked(prisma.stockCount.groupBy).mockResolvedValue([
      { status: "IN_PROGRESS", _count: { _all: 1 }, _max: { createdAt: new Date("2026-08-20T10:00:00Z") } },
    ] as never)
    const s = getOperationsSectionPromises({ storeId: null, accountId: "acct_1", range, today: new Date(2026, 7, 24) })
    const [head, work] = await Promise.all([s.headline, s.work])
    if (head.status !== "ready" || work.status !== "ready") throw new Error("not ready")
    expect(head.data.sentence).toBe("3 things to do: 12 invoices to check, 60 recipes to confirm and 1 stock count to finish.")
    expect(work.data.meta).toBe("3 things to do")
  })
})
