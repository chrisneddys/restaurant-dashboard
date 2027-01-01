import { heldReasons } from "@/lib/counter/no-charge"
import { prisma } from "@/lib/prisma"
import { sendEmail } from "@/lib/checks/email"
import { shortStoreName } from "@/lib/checks/names"
import { invoiceCheckEmail, type InvoiceToCheck } from "@/lib/invoice-check-email"
import { dashboardBaseUrl } from "@/lib/inventory/weekly-email-send"
import { normalizeVendorName } from "@/lib/vendor-normalize"

/**
 * Email the owners about the invoices this sync run filed for review. `ids`
 * are the rows this run created, so an invoice is written about once, when it
 * lands, and never again. One read of the invoices, one of who wants them.
 */
export async function emailInvoicesToCheck(accountId: string, ids: string[]): Promise<{ sent: number; reason?: string }> {
  if (ids.length === 0) return { sent: 0 }
  const rows = await prisma.invoice.findMany({
    where: {
      accountId,
      id: { in: ids },
      OR: [
        { status: "REVIEW" },
        // Set aside, not held: the first bill from a sender we don't know. If
        // it is a real new supplier, nobody would ever hear of it (#450).
        { status: "REJECTED", reviewReasons: { array_contains: [{ kind: "not_a_supplier" }] } },
        { status: "REJECTED", reviewReasons: { array_contains: [{ kind: "junk_mail" }] } },
      ],
    },
    select: {
      id: true, vendorName: true, invoiceNumber: true, invoiceDate: true, totalAmount: true, reviewReasons: true,
      store: { select: { name: true } },
    },
    orderBy: { totalAmount: "desc" },
  })
  if (rows.length === 0) return { sent: 0 }
  const owners = await prisma.user.findMany({ where: { accountId, role: "OWNER", notifyInvoices: true, removedAt: null }, select: { email: true } })
  const base = dashboardBaseUrl()
  if (owners.length === 0) return { sent: 0, reason: "nobody has Invoice review on" }
  if (base === "") return { sent: 0, reason: "NEXTAUTH_URL is not set, so the buttons would go nowhere" }

  const list: InvoiceToCheck[] = rows.map((r) => ({
    id: r.id,
    vendor: normalizeVendorName(r.vendorName),
    number: r.invoiceNumber,
    store: r.store ? shortStoreName(r.store.name) : null,
    day: r.invoiceDate ? r.invoiceDate.toISOString().slice(0, 10) : null,
    total: r.totalAmount,
    reasons: kindsOf(r.reviewReasons),
  }))
  const res = await sendEmail({ to: owners.map((o) => o.email), ...invoiceCheckEmail(list, base) })
  return res.ok ? { sent: list.length } : { sent: 0, reason: res.reason }
}

function kindsOf(json: unknown): string[] {
  return heldReasons(json).flatMap((r) => (typeof r === "object" && r !== null && typeof (r as { kind?: unknown }).kind === "string" ? [(r as { kind: string }).kind] : []))
}
