import "server-only"
import { shortStoreName } from "@/lib/checks/names"
import { normalizeVendorName } from "@/lib/vendor-normalize"

/**
 * The names the owner is likely to say, so recognition spells them the way
 * the data does: the account's store names, its vendors and its best-selling
 * menu items.
 *
 * Scoped by `accountId` at every query (the tenancy boundary — see
 * `src/lib/auth-scope.ts`): stores by `accountId`, menu items through
 * `store: { accountId }`.
 *
 * Kept off the critical path: the result is held per account for ten
 * minutes, and a failure returns the store names alone (or nothing) rather
 * than holding up the mic. Names change rarely; a voice start must not wait
 * on a 30-day aggregate every time.
 */

export interface VocabularyDb {
  store: {
    findMany(args: {
      where: { accountId: string; isActive: boolean }
      select: { name: true }
    }): Promise<{ name: string }[]>
  }
  invoice: {
    groupBy(args: unknown): Promise<unknown>
  }
  otterMenuItem: {
    groupBy(args: unknown): Promise<unknown>
  }
}

const TTL_MS = 10 * 60_000
const TOP_ITEMS = 40
const TOP_VENDORS = 15
const VENDOR_LOOKBACK_DAYS = 120
const LOOKBACK_DAYS = 30
const cache = new Map<string, { at: number; words: string[] }>()

export async function loadVoiceVocabulary(db: VocabularyDb, accountId: string): Promise<string[]> {
  const hit = cache.get(accountId)
  if (hit && Date.now() - hit.at < TTL_MS) return hit.words

  let failed = false
  const fail = <T,>(empty: T) => () => {
    failed = true
    return empty
  }
  const since = new Date(Date.now() - LOOKBACK_DAYS * 86_400_000)
  const [stores, vendors, items] = await Promise.all([
    db.store
      .findMany({ where: { accountId, isActive: true }, select: { name: true } })
      .catch(fail([] as { name: string }[])),
    (
      db.invoice.groupBy({
        by: ["vendorName"],
        where: { accountId, invoiceDate: { gte: new Date(Date.now() - VENDOR_LOOKBACK_DAYS * 86_400_000) } },
        _count: { _all: true },
        orderBy: { _count: { vendorName: "desc" } },
        take: TOP_VENDORS,
      }) as Promise<{ vendorName: string }[]>
    ).catch(fail([] as { vendorName: string }[])),
    (
      db.otterMenuItem.groupBy({
        by: ["itemName"],
        where: { isModifier: false, date: { gte: since }, store: { accountId } },
        _sum: { fpQuantitySold: true },
        orderBy: { _sum: { fpQuantitySold: "desc" } },
        take: TOP_ITEMS,
      }) as Promise<{ itemName: string }[]>
    ).catch(fail([] as { itemName: string }[])),
  ])

  // "Glendale", as it is said, not "Chris N Eddys - Glendale".
  const words = [
    ...new Set([
      ...stores.map((s) => shortStoreName(s.name)),
      ...vendors.map((v) => normalizeVendorName(v.vendorName)),
      ...items.map((i) => i.itemName),
    ]),
  ]
  // A failed read is not remembered: the next start tries again.
  if (!failed) cache.set(accountId, { at: Date.now(), words })
  return words
}

/** Test seam. */
export function clearVoiceVocabularyCache(): void {
  cache.clear()
}
