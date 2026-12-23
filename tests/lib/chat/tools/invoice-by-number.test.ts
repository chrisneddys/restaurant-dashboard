/*
 * "Show the invoice details for invoice 145623456", asked live on 2026-12-23
 * right after the chat had named that number itself, answered "I couldn't find
 * that invoice by ID". Two rows carry the number: the bill and a refused copy.
 */
import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { getInvoiceById } from "@/lib/chat/tools/invoices"
import type { ChatToolContext } from "@/lib/chat/tools/types"

type Row = { id: string; accountId: string; invoiceNumber: string; vendorName: string; status: string; day: string }

const full = (r: Row) => ({
  ...r,
  invoiceDate: new Date(`${r.day}T00:00:00Z`),
  storeId: "gl",
  subtotal: null,
  taxAmount: null,
  totalAmount: 827.45,
  store: { name: "Glendale" },
  lineItems: [],
})

/** Newest first, as the query asks for. */
function ctxWith(rows: Row[]) {
  const invoice = {
    findFirst: async ({ where }: { where: { id: string; accountId: string } }) => {
      const r = rows.find((x) => x.id === where.id && x.accountId === where.accountId)
      return r ? full(r) : null
    },
    findMany: async ({ where }: { where: { accountId: string; invoiceNumber: { equals: string } } }) =>
      rows
        .filter((x) => x.accountId === where.accountId && x.invoiceNumber.toLowerCase() === where.invoiceNumber.equals.toLowerCase())
        .map(full),
  }
  return { ownerId: "u1", accountId: "acct-A", prisma: { invoice } as never } as ChatToolContext
}

const bill: Row = { id: "bill", accountId: "acct-A", invoiceNumber: "145623456", vendorName: "Sysco", status: "MATCHED", day: "2026-12-21" }

describe("getInvoiceById given a printed number", () => {
  it.each(["145623456", "#145623456", " 145623456 "])("opens the bill for %j, not its refused copy", async (id) => {
    const out = await getInvoiceById.execute({ id }, ctxWith([{ ...bill, id: "copy", status: "REJECTED" }, bill]))
    expect(out).toMatchObject({ invoiceId: "bill", status: "MATCHED", totalAmount: 827.45 })
    expect(out).not.toHaveProperty("sameNumber")
  })

  it("still opens by id, and shows a refused invoice when that is all there is", async () => {
    const copy = { ...bill, id: "copy", status: "REJECTED" }
    expect(await getInvoiceById.execute({ id: "bill" }, ctxWith([bill]))).toMatchObject({ invoiceId: "bill" })
    expect(await getInvoiceById.execute({ id: "145623456" }, ctxWith([copy]))).toMatchObject({ invoiceId: "copy", status: "REJECTED" })
  })

  it("names the other invoices when two vendors use one number", async () => {
    const out = await getInvoiceById.execute({ id: "145623456" }, ctxWith([bill, { ...bill, id: "v", vendorName: "Vitco", day: "2026-11-02" }]))
    expect(out).toMatchObject({ invoiceId: "bill", sameNumber: [{ invoiceId: "v", vendor: "Vitco", date: "2026-11-02" }] })
  })

  it("never opens another account's invoice", async () => {
    expect(await getInvoiceById.execute({ id: "145623456" }, ctxWith([{ ...bill, accountId: "acct-B" }]))).toBeNull()
  })
})
