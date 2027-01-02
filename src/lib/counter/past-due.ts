import { plural } from "@/lib/counter/format"
import { shortDay } from "@/lib/counter/when"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/**
 * "Past Due" emails (#586). A vendor that is still waiting to be paid sends the
 * bill again under that subject. The sync rightly sets the copy aside, so the
 * notice has to be said on the bill itself. Payments aren't tracked here: this
 * is only ever what the vendor said, never that the bill is unpaid.
 *
 * "It's handled" is kept on the bill as a `past_due_handled` entry of
 * `reviewReasons`, with the time of the notice it answers, so a later notice
 * asks again. Like `no_charge` it is not a reason to check the bill: readers of
 * those take `heldReasons`.
 */
export const PAST_DUE_HANDLED = "past_due_handled" as const

/** A subject that opens with "Past Due", as sent or forwarded. */
export const isPastDueSubject = (subject: string | null): boolean => /^\s*(?:(?:re|fwd?)\s*:\s*)*past[\s-]*due\b/i.test(subject ?? "")

/** The newest notice about one bill, and how many there were. */
export interface PastDueNotice {
  at: Date
  count: number
}

/** Vendor and number together, so a notice never lands on another vendor's bill. Null for a number too thin to name one bill, as in `invoiceIdentityKey`. */
export function pastDueKey(vendorName: string, invoiceNumber: string | null): string | null {
  const number = invoiceNumber?.trim().toLowerCase()
  return number && number.length >= 4 && /\d/.test(number) ? `${vendorMatchKey(vendorName)}|${number}` : null
}

export function pastDueNotices(
  emails: Iterable<{ vendorName: string; invoiceNumber: string | null; emailSubject: string | null; emailReceivedAt: Date | null }>,
): Map<string, PastDueNotice> {
  const out = new Map<string, PastDueNotice>()
  for (const e of emails) {
    const key = pastDueKey(e.vendorName, e.invoiceNumber)
    if (!key || !e.emailReceivedAt || !isPastDueSubject(e.emailSubject)) continue
    const before = out.get(key)
    out.set(key, {
      at: before && before.at > e.emailReceivedAt ? before.at : e.emailReceivedAt,
      count: (before?.count ?? 0) + 1,
    })
  }
  return out
}

/** Whether the owner has said this notice is handled. A newer one is not. */
export function isPastDueHandled(reviewReasons: unknown, notice: PastDueNotice): boolean {
  if (!Array.isArray(reviewReasons)) return false
  return reviewReasons.some(
    (r) =>
      r && typeof r === "object" && "kind" in r && r.kind === PAST_DUE_HANDLED &&
      "noticeAt" in r && typeof r.noticeAt === "string" && Date.parse(r.noticeAt) >= notice.at.getTime(),
  )
}

/** "Their notice came Jan 1." or "They have sent 3 notices, the newest on Jan 1." */
export function noticeWords(n: PastDueNotice): string {
  return n.count === 1 ? `Their notice came ${shortDay(n.at)}.` : `They have sent ${plural(n.count, "notice")}, the newest on ${shortDay(n.at)}.`
}
