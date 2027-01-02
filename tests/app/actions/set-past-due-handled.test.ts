/**
 * `setPastDueHandled`: the owner has dealt with a vendor's past due email
 * (#586). It is kept beside the bill's other reasons and answers one notice.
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
import { setPastDueHandled } from "@/app/actions/invoice-actions"

const m = (f: unknown) => f as ReturnType<typeof vi.fn>
const pack = { kind: "pack_shape", message: "x", lineNumbers: [2] }
const free = { kind: "no_charge", message: "x", lineId: "l1", arrived: true, quantity: 6 }
const AT = "2027-01-01T18:04:33.000Z"
const bill = (reviewReasons: unknown) => m(prisma.invoice.findFirst).mockResolvedValue({ id: "i1", reviewReasons })
const saved = () => m(prisma.invoice.update).mock.calls.at(-1)![0].data

beforeEach(() => {
  vi.clearAllMocks()
  m(getServerSession).mockResolvedValue({ user: { accountId: "acct_ours", role: "OWNER" } })
})

it("keeps one answer beside the others, in this account only, and takes it back", async () => {
  bill([pack, free, { kind: "past_due_handled", message: "x", noticeAt: "2026-12-19T18:01:55.000Z" }])
  expect(await setPastDueHandled("i1", AT)).toEqual({ ok: true })
  expect(m(prisma.invoice.findFirst).mock.calls[0][0].where).toMatchObject({ id: "i1", accountId: "acct_ours" })
  expect(saved()).toEqual({ reviewReasons: [pack, free, expect.objectContaining({ kind: "past_due_handled", noticeAt: AT })] })
  bill(saved().reviewReasons)
  await setPastDueHandled("i1", null)
  expect(saved()).toEqual({ reviewReasons: [pack, free] })
})

it("refuses a date that is not one, a bill that is not there, and anyone but an owner", async () => {
  bill(null)
  expect(await setPastDueHandled("i1", "soon")).toEqual({ ok: false, reason: "bad-answer" })
  m(prisma.invoice.findFirst).mockResolvedValue(null)
  expect(await setPastDueHandled("i1", AT)).toEqual({ ok: false, reason: "not-found" })
  m(getServerSession).mockResolvedValue({ user: { accountId: "acct_ours", role: "MANAGER" } })
  expect(await setPastDueHandled("i1", AT)).toEqual({ ok: false, reason: "forbidden" })
  expect(prisma.invoice.update).not.toHaveBeenCalled()
})
