// Approving or setting aside a bill re-prices the items on it, and an approved
// bill with no date is booked on the day its email came.
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("server-only", () => ({}))
vi.mock("@/lib/auth-scope", () => ({ getSession: vi.fn(async () => ({ user: { accountId: "acct_A", role: "OWNER" } })) }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: () => true }))
vi.mock("@/lib/cache/cached", () => ({ bustTags: vi.fn(), cached: (f: unknown) => f, stableKey: () => "" }))
vi.mock("@/lib/chat/brief/after-sync", () => ({ refreshBriefsAfterSync: vi.fn() }))
vi.mock("@/lib/ingredient-cost", () => ({ recomputeCanonicalCost: vi.fn() }))
vi.mock("@/lib/ingredient-matching", () => ({ matchNewLineItems: vi.fn() }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    $transaction: vi.fn((all: Promise<unknown>[]) => Promise.all(all)),
    invoice: { updateMany: vi.fn(), findFirst: vi.fn(), update: vi.fn(async (a: { data: { status: string } }) => ({ status: a.data.status })) },
    invoiceLineItem: { findMany: vi.fn(), findFirst: vi.fn() },
    canonicalIngredient: { updateMany: vi.fn() },
  },
}))

import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { matchNewLineItems } from "@/lib/ingredient-matching"
import { prisma } from "@/lib/prisma"
import { setInvoiceReviewDecision } from "@/app/actions/invoice-actions"

const m = (f: unknown) => f as ReturnType<typeof vi.fn>
const bill = (over: object = {}) => ({ id: "inv", status: "REVIEW", invoiceDate: new Date("2026-12-20"), emailReceivedAt: new Date("2026-12-22T04:00:00Z"), ...over })

beforeEach(() => {
  vi.clearAllMocks()
  m(prisma.invoice.findFirst).mockResolvedValue(bill())
  m(prisma.invoiceLineItem.findMany).mockImplementation(async () => {
    const status = m(prisma.invoice.update).mock.calls.at(-1)?.[0].data.status
    return ["beef", "buns"].map((canonicalIngredientId) => ({ canonicalIngredientId, invoice: { status } }))
  })
  m(recomputeCanonicalCost).mockResolvedValue({ status: "updated" })
})

describe("setInvoiceReviewDecision", () => {
  it("re-prices every item on the bill, after the status is saved", async () => {
    expect(await setInvoiceReviewDecision("inv", "APPROVED")).toEqual({ ok: true, status: "APPROVED" })
    expect(m(recomputeCanonicalCost).mock.calls.map((c) => c[0])).toEqual(["beef", "buns"])
    expect(m(prisma.invoice.update).mock.invocationCallOrder[0]).toBeLessThan(m(recomputeCanonicalCost).mock.invocationCallOrder[0])
    expect(m(prisma.invoiceLineItem.findMany).mock.calls[0][0].where).toMatchObject({ invoiceId: "inv", invoice: { accountId: "acct_A" } })
    expect(m(prisma.invoice.update).mock.calls[0][0].data).not.toHaveProperty("invoiceDate")
  })

  it("clears a price whose only bill was set aside", async () => {
    m(recomputeCanonicalCost).mockResolvedValue({ status: "unchanged", reason: "no-match" })
    m(prisma.invoiceLineItem.findFirst).mockResolvedValue(null)
    await setInvoiceReviewDecision("inv", "REJECTED")
    expect(m(prisma.canonicalIngredient.updateMany).mock.calls[0][0]).toMatchObject({
      where: { id: "beef", accountId: "acct_A", costLocked: false, costSource: "invoice" },
      data: { costPerRecipeUnit: null },
    })
  })

  it.each(["no-match", "no-derive"])("clears a refused bill's price though another bill carries the item (%s)", async (reason) => {
    m(recomputeCanonicalCost).mockResolvedValue({ status: "unchanged", reason })
    m(prisma.invoiceLineItem.findFirst).mockResolvedValue({ id: "in-review" })
    await setInvoiceReviewDecision("inv", "REJECTED")
    expect(prisma.canonicalIngredient.updateMany).toHaveBeenCalledTimes(2)
    m(prisma.canonicalIngredient.updateMany).mockClear()
    await setInvoiceReviewDecision("inv", "APPROVED")
    expect(prisma.canonicalIngredient.updateMany).not.toHaveBeenCalled()
  })

  it("still answers when one item's price could not be worked out", async () => {
    m(recomputeCanonicalCost).mockRejectedValueOnce(new Error("db"))
    expect(await setInvoiceReviewDecision("inv", "APPROVED")).toMatchObject({ ok: true })
    expect(recomputeCanonicalCost).toHaveBeenCalledTimes(2)
  })

  it("books an approved bill with no date on the restaurant's day its email came, never on another decision", async () => {
    m(prisma.invoice.findFirst).mockResolvedValue(bill({ invoiceDate: null }))
    await setInvoiceReviewDecision("inv", "APPROVED")
    expect(m(prisma.invoice.update).mock.calls[0][0].data.invoiceDate).toEqual(new Date("2026-12-21T00:00:00Z"))
    await setInvoiceReviewDecision("inv", "REJECTED")
    expect(m(prisma.invoice.update).mock.calls[1][0].data).not.toHaveProperty("invoiceDate")
  })
})

