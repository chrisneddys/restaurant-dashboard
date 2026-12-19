// The vendor's own customer number as a second witness for an invoice's store.
//
// Sysco names the customer account in every emailed file
// ("INV-OpCo045-202208-145606278.pdf"), one account per store. On 2026-12-16
// the first invoice from the Van Nuys account (202208, "SHERMAN") was read
// with Hollywood's address and booked to Hollywood (#411): the address was
// the only thing that picked a store, so a misread moved a whole delivery.
//
// Rules, from what this account's own settled invoices say:
//   - an account that has only ever belonged to one store is that store. If
//     the address picks another store, the invoice is held with one question
//     ("which store?"), never moved on a guess either way. With no address
//     match at all, the account picks the store.
//   - an account seen for the first time, whose address lands on a store that
//     already has a different account with this vendor, is held the same way:
//     a new account is usually a new store.
// Settled means the owner approved it (APPROVED wins) or the sync verified it
// (MATCHED) at least twice: one MATCHED invoice is not proof, or the #411
// misread itself would teach that the Van Nuys account is Hollywood's. An
// account found at two stores says nothing.
//
// Pure — no Prisma — so the sync route and its tests read one rule.

const ACCOUNT_RE = /OpCo(\d+)-(\d+)-/i

export interface VendorAccount {
  /** The vendor's operating company, e.g. "045" for Sysco Los Angeles. */
  opco: string
  /** The customer number, e.g. "202208". */
  account: string
}

/** The vendor account named in an emailed file name or subject, if any. */
export function parseVendorAccount(...texts: Array<string | null | undefined>): VendorAccount | null {
  for (const t of texts) {
    const m = t ? ACCOUNT_RE.exec(t) : null
    if (m) return { opco: m[1], account: m[2] }
  }
  return null
}

export interface SettledInvoice {
  attachmentName: string | null
  storeId: string | null
  status: string
}

export interface AccountStores {
  /** account key -> the one store it belongs to (absent when unknown or split). */
  storeOf: Map<string, string>
  /** opco -> store -> accounts seen at that store. */
  accountsAt: Map<string, Map<string, Set<string>>>
}

const key = (a: VendorAccount) => `${a.opco}-${a.account}`

/** Learn account -> store from settled invoices (APPROVED over MATCHED). */
export function learnAccountStores(rows: SettledInvoice[]): AccountStores {
  const approved = new Map<string, Set<string>>()
  const matched = new Map<string, Map<string, number>>()
  const accountsAt = new Map<string, Map<string, Set<string>>>()
  for (const r of rows) {
    if (!r.storeId) continue
    const a = parseVendorAccount(r.attachmentName)
    if (!a) continue
    const k = key(a)
    if (r.status === "APPROVED") {
      if (!approved.has(k)) approved.set(k, new Set())
      approved.get(k)!.add(r.storeId)
    } else if (r.status === "MATCHED") {
      if (!matched.has(k)) matched.set(k, new Map())
      const counts = matched.get(k)!
      counts.set(r.storeId, (counts.get(r.storeId) ?? 0) + 1)
    }
  }
  const storeOf = new Map<string, string>()
  for (const k of new Set([...approved.keys(), ...matched.keys()])) {
    const stores =
      approved.get(k) ??
      new Set([...(matched.get(k) ?? new Map<string, number>())].filter(([, n]) => n >= 2).map(([s]) => s))
    if (stores.size === 0) continue
    if (stores.size === 1) storeOf.set(k, [...stores][0])
    const [opco, account] = k.split("-")
    if (!accountsAt.has(opco)) accountsAt.set(opco, new Map())
    const byStore = accountsAt.get(opco)!
    for (const s of stores) {
      if (!byStore.has(s)) byStore.set(s, new Set())
      byStore.get(s)!.add(account)
    }
  }
  return { storeOf, accountsAt }
}

export type AccountCheck =
  | { kind: "none" }
  /** No address match; the account names the store. */
  | { kind: "use-account"; storeId: string }
  /** The account and the address disagree, or a new account lands on a store with another. */
  | { kind: "hold"; storeId: string; message: string }

/**
 * Check the address's store against the vendor account on the file.
 * `storeName` turns an id into words for the held invoice's question.
 */
export function checkVendorAccount(
  account: VendorAccount | null,
  addressStoreId: string | null,
  learned: AccountStores,
  storeName: (id: string) => string,
): AccountCheck {
  if (!account) return { kind: "none" }
  const known = learned.storeOf.get(key(account))
  if (known) {
    if (!addressStoreId) return { kind: "use-account", storeId: known }
    if (known === addressStoreId) return { kind: "none" }
    return {
      kind: "hold",
      storeId: addressStoreId,
      message:
        `The delivery address points to ${storeName(addressStoreId)}, but this vendor's account ` +
        `${account.account} has only ever delivered to ${storeName(known)}. Confirm which store it went to.`,
    }
  }
  if (!addressStoreId) return { kind: "none" }
  const seenAccounts = learned.accountsAt.get(account.opco)?.get(addressStoreId)
  if (seenAccounts && seenAccounts.size > 0 && !seenAccounts.has(account.account)) {
    const others = [...seenAccounts].join(", ")
    return {
      kind: "hold",
      storeId: addressStoreId,
      message:
        `First invoice from this vendor's account ${account.account}. The delivery address points to ` +
        `${storeName(addressStoreId)}, which already gets its deliveries on account ${others}; a new ` +
        "account is usually a new store. Confirm which store it went to.",
    }
  }
  return { kind: "none" }
}
