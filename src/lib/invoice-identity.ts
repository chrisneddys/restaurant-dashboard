import { prisma } from "@/lib/prisma"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/**
 * What makes two stored invoices the same bill: vendor (by match key, so
 * "Sysco" and "Sysco Los Angeles, Inc." agree), invoice number, total, and
 * whether it is a return. The email it came in does not count — a bill can
 * arrive more than once. Seen on this account: a forwarded copy (Sysco
 * 945828794, IFS H12702-00) and KEVIDKO's payment receipt, which carries the
 * bill again (376528, 378460).
 *
 * The total is part of the key because a credit memo can reuse its bill's
 * number; the store and date because a short or recycled number on a
 * standing order could otherwise collide across stores or weeks. Null when
 * the number is too thin to identify a bill (empty, under 4 characters, or
 * no digits at all, like an extractor's "N/A"): better to store a duplicate
 * than to drop a real bill.
 *
 * Pass `invoiceDate: null` for a bill whose PDF printed no date: the sync
 * dates those by the email's arrival, which differs between two copies of
 * the same bill, so the date cannot be part of what makes them the same.
 * `loadInvoiceIdentities` stores both the dated and the dateless key.
 */
export function invoiceIdentityKey(inv: {
  vendorName: string
  invoiceNumber: string | null | undefined
  totalAmount: number
  isReturn?: boolean | null
  storeId?: string | null
  invoiceDate?: Date | null
}): string | null {
  const number = (inv.invoiceNumber ?? "").trim().toLowerCase()
  if (number.length < 4 || !/\d/.test(number)) return null
  return [
    vendorMatchKey(inv.vendorName),
    number,
    inv.totalAmount.toFixed(2),
    inv.isReturn ? "return" : "bill",
    inv.storeId ?? "",
    inv.invoiceDate ? inv.invoiceDate.toISOString().slice(0, 10) : "",
  ].join("::")
}

/**
 * The same bill under two readings of its vendor's name (#516: one paper read
 * once as "Boar's Head" and once as "Premier Deli Services, Inc."), which the
 * key above calls two bills. Leaves the vendor out, so it asks for more
 * instead: a printed date, a store and a real total must all be there and
 * agree. Null when any is missing.
 */
export function anyVendorIdentityKey(inv: Parameters<typeof invoiceIdentityKey>[0]): string | null {
  if (!inv.invoiceDate || !inv.storeId || inv.totalAmount === 0) return null
  const key = invoiceIdentityKey({ ...inv, vendorName: "" })
  return key ? `any-vendor${key}` : null
}

/** Identity keys of the account's invoices that share one of these numbers. */
export async function loadInvoiceIdentities(
  accountId: string,
  invoiceNumbers: Array<string | null | undefined>
): Promise<Set<string>> {
  const numbers = [...new Set(invoiceNumbers.filter((n): n is string => !!n?.trim()))]
  if (numbers.length === 0) return new Set()
  const rows = await prisma.invoice.findMany({
    where: { accountId, invoiceNumber: { in: numbers } },
    select: {
      vendorName: true,
      invoiceNumber: true,
      totalAmount: true,
      isReturn: true,
      storeId: true,
      invoiceDate: true,
      status: true,
      reviewReasons: true,
    },
  })
  const out = new Set<string>()
  for (const r of rows) {
    // Junk mail set aside is not a bill anything can be a copy of: a made-up
    // one that arrived first would push the real bill out.
    // Nor is a bill still held because its sender is new.
    if (isUnproven(r.status, r.reviewReasons)) continue
    const key = invoiceIdentityKey(r)
    if (key) out.add(key)
    const dateless = invoiceIdentityKey({ ...r, invoiceDate: null })
    if (dateless) out.add(dateless)
    // A rejected bill with another vendor's name is no original to be a copy of.
    const anyVendor = r.status === "REJECTED" ? null : anyVendorIdentityKey(r)
    if (anyVendor) out.add(anyVendor)
  }
  return out
}

/** Set aside as junk, or not approved since a new sender sent it: nothing another bill can be a copy of. */
export function isUnproven(status: string, reasons: unknown): boolean {
  const has = (kind: string) => Array.isArray(reasons) && reasons.some((r) => typeof r === "object" && r !== null && "kind" in r && r.kind === kind)
  return (status === "REJECTED" && has("junk_mail")) || (status !== "APPROVED" && has("new_sender"))
}

/** Bills held because a new sender sent them, among these numbers. */
export async function loadHeldBySender(accountId: string, invoiceNumbers: Array<string | null | undefined>) {
  const numbers = [...new Set(invoiceNumbers.filter((n): n is string => !!n?.trim()))]
  if (numbers.length === 0) return []
  return prisma.invoice.findMany({
    where: { accountId, invoiceNumber: { in: numbers }, status: "REVIEW", reviewReasons: { array_contains: [{ kind: "new_sender" }] } },
    select: { id: true, vendorName: true, invoiceNumber: true, totalAmount: true, isReturn: true, storeId: true, invoiceDate: true },
  })
}

export type BillWithLines = Parameters<typeof invoiceIdentityKey>[0] & {
  lineItems: ReadonlyArray<{ extendedPrice: number | null }>
}
export type StoredBill = BillWithLines & { id: string }

/** The account's counted bills that share one of these numbers, with what each line came to. */
export async function loadBillsByNumber(
  accountId: string,
  invoiceNumbers: Array<string | null | undefined>,
): Promise<StoredBill[]> {
  const numbers = [...new Set(invoiceNumbers.filter((n): n is string => !!n?.trim()))]
  if (numbers.length === 0) return []
  const rows = await prisma.invoice.findMany({
    where: { accountId, invoiceNumber: { in: numbers }, status: { not: "REJECTED" } },
    select: {
      id: true,
      status: true,
      reviewReasons: true,
      vendorName: true,
      invoiceNumber: true,
      totalAmount: true,
      isReturn: true,
      storeId: true,
      invoiceDate: true,
      lineItems: { select: { extendedPrice: true } },
    },
  })
  return rows.filter((r) => !isUnproven(r.status, r.reviewReasons))
}

/**
 * The stored bill this one is a corrected copy of, or null (#555): the same
 * vendor, number, store, printed date and direction, another total, and at
 * least half of the lines (of whichever copy has more) for the same money.
 * A number shared by two bills with mostly different lines stays two bills.
 *
 * `invoiceDate` must be the date printed on the bill, not the email's.
 */
export function correctedOriginal(inv: BillWithLines, stored: readonly StoredBill[]): StoredBill | null {
  if (!inv.invoiceDate || !inv.storeId) return null
  const key = invoiceIdentityKey({ ...inv, totalAmount: 0 })
  if (!key) return null
  for (const s of stored) {
    if (invoiceIdentityKey({ ...s, totalAmount: 0 }) !== key) continue
    if (s.totalAmount.toFixed(2) === inv.totalAmount.toFixed(2)) continue
    if (shareHalfTheirLines(inv.lineItems, s.lineItems)) return s
  }
  return null
}

function shareHalfTheirLines(a: BillWithLines["lineItems"], b: BillWithLines["lineItems"]): boolean {
  const cents = (l: { extendedPrice: number | null }) => Math.round((Number(l.extendedPrice) || 0) * 100)
  const mine = a.map(cents).filter((c) => c !== 0)
  const left = b.map(cents).filter((c) => c !== 0)
  const longer = Math.max(mine.length, left.length)
  if (longer === 0) return false
  let same = 0
  for (const c of mine) {
    const at = left.indexOf(c)
    if (at === -1) continue
    left.splice(at, 1)
    same++
  }
  return same * 2 >= longer
}
