import { listWords } from "@/lib/counter/bought-vs-sold-words"
import { qtyWords, type DisplayUnit } from "@/lib/counter/inventory-plain"
import { weekdayDay } from "@/lib/counter/when"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/**
 * Orders marked as sent on To order, and the bill that came for each. Words
 * and arithmetic only; `adapters/sent-orders.ts` loads the rows.
 *
 * An order is on the way until its bill arrives. Its items stay off To order
 * that long, or until it is `LATE_DAYS` past the vendor's delivery time, when
 * nothing says it is still coming.
 */
export type SentLine = { id: string; name: string; qty: number; buy: Pick<DisplayUnit, "one" | "noun">; per: number }
export type SentOrder = { id: string; storeId: string; vendor: string; /** LA day, YYYY-MM-DD. */ day: string; /** When, in ms. */ at: number; leadDays: number; /** False while `leadDays` is the usual guess. */ leadSet: boolean; lines: SentLine[] }
/** One bill. `got`: each linked item's amount in recipe units, null when a line of it can't be read. */
export type SentBill = { id: string; storeId: string; vendor: string; day: string; /** When it reached us, in ms. */ at: number; got: Map<string, { name: string; qty: number | null }>; unlinked: number }

export type SentView = {
  id: string
  storeId: string
  vendor: string
  /** "way": no bill yet. "late": none, and it should have come. "billed": here is what came. */
  state: "way" | "late" | "billed"
  sent: string
  /** The day it should come, by the vendor's own delivery days. Null while those are a guess. */
  due: string | null
  items: SentItem[]
  bills: Array<{ id: string; day: string }>
  /** What the bill has different, a sentence each. Empty when it all matches. */
  differs: string[]
}

/** One item of a sent order beside its bill. `billed`: in the same boxes, null when there is no amount to give. */
export type SentItem = Pick<SentLine, "id" | "name" | "qty" | "buy"> & { billed: number | null; how: "waiting" | "same" | "differs" | "missing" | "unsure" }

export const LATE_DAYS = 3
/** A bill later than this is for another order. */
const BILL_WITHIN_DAYS = 14
/** A bill in weights ("21.4 lb" for a 20 lb case) is the case that was asked for. */
const CLOSE = 0.1

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** The last day an order can still be said to be on the way. */
const dueDay = (o: SentOrder) => addDays(o.day, Math.ceil(o.leadDays) + LATE_DAYS)

/** One line per item: merging two items can leave an order with the same one twice. */
export function oneLineEach(lines: ReadonlyArray<SentLine>): SentLine[] {
  const out = new Map<string, SentLine>()
  for (const l of lines) {
    const had = out.get(l.id)
    out.set(l.id, had ? { ...had, qty: had.qty + (had.per > 0 ? (l.qty * l.per) / had.per : l.qty) } : l)
  }
  return [...out.values()]
}

/**
 * Each order's bills: the first day after it that this vendor billed the
 * store for something on it. A bill of the day it was sent can be the order
 * before, so it must have come in after and have half of the items. A bill
 * answers one order, the oldest, but an order that was late when the vendor
 * was sent another one waits no more: the bill is for the new one.
 */
export function billsOf(orders: ReadonlyArray<SentOrder>, bills: ReadonlyArray<SentBill>): Map<string, SentBill[]> {
  const taken = new Set<string>()
  const out = new Map<string, SentBill[]>()
  const oldest = [...orders].sort((a, b) => a.at - b.at)
  for (const o of oldest) {
    const key = vendorMatchKey(o.vendor)
    const again = oldest.find((n) => n.storeId === o.storeId && vendorMatchKey(n.vendor) === key && n.day > dueDay(o))
    const last = [addDays(o.day, BILL_WITHIN_DAYS), ...(again ? [addDays(again.day, -1)] : [])].sort()[0]!
    const mine = bills.filter((b) => {
      if (taken.has(b.id) || b.storeId !== o.storeId || b.day < o.day || b.day > last || vendorMatchKey(b.vendor) !== key) return false
      const hits = o.lines.filter((l) => b.got.has(l.id)).length
      return b.day === o.day ? b.at > o.at && hits * 2 >= o.lines.length : hits > 0
    })
    const first = mine.map((b) => b.day).sort()[0]
    const came = mine.filter((b) => b.day === first)
    for (const b of came) taken.add(b.id)
    out.set(o.id, came)
  }
  return out
}

