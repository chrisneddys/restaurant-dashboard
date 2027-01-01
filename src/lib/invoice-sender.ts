import { prisma } from "@/lib/prisma"
import { PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/** Counted bills with a known sender a vendor needs before a new one is asked about. */
export const SENDER_MIN_BILLS = 8

/** Vendors one personal address has to have sent counted bills for to be read as someone forwarding. */
const FORWARDER_MIN_VENDORS = 3

/** Mail hosts anyone can open an address at: there the whole address is the sender. */
const SHARED_HOSTS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com",
  "aol.com", "icloud.com", "me.com", "mac.com", "proton.me", "protonmail.com", "gmx.com", "mail.com", "zoho.com", "onmicrosoft.com",
])

/** Who an address is, for comparing: its company ("billing@la.sysco.com" is "sysco.com"), or itself at a shared host. */
export function senderKey(address: string | null | undefined): string | null {
  const a = address?.trim().toLowerCase() ?? ""
  const at = a.lastIndexOf("@")
  if (at < 1) return null
  const company = a.slice(at + 1).split(".").slice(-2).join(".")
  if (!company.includes(".")) return null
  return SHARED_HOSTS.has(company) ? a : company
}

export type SenderHistory = {
  /** vendor key -> who has sent its counted bills, and how many bills that is. */
  byVendor: ReadonlyMap<string, { senders: ReadonlySet<string>; bills: number }>
  /** The account's own people and their company, who forward bills, as `senderKey` says them. */
  own: ReadonlySet<string>
}

/** Who has sent each vendor's counted bills, and the account's own addresses. Two reads, side by side. */
export async function loadSenderHistory(accountId: string, mailbox: string | undefined): Promise<SenderHistory> {
  const [groups, people] = await Promise.all([
    prisma.invoice.groupBy({
      by: ["vendorName", "senderEmail"],
      where: { accountId, status: { in: [...PRICED_INVOICE_STATUSES] }, senderEmail: { not: null } },
      _count: { _all: true },
    }),
    prisma.user.findMany({ where: { accountId, removedAt: null }, select: { email: true } }),
  ])
  const own = new Set([mailbox, ...people.map((p) => p.email)].flatMap((e) => senderKey(e) ?? []))
  // Someone writing from a personal address with several vendors' counted bills is a person here, forwarding.
  const vendorsOf = new Map<string, Set<string>>()
  for (const g of groups) {
    const key = senderKey(g.senderEmail)
    if (key?.includes("@")) vendorsOf.set(key, (vendorsOf.get(key) ?? new Set<string>()).add(vendorMatchKey(g.vendorName)))
  }
  for (const [key, vendors] of vendorsOf) if (vendors.size >= FORWARDER_MIN_VENDORS) own.add(key)
  const byVendor = new Map<string, { senders: Set<string>; bills: number }>()
  for (const g of groups) {
    const key = senderKey(g.senderEmail)
    // A forward says nothing about where the vendor itself writes from.
    if (key === null || own.has(key)) continue
    const vendor = vendorMatchKey(g.vendorName)
    const was = byVendor.get(vendor) ?? { senders: new Set<string>(), bills: 0 }
    was.senders.add(key)
    was.bills += g._count._all
    byVendor.set(vendor, was)
  }
  return { byVendor, own }
}

/** Whether this bill came from someone who has never sent this vendor's bills. Never before the vendor has `SENDER_MIN_BILLS`. */
export function isNewSender(history: SenderHistory, vendorName: string, senderEmail: string | null): boolean {
  const known = history.byVendor.get(vendorMatchKey(vendorName))
  if (!known || known.bills < SENDER_MIN_BILLS) return false
  const key = senderKey(senderEmail)
  return key === null || !(history.own.has(key) || known.senders.has(key))
}
