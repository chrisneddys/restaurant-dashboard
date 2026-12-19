// COGS' "invoices waiting" line: count, total and the oldest invoice date of
// the account's invoices in REVIEW. One aggregate since 2026-12-19; the oldest
// date was its own `findFirst` (`invoiceDate: { not: null }`, ascending). The
// expected values here are that old pair of reads, computed over the fixture.
import { beforeEach, describe, expect, it, vi } from "vitest"

type W = Record<string, unknown>
type Inv = { accountId: string; storeId: string | null; status: string; totalAmount: number; invoiceDate: Date | null }

const d = (s: string) => new Date(`${s}T00:00:00.000Z`)
const INVOICES: Inv[] = [
  { accountId: "a1", storeId: "s1", status: "REVIEW", totalAmount: 120.5, invoiceDate: d("2026-12-03") },
  { accountId: "a1", storeId: "s1", status: "REVIEW", totalAmount: 80.25, invoiceDate: null },
  { accountId: "a1", storeId: "s2", status: "REVIEW", totalAmount: 40, invoiceDate: d("2026-11-28") },
  { accountId: "a1", storeId: null, status: "REVIEW", totalAmount: 15.75, invoiceDate: d("2026-11-20") },
  { accountId: "a1", storeId: "s1", status: "POSTED", totalAmount: 999, invoiceDate: d("2026-10-01") },
  { accountId: "a2", storeId: "x1", status: "REVIEW", totalAmount: 500, invoiceDate: d("2026-09-01") },
  { accountId: "a1", storeId: "s3", status: "REVIEW", totalAmount: 10, invoiceDate: null },
]

const matches = (r: Inv, where: W) =>
  r.accountId === where.accountId &&
  r.status === where.status &&
  (where.storeId === undefined || r.storeId === where.storeId)

const calls: string[] = []
vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoice: {
      aggregate: vi.fn(async ({ where, _min }: { where: W; _min?: W }) => {
        calls.push("aggregate")
        const hit = INVOICES.filter((r) => matches(r, where))
        const dates = hit.map((r) => r.invoiceDate).filter((x): x is Date => x !== null)
        return {
          _count: { _all: hit.length },
          _sum: { totalAmount: hit.length ? hit.reduce((t, r) => t + r.totalAmount, 0) : null },
          ...(_min ? { _min: { invoiceDate: dates.length ? new Date(Math.min(...dates.map((x) => x.getTime()))) : null } } : {}),
        }
      }),
      findFirst: vi.fn(async () => {
        calls.push("findFirst")
        throw new Error("the oldest date comes from the aggregate")
      }),
    },
  },
}))

import { loadUnpostedInvoices } from "@/lib/counter/cogs"

/** The old two reads, over the fixture. */
function oldReads(accountId: string, storeId: string | null) {
  const hit = INVOICES.filter((r) => matches(r, { accountId, status: "REVIEW", ...(storeId ? { storeId } : {}) }))
  const dated = hit.filter((r) => r.invoiceDate !== null).sort((a, b) => a.invoiceDate!.getTime() - b.invoiceDate!.getTime())
  return {
    count: hit.length,
    total: hit.length ? hit.reduce((t, r) => t + r.totalAmount, 0) : 0,
    oldest: dated[0]?.invoiceDate ?? null,
  }
}

beforeEach(() => {
  calls.length = 0
})

describe("loadUnpostedInvoices", () => {
  it.each([
    ["every store", "a1", null],
    ["one store", "a1", "s1"],
    ["a store whose invoices have no date", "a1", "s3"],
    ["a store with nothing in review", "a1", "s9"],
    ["another account", "a2", null],
  ])("%s: the old count, total and oldest date, in one read", async (_label, accountId, storeId) => {
    const got = await loadUnpostedInvoices({ accountId, storeId })
    expect(got).toEqual(oldReads(accountId, storeId))
    expect(calls).toEqual(["aggregate"])
  })

  it("filters by the account and the REVIEW status", async () => {
    await loadUnpostedInvoices({ accountId: "a1", storeId: null })
    const { prisma } = await import("@/lib/prisma")
    const args = vi.mocked(prisma.invoice.aggregate).mock.calls.at(-1)![0] as { where: W }
    expect(args.where).toEqual({ accountId: "a1", status: "REVIEW" })
  })
})
