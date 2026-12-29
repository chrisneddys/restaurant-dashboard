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
  /** Later bills were back at the usual price; false while there is no later bill. */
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

/**
 * One store that pays more than another for the same item, bill after bill.
 * `overchargesIn` cannot see it: with half the bills at one price and half at
 * the other, no price is the usual one (#571).
 *
 * Same item code, vendor and case size, over the last `AROUND_DAYS`. Each of
 * the dearer store's bills is set against the other store's nearest one, a week
 * away at most, so a price that went up for everyone is not a store difference.
 */
export interface StoreGap {
  /** The store that pays least, with its bill nearest the dearest store's. */
  low: { storeId: string; reading: Overcharge["reading"] }
  /** The stores that pay more, dearest first, each with its newest bill at that price. */
  high: { storeId: string; reading: Overcharge["reading"]; extra: number }[]
  /** Dollars the dearer stores paid over the cheap store's price in the window. */
  extra: number
}

const PAIR_DAYS = 7
const MIN_STORE_BILLS = 2

export function storeGapsIn(readings: readonly PricedReading[], asOf: Date): StoreGap[] {
  const since = asOf.getTime() - AROUND_DAYS * DAY_MS
  const groups = new Map<string, Map<string, Overcharge["reading"][]>>()
  for (const r of readings) {
    if (!r.bill || !r.storeId || !(r.qty > 0) || !(r.cost > 0) || r.at.getTime() < since) continue
    const key = `${vendorMatchKey(r.vendor ?? "")}|${r.key}|${r.shape}`
    const stores = groups.get(key) ?? new Map<string, Overcharge["reading"][]>()
    stores.set(r.storeId, [...(stores.get(r.storeId) ?? []), { ...r, bill: r.bill }])
    groups.set(key, stores)
  }
  return [...groups.values()].flatMap((stores) => storeGapOf(stores) ?? [])
}

function storeGapOf(stores: Map<string, Overcharge["reading"][]>): StoreGap | null {
  const each = [...stores]
    .filter(([, list]) => new Set(list.map((r) => r.bill.id)).size >= MIN_STORE_BILLS)
    .map(([storeId, list]) => ({ storeId, list, usual: median(list.map((r) => r.cost))! }))
    // A store whose own price will not sit still has no price to compare.
    .filter((s) => s.list.filter((r) => Math.abs(r.cost - s.usual) <= s.usual * SAME).length >= s.list.length * STEADY)
    .sort((a, b) => a.usual - b.usual)
  if (each.length < 2) return null
  const [low, ...rest] = each
  const nearest = (r: PricedReading) =>
    low.list
      .filter((o) => Math.abs(o.at.getTime() - r.at.getTime()) <= PAIR_DAYS * DAY_MS)
      .sort((a, b) => Math.abs(a.at.getTime() - r.at.getTime()) - Math.abs(b.at.getTime() - r.at.getTime()) || a.cost - b.cost)[0]

  const high = rest.flatMap((s) => {
    if (s.usual <= low.usual * (1 + SAME) || s.usual > low.usual * COST_SPIKE_THRESHOLD) return []
    const pairs = s.list.flatMap((r) => {
      const other = nearest(r)
      return other ? [{ r, more: r.cost > other.cost * (1 + SAME) }] : []
    })
    const dearer = pairs.filter((p) => p.more).map((p) => p.r)
    if (dearer.length < MIN_STORE_BILLS || dearer.length < pairs.length * STEADY) return []
    const newest = pairs.reduce((a, b) => (b.r.at > a.r.at ? b : a))
    // The latest one is level again: there is nothing left to ask for.
    if (!newest.more) return []
    const extra = dearer.reduce((t, r) => t + (r.cost - low.usual) * r.qty, 0)
    if (extra < MIN_EXTRA) return []
    return [{ storeId: s.storeId, usual: s.usual, reading: newest.r, extra }]
  })
  if (high.length === 0) return null
  high.sort((a, b) => b.usual - a.usual || b.extra - a.extra)
  const at = high[0].reading.at.getTime()
  const beside = low.list
    .filter((r) => Math.abs(r.cost - low.usual) <= low.usual * SAME)
    .sort((a, b) => Math.abs(a.at.getTime() - at) - Math.abs(b.at.getTime() - at))[0]
  return {
    low: { storeId: low.storeId, reading: beside },
    high: high.map(({ storeId, reading, extra }) => ({ storeId, reading, extra })),
    extra: high.reduce((t, h) => t + h.extra, 0),
  }
}
