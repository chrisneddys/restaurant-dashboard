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
    invoice: { findMany: vi.fn(async () => []), findFirst: vi.fn(), update: vi.fn(async (a: { data: { status: string } }) => ({ status: a.data.status })) },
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

describe("copies of one bill (#555)", () => {
  const fix = { kind: "corrected_bill", message: "", otherBillId: "first" }
  const row = (id: string, status: string, reviewReasons: unknown = null) => ({ id, status, reviewReasons })
  /** The bill decided on, and the account's other bills with its number. */
  const given = (self: object, ...others: object[]) => {
    m(prisma.invoice.findFirst).mockResolvedValueOnce(bill({ storeId: "s1", invoiceNumber: "382546", vendorName: "KEVIDKO", totalAmount: 90, isReturn: false, lineItems: [], ...self }))
    m(prisma.invoice.findMany).mockResolvedValueOnce(others)
  }
  const saved = () => m(prisma.invoice.update).mock.calls.map((c) => [c[0].where.id, c[0].data.status])

  it("counts the new one and sets the first aside in the same save", async () => {
    given({ id: "new", status: "REJECTED", reviewReasons: [fix] }, row("first", "MATCHED"), row("unrelated", "MATCHED"))
    expect(await setInvoiceReviewDecision("new", "APPROVED")).toEqual({ ok: true, status: "APPROVED" })
    expect(m(prisma.invoice.findMany).mock.calls[0][0].where).toMatchObject({ accountId: "acct_A", id: { not: "new" } })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(saved()).toEqual([["new", "APPROVED"], ["first", "REJECTED"]])
    expect(m(prisma.invoice.update).mock.calls[1][0].data.reviewReasons).toEqual([expect.objectContaining({ kind: "replaced_bill", otherBillId: "new" })])
    expect(matchNewLineItems).toHaveBeenCalledWith("acct_A", ["new"])
    expect(m(prisma.invoiceLineItem.findMany).mock.calls.map((c) => c[0].where.invoiceId)).toEqual(["first", "new"])
  })

  it("a second correction replaces the first correction, not the bill already set aside", async () => {
    given({ id: "third", status: "REJECTED", reviewReasons: [fix] }, row("first", "REJECTED", [{ kind: "replaced_bill", otherBillId: "new" }]), row("new", "APPROVED", [fix]))
    await setInvoiceReviewDecision("third", "APPROVED")
    expect(saved()).toEqual([["third", "APPROVED"], ["new", "REJECTED"]])
  })

  it("counts the first one again in place of the copy, though only the copy holds the link", async () => {
    given({ id: "first", status: "REJECTED", reviewReasons: null }, row("new", "APPROVED", [fix]))
    await setInvoiceReviewDecision("first", "APPROVED")
    expect(saved()).toEqual([["first", "APPROVED"], ["new", "REJECTED"]])
  })

  it("keeps the first: nothing is re-counted, and only this copy stops asking", async () => {
    given({ id: "new", status: "REJECTED", reviewReasons: [fix, { kind: "pack_shape", message: "x" }] }, row("first", "MATCHED"), row("third", "REJECTED", [fix]))
    expect(await setInvoiceReviewDecision("new", "REJECTED")).toEqual({ ok: true, status: "REJECTED" })
    expect(saved()).toEqual([["new", undefined]])
    expect(m(prisma.invoice.update).mock.calls[0][0].data.reviewReasons).toEqual([{ ...fix, settled: true }, { kind: "pack_shape", message: "x" }])
    expect(recomputeCanonicalCost).not.toHaveBeenCalled()
  })

  it("count neither: every copy stops asking", async () => {
    given({ id: "new", status: "REJECTED", reviewReasons: [fix] }, row("first", "REJECTED", [{ kind: "replaced_bill", otherBillId: "new" }]))
    await setInvoiceReviewDecision("new", "REJECTED")
    expect(saved().map(([id]) => id)).toEqual(["new", "first"])
  })

  it("swaps in a corrected copy from a new address though the first one is counted: the same save sets that one aside", async () => {
    given({ id: "new", status: "REJECTED", reviewReasons: [fix, { kind: "new_sender", message: "" }] }, row("first", "MATCHED", []))
    expect(await setInvoiceReviewDecision("new", "APPROVED")).toMatchObject({ ok: true })
    expect(m(prisma.invoice.update).mock.calls.map(([a]) => [a.where.id, a.data.status])).toEqual(expect.arrayContaining([["new", "APPROVED"], ["first", "REJECTED"]]))
  })

  it("refuses a bill from junk that is counted already from another email", async () => {
    const same = { invoiceNumber: "382546", vendorName: "KEVIDKO", totalAmount: 90, isReturn: false, storeId: "s1", invoiceDate: new Date("2026-12-10"), lineItems: [] }
    given({ id: "junk", status: "REJECTED", reviewReasons: [{ kind: "junk_mail", message: "" }] })
    m(prisma.invoice.findMany).mockResolvedValueOnce([{ id: "real", ...same }])
    expect(await setInvoiceReviewDecision("junk", "APPROVED")).toEqual({ ok: false, reason: "already-counted" })
    expect(prisma.invoice.update).not.toHaveBeenCalled()
    given({ id: "junk", status: "REJECTED", reviewReasons: [{ kind: "junk_mail", message: "" }] })
    expect(await setInvoiceReviewDecision("junk", "APPROVED")).toMatchObject({ ok: true })
  })
})
