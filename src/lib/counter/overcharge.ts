import { COST_SPIKE_THRESHOLD } from "@/lib/invoice-line-shape"
import { median } from "@/lib/counter/median"
import type { PricedReading } from "@/lib/counter/price-move"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/**
 * A bill that charged well above what the same item cost on the bills around
 * it. `price-move.ts` compares the newest price with the usual one, so a high
 * bill with a normal one after it is in neither figure; this looks at every
 * bill on its own.
 *
 * It reads the same priced readings (normalised cost, booked-cost conversion)
 * and only ever adds words: no price, cost or move changes. It cannot know why
 * the price was higher, so pages say "worth asking", never "wrong".
 *
 * Like is compared with like: one item code, one vendor, one case size. Kept out:
 *   - an item whose price will not sit still (produce): most of the other bills
 *     must agree with each other first;
 *   - a price that moved and stayed, or came down for good: the bills right
 *     before must be at the usual price, and so must the ones right after, once
 *     there are any;
 *   - a misread case: more than `COST_SPIKE_THRESHOLD` times the usual price.
 */

/** Bills this many days either side say what the item usually costs. */
export const AROUND_DAYS = 45
/** Other bills needed before "usual" means anything. */
const MIN_OTHERS = 4
/** Bills within this of the usual price are at it. */
const SAME = 0.1
/** The share of the other bills that must be at the usual price. */
const STEADY = 2 / 3
/** How far above usual is worth a word, and the least money worth asking about. */
const HIGHER = 0.2
const MIN_EXTRA = 5
/** How many bills right before and right after are asked. */
const NEXT_TO = 3

const DAY_MS = 86_400_000

export interface Overcharge {
  reading: PricedReading & { bill: NonNullable<PricedReading["bill"]> }
  /** What the other bills charged, per the same unit as `reading.cost`. */
  usual: number
  /** Dollars above usual on this line. */
  extra: number
  /** A later bill was back at the usual price; false while there is no later bill. */
  back: boolean
}

export function overchargesIn(readings: readonly PricedReading[]): Overcharge[] {
  const groups = new Map<string, Overcharge["reading"][]>()
  for (const r of readings) {
    if (!r.bill || !(r.qty > 0) || !(r.cost > 0)) continue
    const key = `${vendorMatchKey(r.vendor ?? "")}|${r.key}|${r.shape}`
    const group = groups.get(key) ?? []
    group.push({ ...r, bill: r.bill })
    groups.set(key, group)
  }
  return [...groups.values()].flatMap((group) => group.flatMap((r) => overchargeOf(r, group) ?? []))
}

function overchargeOf(r: Overcharge["reading"], group: readonly Overcharge["reading"][]): Overcharge | null {
  const at = r.at.getTime()
  const others = group.filter((o) => o.bill.id !== r.bill.id && Math.abs(o.at.getTime() - at) <= AROUND_DAYS * DAY_MS)
  if (new Set(others.map((o) => o.bill.id)).size < MIN_OTHERS) return null
  const usual = median(others.map((o) => o.cost))!
  const atUsual = (o: PricedReading) => Math.abs(o.cost - usual) <= usual * SAME
  const most = (list: readonly PricedReading[]) => list.filter(atUsual).length * 2 > list.length

  const extra = (r.cost - usual) * r.qty
  if (r.cost <= usual * (1 + HIGHER) || r.cost > usual * COST_SPIKE_THRESHOLD || extra < MIN_EXTRA) return null
  if (others.filter(atUsual).length < others.length * STEADY) return null

  const byDate = [...others].sort((a, b) => a.at.getTime() - b.at.getTime())
  const before = byDate.filter((o) => o.at.getTime() < at).slice(-NEXT_TO)
  const after = byDate.filter((o) => o.at.getTime() > at).slice(0, NEXT_TO)
  if (!most(before) || (after.length > 0 && !most(after))) return null
  return { reading: r, usual, extra, back: after.length > 0 }
}
