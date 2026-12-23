/*
 * "What's the latest invoice in Glendale", asked three times on 2026-12-22
 * and answered with a Dec 21 Sysco bill: the page's "Last 7 days" ended at
 * yesterday, so the two invoices dated that day were never read.
 */
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/chat/owner-scope", () => ({
  assertOwnerOwnsStores: vi.fn(async (_a: string, req: string[] | null) => req ?? ["gl", "hw"]),
}))

import { listInvoices, loadNewestInvoices } from "@/lib/chat/tools/invoices"
import type { ChatToolContext } from "@/lib/chat/tools/types"

const row = (id: string, date: string | null, total: number, extra: Record<string, unknown> = {}) => ({
  id,
  invoiceNumber: `N-${id}`,
  vendorName: "Vitco Foodservice",
  invoiceDate: date ? new Date(`${date}T00:00:00Z`) : null,
  emailReceivedAt: new Date("2026-12-22T20:00:00Z"),
  createdAt: new Date("2026-12-22T20:05:00Z"),
  totalAmount: total,
  isReturn: false,
  status: "MATCHED",
  store: { name: "Glendale" },
  _count: { lineItems: 2 },
  ...extra,
})

function ctxWith(rows: unknown[]) {
  const findMany = vi.fn(async (_q: { where: Record<string, unknown>; orderBy: unknown; take: number }) => rows)
  return {
    findMany,
    ctx: { ownerId: "u1", accountId: "acct-A", prisma: { invoice: { findMany } } as never } as ChatToolContext,
  }
}

describe("listInvoices", () => {
  it("reads every date when the question names none, newest first, this account and store only", async () => {
    const { ctx, findMany } = ctxWith([row("a", "2026-12-22", 952.71), row("b", "2026-12-22", 583.5)])
    const out = await listInvoices.execute({ storeIds: ["gl"] }, ctx)
    const q = findMany.mock.calls[0][0]
    expect(q.where).toMatchObject({ accountId: "acct-A", storeId: { in: ["gl"] }, status: { not: "REJECTED" } })
    expect(q.where.invoiceDate).toBeUndefined()
    expect(q.orderBy).toEqual([{ invoiceDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }])
    expect(out.invoices.map((i) => [i.date, i.totalAmount, i.store])).toEqual([
      ["2026-12-22", 952.71, "Glendale"],
      ["2026-12-22", 583.5, "Glendale"],
    ])
    expect(out.more).toBe(false)
  })

  it("an every-store question keeps invoices with no store", async () => {
    const { ctx, findMany } = ctxWith([])
    await listInvoices.execute({}, ctx)
    expect(findMany.mock.calls[0][0].where.storeId).toBeUndefined()
  })

  it("does not let a misread future date be the newest", async () => {
    const { ctx, findMany } = ctxWith([])
    await loadNewestInvoices(ctx.prisma, "acct-A", { storeIds: null, limit: 3, now: new Date("2026-12-22T20:00:00Z") })
    expect(findMany.mock.calls[0][0].where.OR).toEqual([
      { invoiceDate: null },
      { invoiceDate: { lte: new Date("2026-12-29T20:00:00Z") } },
    ])
  })

  it("uses the dates the question did name, and says when there are more", async () => {
    const { ctx, findMany } = ctxWith([row("a", "2026-12-22", 1), row("b", "2026-12-21", 2)])
    const out = await listInvoices.execute(
      { dateRange: { from: "2026-12-21", to: "2026-12-22" }, vendor: " vitco ", limit: 1 },
      ctx,
    )
    expect(findMany.mock.calls[0][0].where).toMatchObject({
      invoiceDate: { gte: new Date("2026-12-21T00:00:00Z"), lte: new Date("2026-12-22T00:00:00Z") },
      vendorName: { contains: "vitco", mode: "insensitive" },
    })
    expect(out.invoices).toHaveLength(1)
    expect(out.more).toBe(true)
  })

  it("returns what was on the invoice when asked", async () => {
    const { ctx } = ctxWith([
      row("a", null, 5, { lineItems: [{ productName: "House sauce", quantity: 10, unit: "CS", extendedPrice: 576.8 }] }),
    ])
    const out = await listInvoices.execute({ withItems: true, limit: 1 }, ctx)
    expect(out.invoices[0]).toMatchObject({ date: null, items: [{ product: "House sauce", quantity: 10, unit: "case", total: 576.8 }] })
  })
})
