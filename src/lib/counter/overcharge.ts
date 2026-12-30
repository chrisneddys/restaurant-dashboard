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
 *
 * A store that has stopped buying it has no bill that near. `oldGapOf` then
 * sets the dearer store against that store's last run of bills (#574), and
 * asks for more proof, because a rise for everyone looks the same from there.
 */
export interface StoreGap {
  /** Set against an older bill: the low store has not bought it since, so the price may have risen for all. */
  old: boolean
  /** The store that pays least, with its bill nearest the dearest store's newest. */
  low: { storeId: string; reading: Overcharge["reading"] }
  /** The stores that pay more, dearest first, each with its newest bill at that price. */
  high: { storeId: string; reading: Overcharge["reading"]; extra: number; /** What the cheap store paid on the bill nearest that one. */ against: number }[]
  /** Dollars the dearer stores paid over the cheap store's price in the window. */
  extra: number
}

const PAIR_DAYS = 7
const MIN_STORE_BILLS = 2
/** Against an older bill: the low store's bills needed at that price, and how much more it has to be. */
const OLD_MIN_BILLS = 4
const OLD_HIGHER = 0.5

type Bills = Overcharge["reading"][]

const billsIn = (list: Bills) => new Set(list.map((r) => r.bill.id)).size
const newestOf = (list: Bills) => list.reduce((a, b) => (b.at > a.at ? b : a))
const daysApart = (a: PricedReading, b: PricedReading) => Math.abs(a.at.getTime() - b.at.getTime()) / DAY_MS
/** A store whose own price will not sit still has no price to compare. */
const isSteady = (list: Bills, usual: number) =>
  list.filter((r) => Math.abs(r.cost - usual) <= usual * SAME).length >= list.length * STEADY

export function storeGapsIn(readings: readonly PricedReading[], asOf: Date): StoreGap[] {
  const since = asOf.getTime() - AROUND_DAYS * DAY_MS
  const groups = new Map<string, Map<string, Bills>>()
  for (const r of readings) {
    if (!r.bill || !r.storeId || !(r.qty > 0) || !(r.cost > 0)) continue
    const key = `${vendorMatchKey(r.vendor ?? "")}|${r.key}|${r.shape}`
    const stores = groups.get(key) ?? new Map<string, Bills>()
    stores.set(r.storeId, [...(stores.get(r.storeId) ?? []), { ...r, bill: r.bill }])
    groups.set(key, stores)
  }
  return [...groups.values()].flatMap((all) => {
    const recent = new Map([...all].map(([id, list]) => [id, list.filter((r) => r.at.getTime() >= since)] as const))
    return storeGapOf(recent) ?? oldGapOf(recent, all) ?? []
  })
}

/** A store paying more now than another paid on its last run of bills, when the two never bought it in the same weeks. */
function oldGapOf(recent: Map<string, Bills>, all: Map<string, Bills>): StoreGap | null {
  const dear = [...recent].flatMap(([storeId, list]) => {
    if (billsIn(list) < MIN_STORE_BILLS) return []
    const usual = median(list.map((r) => r.cost))!
    const newest = newestOf(list)
    // The latest one is off its usual price: it is moving, or already put right.
    return isSteady(list, usual) && Math.abs(newest.cost - usual) <= usual * SAME ? [{ storeId, list, usual, newest }] : []
  })

  const gaps = dear.flatMap((s) =>
    [...all].flatMap(([lowId, lowAll]) => {
      if (lowId === s.storeId) return []
      // Billed in the same weeks: `storeGapOf` has already said what there is to say.
      if (lowAll.some((o) => s.list.some((r) => daysApart(o, r) <= PAIR_DAYS))) return []
      const before = lowAll.filter((o) => o.at < s.newest.at && daysApart(o, s.newest) <= AROUND_DAYS)
      if (before.length === 0) return []
      const last = newestOf(before)
      // It has bought since, so its newer price is the one to know, not this one.
      if (lowAll.some((o) => o.at > last.at)) return []
      const run = lowAll.filter((o) => o.at <= last.at && daysApart(o, last) <= AROUND_DAYS)
      const usual = median(run.map((r) => r.cost))!
      if (billsIn(run) < OLD_MIN_BILLS || !isSteady(run, usual) || Math.abs(last.cost - usual) > usual * SAME) return []
      if (s.usual <= last.cost * (1 + OLD_HIGHER) || s.usual > last.cost * COST_SPIKE_THRESHOLD) return []
      const extra = s.list.reduce((t, r) => t + Math.max(0, r.cost - last.cost) * r.qty, 0)
      return extra < MIN_EXTRA ? [] : [{ lowId, last, high: s, extra }]
    }),
  )
  if (gaps.length === 0) return null
  const { lowId, last } = gaps.reduce((a, b) => (b.last.cost < a.last.cost ? b : a))
  const high = gaps
    .filter((g) => g.lowId === lowId && g.last === last)
    .sort((a, b) => b.high.usual - a.high.usual || b.extra - a.extra)
  return {
    old: true,
    low: { storeId: lowId, reading: last },
    high: high.map((g) => ({ storeId: g.high.storeId, reading: g.high.newest, extra: g.extra, against: last.cost })),
    extra: high.reduce((t, g) => t + g.extra, 0),
  }
}

function storeGapOf(stores: Map<string, Bills>): StoreGap | null {
  const each = [...stores]
    .filter(([, list]) => billsIn(list) >= MIN_STORE_BILLS)
    .map(([storeId, list]) => ({ storeId, list, usual: median(list.map((r) => r.cost))! }))
    .filter((s) => isSteady(s.list, s.usual))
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
      return other ? [{ r, other, more: r.cost > other.cost * (1 + SAME) }] : []
    })
    const dearer = pairs.filter((p) => p.more)
    if (dearer.length < MIN_STORE_BILLS || dearer.length < pairs.length * STEADY) return []
    const newest = pairs.reduce((a, b) => (b.r.at > a.r.at ? b : a))
    // The latest one is level again: there is nothing left to ask for.
    if (!newest.more) return []
    const extra = dearer.reduce((t, { r, other }) => t + (r.cost - other.cost) * r.qty, 0)
    if (extra < MIN_EXTRA) return []
    return [{ storeId: s.storeId, usual: s.usual, reading: newest.r, beside: newest.other, extra }]
  })
  if (high.length === 0) return null
  high.sort((a, b) => b.usual - a.usual || b.extra - a.extra)
  return {
    old: false,
    low: { storeId: low.storeId, reading: high[0].beside },
    high: high.map(({ storeId, reading, beside, extra }) => ({ storeId, reading, extra, against: beside.cost })),
    extra: high.reduce((t, h) => t + h.extra, 0),
  }
}
