/**
 * `setInvoiceStore` — the one-tap "Yes, Glendale" on Invoices → This week.
 * It may only answer the store question: same account, REVIEW, held for the
 * store alone, and tying out. Anything else is refused and nothing is written.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: () => true }))
vi.mock("@/lib/cache/cached", () => ({ bustTags: vi.fn(), cached: (f: unknown) => f, stableKey: () => "" }))
vi.mock("@/lib/ingredient-cost", () => ({ recomputeCanonicalCost: vi.fn(async () => ({ status: "updated" })) }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoice: { findFirst: vi.fn(), updateMany: vi.fn() },
    store: { findFirst: vi.fn() },
    invoiceLineItem: { findMany: vi.fn(async () => [{ canonicalIngredientId: "beef", invoice: { status: "APPROVED" } }]) },
  },
}))

import { recomputeCanonicalCost } from "@/lib/ingredient-cost"
import { getServerSession } from "next-auth"
import { prisma } from "@/lib/prisma"
import { clearInvoiceStore, setInvoiceReviewDecision, setInvoiceStore } from "@/app/actions/invoice-actions"

const m = (f: unknown) => f as ReturnType<typeof vi.fn>
const held = (over: Record<string, unknown> = {}) => ({
  id: "inv_1",
  status: "REVIEW",
  storeId: "store_a",
  reviewReasons: [{ kind: "low_match_confidence", message: "75%" }],
  subtotal: 100,
  taxAmount: 0,
  totalAmount: 100,
  lineItems: [{ productName: "Beef", sku: "1", extendedPrice: 100 }],
  ...over,
})

describe("setInvoiceStore", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m(getServerSession).mockResolvedValue({ user: { accountId: "acct_ours", role: "OWNER" } })
    m(prisma.store.findFirst).mockResolvedValue({ id: "store_g" })
    m(prisma.invoice.updateMany).mockResolvedValue({ count: 1 })
  })

  it("moves and approves a store-only hold, scoped to the account and to REVIEW", async () => {
    m(prisma.invoice.findFirst).mockResolvedValue(held())
    expect(await setInvoiceStore("inv_1", "store_g")).toEqual({ ok: true, storeId: "store_g", settled: true })
    expect(m(prisma.invoice.findFirst).mock.calls[0][0].where).toEqual({ id: "inv_1", accountId: "acct_ours" })
    expect(m(prisma.store.findFirst).mock.calls[0][0].where).toEqual({ id: "store_g", accountId: "acct_ours" })
    const write = m(prisma.invoice.updateMany).mock.calls[0][0]
    expect(write.where).toEqual({ id: "inv_1", accountId: "acct_ours", status: "REVIEW" })
    expect(write.data).toMatchObject({ storeId: "store_g", status: "APPROVED" })
    // The items on it take their price from it now.
    expect(recomputeCanonicalCost).toHaveBeenCalledWith("beef")
  })

  it("refuses another account's store, other holds, a gap, and a lost race", async () => {
    m(prisma.store.findFirst).mockResolvedValueOnce(null)
    m(prisma.invoice.findFirst).mockResolvedValue(held())
    expect(await setInvoiceStore("inv_1", "store_x")).toEqual({ ok: false, reason: "store-not-found" })

    m(prisma.invoice.findFirst).mockResolvedValue(
      held({ reviewReasons: [{ kind: "low_match_confidence" }, { kind: "pack_shape" }] }),
    )
    expect(await setInvoiceStore("inv_1", "store_g")).toEqual({ ok: false, reason: "not-store-only" })

    m(prisma.invoice.findFirst).mockResolvedValue(held({ subtotal: 300, totalAmount: 300 }))
    expect(await setInvoiceStore("inv_1", "store_g")).toEqual({ ok: false, reason: "does-not-tie-out" })

    m(prisma.invoice.findFirst).mockResolvedValue(held({ status: "MATCHED" }))
    expect(await setInvoiceStore("inv_1", "store_g")).toEqual({ ok: false, reason: "not-in-review" })
    expect(prisma.invoice.updateMany).not.toHaveBeenCalled()

    m(prisma.invoice.findFirst).mockResolvedValue(held())
    m(prisma.invoice.updateMany).mockResolvedValueOnce({ count: 0 })
    expect(await setInvoiceStore("inv_1", "store_g")).toEqual({ ok: false, reason: "not-in-review" })
  })

  describe("a bill no store matched (#450)", () => {
    const loose = (kinds: string[], over: Record<string, unknown> = {}) =>
      m(prisma.invoice.findFirst).mockResolvedValue(held({ storeId: null, reviewReasons: kinds.map((kind) => ({ kind, message: "" })), ...over }))
    const written = () => m(prisma.invoice.updateMany).mock.calls[0][0].data

    it("is counted once it has its store, when that was the only question", async () => {
      loose(["not_a_supplier", "no_store_match"])
      expect(await setInvoiceStore("inv_1", "store_g")).toEqual({ ok: true, storeId: "store_g", settled: true })
      expect(written()).toMatchObject({ storeId: "store_g", status: "APPROVED", reviewReasons: [] })
    })

    it("keeps the note on a line that must set no price", async () => {
      loose(["no_store_match", "pack_shape"])
      expect(await setInvoiceStore("inv_1", "store_g")).toMatchObject({ settled: true })
      expect(written()).toMatchObject({ status: "MATCHED", reviewReasons: [{ kind: "pack_shape", message: "" }] })
    })

    it("takes the store but stays in review when something else is wrong", async () => {
      loose(["no_store_match"], { subtotal: 300, totalAmount: 300 })
      expect(await setInvoiceStore("inv_1", "store_g")).toEqual({ ok: true, storeId: "store_g", settled: false })
      expect(written()).toMatchObject({ storeId: "store_g", status: "REVIEW" })
    })

    it("goes back to having no store on undo, inside the account", async () => {
      loose(["pack_shape"], { storeId: "store_g", status: "MATCHED" })
      expect(await clearInvoiceStore("inv_1")).toEqual({ ok: true })
      const write = m(prisma.invoice.updateMany).mock.calls[0][0]
      expect(write.where).toMatchObject({ id: "inv_1", accountId: "acct_ours" })
      expect(write.data).toMatchObject({ storeId: null, status: "REVIEW", reviewReasons: [{ kind: "no_store_match" }, { kind: "pack_shape" }] })
    })

    it("cannot be approved before it has one", async () => {
      loose(["no_store_match"])
      expect(await setInvoiceReviewDecision("inv_1", "APPROVED")).toEqual({ ok: false, reason: "no-store" })
    })
  })
})