describe("two copies of one bill (#555)", () => {
  const fix = { kind: "corrected_bill", message: "", otherBillId: "first" }
  const newer = (over: object = {}) => bill({ id: "new", status: "REJECTED", storeId: "s1", reviewReasons: [fix, { kind: "pack_shape", message: "x" }], ...over })
  const saved = () => m(prisma.invoice.update).mock.calls.map((c) => c[0])

  it("counts the new one and sets the first aside in the same save", async () => {
    m(prisma.invoice.findFirst).mockResolvedValueOnce(newer()).mockResolvedValueOnce({ id: "first", reviewReasons: null })
    expect(await setInvoiceReviewDecision("new", "APPROVED")).toEqual({ ok: true, status: "APPROVED" })
    expect(m(prisma.invoice.findFirst).mock.calls[1][0].where).toEqual({ id: "first", accountId: "acct_A", status: { not: "REJECTED" } })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(saved().map((c) => [c.where.id, c.data.status])).toEqual([["new", "APPROVED"], ["first", "REJECTED"]])
    expect(saved()[1].data.reviewReasons).toEqual([expect.objectContaining({ kind: "replaced_bill", otherBillId: "new" })])
    expect(matchNewLineItems).toHaveBeenCalledWith("acct_A", ["new"])
    expect(m(prisma.invoiceLineItem.findMany).mock.calls.map((c) => c[0].where.invoiceId)).toEqual(["first", "new"])
  })

  it("swaps back when the first one is counted again", async () => {
    m(prisma.invoice.findFirst)
      .mockResolvedValueOnce(newer({ id: "first", reviewReasons: [{ kind: "replaced_bill", message: "", otherBillId: "new" }] }))
      .mockResolvedValueOnce({ id: "new", reviewReasons: [fix] })
    await setInvoiceReviewDecision("first", "APPROVED")
    expect(saved().map((c) => [c.where.id, c.data.status])).toEqual([["first", "APPROVED"], ["new", "REJECTED"]])
  })

  it("keeps the first: nothing is re-counted, and it stops asking", async () => {
    m(prisma.invoice.findFirst).mockResolvedValueOnce(newer())
    expect(await setInvoiceReviewDecision("new", "REJECTED")).toEqual({ ok: true, status: "REJECTED" })
    expect(prisma.invoice.update).not.toHaveBeenCalled()
    const save = m(prisma.invoice.updateMany).mock.calls[0][0]
    expect(save.where).toEqual({ id: "new", accountId: "acct_A" })
    expect(save.data.reviewReasons).toEqual([{ ...fix, settled: true }, { kind: "pack_shape", message: "x" }])
    expect(recomputeCanonicalCost).not.toHaveBeenCalled()
  })

  it("just counts it when the other copy is already set aside", async () => {
    m(prisma.invoice.findFirst).mockResolvedValueOnce(newer()).mockResolvedValueOnce(null)
    await setInvoiceReviewDecision("new", "APPROVED")
    expect(saved().map((c) => c.where.id)).toEqual(["new"])
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