/** One line against its bills: THE rule for whether a bill has what was asked for. */
function lineOnBills(l: SentLine, bills: ReadonlyArray<SentBill>): Pick<SentItem, "billed" | "how"> {
  if (bills.length === 0) return { billed: null, how: "waiting" }
  const found = bills.flatMap((b) => (b.got.has(l.id) ? [b.got.get(l.id)!.qty] : []))
  if (found.length === 0) return { billed: null, how: "missing" }
  if (found.some((q) => q === null) || !(l.per > 0)) return { billed: null, how: "unsure" }
  const got = found.reduce<number>((t, q) => t + q!, 0) / l.per
  return Math.abs(got - l.qty) <= l.qty * CLOSE ? { billed: l.qty, how: "same" } : { billed: Math.round(got * 10) / 10, how: "differs" }
}

/** What the bill has different from the order, a sentence each. */
export function differences(order: SentOrder, bills: ReadonlyArray<SentBill>): string[] {
  const missing: string[] = []
  const unsure: string[] = []
  const amounts: string[] = []
  for (const l of order.lines) {
    const { how, billed } = lineOnBills(l, bills)
    if (how === "missing") missing.push(l.name)
    else if (how === "unsure") unsure.push(l.name)
    else if (how === "differs") amounts.push(`${l.name}: ordered ${qtyWords(l.qty, l.buy)}, the bill has ${billed}.`)
  }
  const asked = new Set(order.lines.map((l) => l.id))
  const extra = new Map<string, string>()
  for (const b of bills) for (const [id, g] of b.got) if (!asked.has(id)) extra.set(id, g.name)
  const unlinked = bills.reduce((t, b) => t + b.unlinked, 0)
  const lines = `${unlinked} ${unlinked === 1 ? "line on it is" : "lines on it are"} not linked to an item yet`
  return [
    ...(missing.length ? [`Not on the bill: ${listWords(missing)}${unlinked ? `. But ${lines}, so check the bill` : ""}.`] : []),
    ...amounts,
    ...(extra.size ? [`On the bill, not on your order: ${listWords([...extra.values()])}.`] : []),
    ...(unsure.length ? [`Can't compare the amount: ${listWords(unsure)}.`] : []),
    ...(!missing.length && unlinked ? [`${lines[0]!.toUpperCase()}${lines.slice(1)}.`] : []),
  ]
}

/** Newest first. `today` is the LA day. */
export function sentViews(orders: ReadonlyArray<SentOrder>, bills: ReadonlyArray<SentBill>, today: string): SentView[] {
  const came = billsOf(orders, bills)
  return [...orders]
    .sort((a, b) => b.at - a.at)
    .map((o) => {
      const mine = came.get(o.id) ?? []
      return {
        id: o.id,
        storeId: o.storeId,
        vendor: o.vendor,
        state: mine.length ? "billed" : today > dueDay(o) ? "late" : "way",
        sent: weekdayDay(o.day),
        due: o.leadSet ? weekdayDay(addDays(o.day, Math.ceil(o.leadDays))) : null,
        items: o.lines.map((l) => ({ id: l.id, name: l.name, qty: l.qty, buy: l.buy, ...lineOnBills(l, mine) })),
        bills: mine.map((b) => ({ id: b.id, day: weekdayDay(b.day) })),
        differs: mine.length ? differences(o, mine) : [],
      }
    })
}

/** Per store, each item on an order whose bill has not come: who from, and the day it was sent. */
export function onTheWay(views: ReadonlyArray<SentView>): Map<string, Map<string, { vendor: string; sent: string }>> {
  const out = new Map<string, Map<string, { vendor: string; sent: string }>>()
  for (const v of views) {
    if (v.state !== "way") continue
    const at = out.get(v.storeId) ?? new Map<string, { vendor: string; sent: string }>()
    for (const i of v.items) at.set(i.id, { vendor: v.vendor, sent: v.sent })
    out.set(v.storeId, at)
  }
  return out
}
