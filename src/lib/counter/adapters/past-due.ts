import { prisma } from "@/lib/prisma"
import { isUnproven } from "@/lib/invoice-identity"
import { logger } from "@/lib/logger"
import { pastDueNotices, type PastDueNotice } from "@/lib/counter/past-due"

/**
 * The account's "Past Due" emails by bill, or those about one bill number. Read
 * over every store and status, because the copy that carries the notice is set
 * aside and may name no store. Junk mail and a sender we do not know are left
 * out: anyone can write "Past Due" on a real bill number. A failure costs the note, not the page.
 */
export async function loadPastDue(accountId: string, invoiceNumber?: string): Promise<Map<string, PastDueNotice>> {
  try {
    const emails = await prisma.invoice.findMany({
      where: {
        accountId,
        emailSubject: { contains: "past", mode: "insensitive" },
        ...(invoiceNumber === undefined ? {} : { invoiceNumber: { equals: invoiceNumber.trim(), mode: "insensitive" as const } }),
      },
      select: { vendorName: true, invoiceNumber: true, emailSubject: true, emailReceivedAt: true, status: true, reviewReasons: true },
    })
    return pastDueNotices(emails.filter((e) => !isUnproven(e.status, e.reviewReasons)))
  } catch (err) {
    logger.error("[invoices] could not read past due notices", err)
    return new Map()
  }
}
