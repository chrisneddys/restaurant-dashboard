/**
 * How often a vendor delivers: the usual number of days between two delivery
 * days at the same store. The one place that works it out, for the Vendors
 * list and a vendor's own page.
 *
 * Two bills on one day are one delivery, and one vendor bringing three stores
 * their orders on the same Monday is not delivering daily. So days are counted
 * once per store, and gaps are only taken inside a store (#514).
 *
 * Null when no store has had two delivery days.
 */
export function deliveryCadence(deliveries: Iterable<{ storeId: string | null; date: Date | null }>): number | null {
  const byStore = new Map<string, Set<number>>()
  for (const d of deliveries) {
    if (!d.date) continue
    const key = d.storeId ?? ""
    const days = byStore.get(key) ?? new Set<number>()
    days.add(Math.floor(d.date.getTime() / 86_400_000))
    byStore.set(key, days)
  }
  const gaps: number[] = []
  for (const days of byStore.values()) {
    const sorted = [...days].sort((a, b) => a - b)
    for (let i = 1; i < sorted.length; i++) gaps.push(sorted[i] - sorted[i - 1])
  }
  if (gaps.length === 0) return null
  gaps.sort((a, b) => a - b)
  const mid = Math.floor(gaps.length / 2)
  return gaps.length % 2 === 0 ? (gaps[mid - 1] + gaps[mid]) / 2 : gaps[mid]
}
