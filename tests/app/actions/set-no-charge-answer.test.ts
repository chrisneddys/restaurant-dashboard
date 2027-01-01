/**
 * `setNoChargeAnswer`: did goods a bill lists at $0 come (#572)? "No" takes them
 * out of stock by setting the line's quantity to 0; the printed quantity is kept
 * in the answer, so changing or taking back the answer puts it back.
 */
import { beforeEach, expect, it, vi } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: (r: string) => r === "OWNER" }))
vi.mock("@/lib/cache/cached", () => ({ bustTags: vi.fn(), cached: (f: unknown) => f, stableKey: () => "" }))
vi.mock("@/lib/ingredient-cost", () => ({ recomputeCanonicalCost: vi.fn() }))
const prismaMock = vi.hoisted(() => ({
  prisma: {
    invoice: { findFirst: vi.fn(), update: vi.fn((a) => a) },
    invoiceLineItem: { update: vi.fn((a) => a) },
    $queryRaw: vi.fn(async () => []),
    $transaction: vi.fn(async (f: (tx: unknown) => unknown) => f(prismaMock.prisma)),
  },
}))
vi.mock("@/lib/prisma", () => prismaMock)

import { getServerSession } from "next-auth"
import { prisma } from "@/lib/prisma"
import { setNoChargeAnswer } from "@/app/actions/invoice-actions"

const m = (f: unknown) => f as ReturnType<typeof vi.fn>
const pack = { kind: "pack_shape", message: "x", lineNumbers: [2] }
const line = (over = {}) => ({ id: "l1", lineNumber: 1, productName: "ICE CREAM MIX", sku: "7087727", quantity: 6, unitPrice: 0, extendedPrice: 0, ...over })
const bill = (l: unknown, reviewReasons: unknown = [pack]) => m(prisma.invoice.findFirst).mockResolvedValue({ id: "i1", reviewReasons, lineItems: l ? [l] : [] })
const saved = () => m(prisma.invoice.update).mock.calls[0][0].data.reviewReasons
const quantity = () => m(prisma.invoiceLineItem.update).mock.calls[0][0].data

beforeEach(() => {
  vi.clearAllMocks()
  m(getServerSession).mockResolvedValue({ user: { accountId: "acct_ours", role: "OWNER" } })
})

it("keeps the answer beside the bill's other reasons, in this account only", async () => {
  bill(line())
  expect(await setNoChargeAnswer("i1", "l1", true)).toEqual({ ok: true })
  expect(m(prisma.invoice.findFirst).mock.calls[0][0].where).toMatchObject({ id: "i1", accountId: "acct_ours" })
  expect(saved()).toEqual([pack, expect.objectContaining({ kind: "no_charge", lineId: "l1", arrived: true, quantity: 6 })])
  expect(quantity()).toEqual({ quantity: 6 })
})

it("takes goods that never came out of stock, and puts them back when the answer changes", async () => {
  bill(line())
  await setNoChargeAnswer("i1", "l1", false)
  expect(quantity()).toEqual({ quantity: 0 })
  const answer = saved()
  vi.clearAllMocks()
  bill(line({ quantity: 0 }), answer)
  await setNoChargeAnswer("i1", "l1", null)
  expect(quantity()).toEqual({ quantity: 6 })
  expect(saved()).toEqual([pack])
})

it("refuses a line that was charged for, another bill's line, and anyone but an owner", async () => {
  bill(line({ unitPrice: 50, extendedPrice: 300 }))
  expect(await setNoChargeAnswer("i1", "l1", false)).toEqual({ ok: false, reason: "not-free" })
  bill(null)
  expect(await setNoChargeAnswer("i1", "other", false)).toEqual({ ok: false, reason: "not-found" })
  m(getServerSession).mockResolvedValue({ user: { accountId: "acct_ours", role: "MANAGER" } })
  expect(await setNoChargeAnswer("i1", "l1", false)).toEqual({ ok: false, reason: "forbidden" })
  expect(prisma.invoiceLineItem.update).not.toHaveBeenCalled()
})
