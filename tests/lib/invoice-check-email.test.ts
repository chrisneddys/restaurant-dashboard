import { beforeEach, describe, expect, it, vi } from "vitest"

const { invoices, users, send } = vi.hoisted(() => ({ invoices: vi.fn(), users: vi.fn(), send: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { invoice: { findMany: invoices }, user: { findMany: users } } }))
vi.mock("@/lib/checks/email", async (orig) => ({ ...(await orig<object>()), sendEmail: send }))

import { invoiceCheckEmail, SHOWN, type InvoiceToCheck } from "@/lib/invoice-check-email"
import { emailInvoicesToCheck } from "@/lib/invoice-check-send"

const inv = (id: string, o: Partial<InvoiceToCheck> = {}): InvoiceToCheck => ({ id, vendor: "Sysco", number: "40314", store: "Hollywood", day: "2026-12-17", total: 1096, reasons: ["line_math"], ...o })

describe("the email", () => {
  it("opens the exact invoice, and says why", () => {
    const m = invoiceCheckEmail([inv("abc")], "https://x.test/")
    expect(m.subject).toBe("Needs a look: Sysco #40314")
    expect(m.html).toContain('href="https://x.test/dashboard/invoices/abc"')
    expect(m.html).not.toContain('href="https://x.test/dashboard/invoices"')
    expect(m.text).toContain("Hollywood, Thu Dec 17, $1,096.00")
    expect(m.text).toContain("don't match its total")
  })

  it("gives each its own button and counts the ones it leaves out", () => {
    const m = invoiceCheckEmail(Array.from({ length: SHOWN + 2 }, (_, i) => inv(`i${i}`)), "https://x.test")
    expect(m.html.match(/Check this invoice/g)).toHaveLength(SHOWN)
    expect(m.html).toContain("and 2 more to look at")
  })

  it("escapes what a vendor printed", () => {
    expect(invoiceCheckEmail([inv("a", { vendor: "<b>X</b>" })], "https://x.test").html).not.toContain("<b>X</b>")
  })
})

describe("who gets it", () => {
  beforeEach(() => {
    vi.stubEnv("NEXTAUTH_URL", "https://x.test")
    invoices.mockReset().mockResolvedValue([{ id: "a", vendorName: "SYSCO", invoiceNumber: "1", invoiceDate: null, totalAmount: 0, reviewReasons: [{ kind: "unreadable_pdf" }], store: null }])
    users.mockReset().mockResolvedValue([{ email: "o@x.test" }])
    send.mockReset().mockResolvedValue({ ok: true })
  })

  it("asks only for this account's invoices in review, and owners with the switch on", async () => {
    expect(await emailInvoicesToCheck("acc", ["a"])).toEqual({ sent: 1 })
    expect(invoices.mock.calls[0][0].where).toEqual({
      accountId: "acc",
      id: { in: ["a"] },
      // A bill set aside because its sender is new is still a bill to look at (#450).
      OR: [{ status: "REVIEW" }, { status: "REJECTED", reviewReasons: { array_contains: [{ kind: "not_a_supplier" }] } }, { status: "REJECTED", reviewReasons: { array_contains: [{ kind: "junk_mail" }] } }],
    })
    expect(users.mock.calls[0][0].where).toEqual({ accountId: "acc", role: "OWNER", notifyInvoices: true, removedAt: null })
    expect(send.mock.calls[0][0].to).toEqual(["o@x.test"])
  })

  it("sends nothing when nothing needs checking or nobody wants it", async () => {
    expect(await emailInvoicesToCheck("acc", [])).toEqual({ sent: 0 })
    invoices.mockResolvedValueOnce([])
    await emailInvoicesToCheck("acc", ["a"])
    users.mockResolvedValueOnce([])
    await emailInvoicesToCheck("acc", ["a"])
    expect(send).not.toHaveBeenCalled()
  })
})
