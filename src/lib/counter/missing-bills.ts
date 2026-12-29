/**
 * "This store has stopped getting bills for something it always buys." The one
 * place that decides it, for Invoices > Needs you.
 *
 * A bill that never arrives makes food cost look low and leaves more on the
 * shelf in Inventory than there is. The app cannot know why there is none, so
 * the words are "looks missing" and "worth asking".
 *
 * Judged per store and item name: tomatoes from Sysco and from Vitco are the
 * same tomatoes, so changing vendor is not a missing bill. An item speaks up
 * when it was billed on at least `MIN_BILL_DAYS` days in `HISTORY_DAYS`, and
 * the wait since the last one is now longer than any wait in that time. Days
 * the store was closed are not waited. After `GIVE_UP_DAYS` it is something the
 * store stopped buying, not a bill to ask for.
 */

/** How far back a store's habit is read. */
export const MISSING_HISTORY_DAYS = 90
const MIN_BILL_DAYS = 6
const GIVE_UP_DAYS = 30
const DAY = 86_400_000

/** One item on one bill. */
export type BilledItem = {
  storeId: string
  /** What an owner calls it: the name it is judged under. */
  item: string
  vendor: string
  /** The day on the bill, at UTC midnight. */
  day: number
}

export type MissingBill = {
  storeId: string
  /** Who billed it last. */
  vendor: string
  /** Longest wait first. */
  items: { name: string; /** Open days since the last bill. */ since: number; /** The usual wait. */ every: number }[]
}

const SUPPLY_CATEGORY = /paper|suppl|clean|chemical|equipment|packag|disposable|smallware/i

/** Food and drink only: a foam box that stops coming is a change of product. */
export function isSupplyItem(category: string | null): boolean {
  return category !== null && SUPPLY_CATEGORY.test(category)
}

export function missingBills(input: {
  billed: readonly BilledItem[]
  /** `storeId|YYYY-MM-DD` a store was marked closed. */
  closed: ReadonlySet<string>
  /** Today, at UTC midnight. */
  today: number
}): MissingBill[] {
  const { closed, today } = input
  const from = today - MISSING_HISTORY_DAYS * DAY
  const groups = new Map<string, { storeId: string; name: string; vendorAt: Map<number, string> }>()
  for (const b of input.billed) {
    if (b.day < from || b.day > today) continue
    const key = `${b.storeId}|${b.item.toLowerCase()}`
    const g = groups.get(key) ?? { storeId: b.storeId, name: b.item, vendorAt: new Map<number, string>() }
    g.vendorAt.set(b.day, b.vendor)
    groups.set(key, g)
  }

  /** Days waited from one day to the next, the closed ones between them left out. */
  const wait = (storeId: string, a: number, b: number) => {
    let n = Math.round((b - a) / DAY)
    for (let d = a + DAY; d < b; d += DAY) if (closed.has(`${storeId}|${new Date(d).toISOString().slice(0, 10)}`)) n--
    return n
  }

  const out = new Map<string, MissingBill>()
  for (const g of groups.values()) {
    const days = [...g.vendorAt.keys()].sort((a, b) => a - b)
    if (days.length < MIN_BILL_DAYS) continue
    const gaps = days.slice(1).map((d, i) => wait(g.storeId, days[i], d)).sort((a, b) => a - b)
    const last = days[days.length - 1]
    const since = wait(g.storeId, last, today)
    if (since <= gaps[gaps.length - 1] || since > GIVE_UP_DAYS) continue
    const vendor = g.vendorAt.get(last)!
    const key = `${g.storeId}|${vendor}`
    const row = out.get(key) ?? { storeId: g.storeId, vendor, items: [] }
    row.items.push({ name: g.name, since, every: gaps[Math.floor(gaps.length / 2)] })
    out.set(key, row)
  }
  return [...out.values()]
    .map((m) => ({ ...m, items: m.items.sort((a, b) => b.since - a.since || a.name.localeCompare(b.name)) }))
    .sort((a, b) => b.items[0].since - a.items[0].since)
}
