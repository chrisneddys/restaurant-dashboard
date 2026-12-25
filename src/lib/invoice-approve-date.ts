import { businessDay } from "@/lib/counter/business-date"

/**
 * The date an approved bill is booked on when it has none: the day its email
 * arrived, which is what the sync gives a bill with no date printed on it. A
 * bill whose date was read wrong is held with the date left empty; approved
 * that way it would be missing from every month's spend. Empty when the bill
 * already has a date, or no email date is on file.
 */
export function approvedBillDate(bill: { invoiceDate: Date | null; emailReceivedAt: Date | null }): { invoiceDate?: Date } {
  if (bill.invoiceDate || !bill.emailReceivedAt) return {}
  return { invoiceDate: new Date(`${businessDay(bill.emailReceivedAt)}T00:00:00.000Z`) }
}
