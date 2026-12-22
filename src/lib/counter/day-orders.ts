import { orderHref } from "@/lib/counter/links"
import { hourWords } from "@/lib/counter/elapsed-compare"
import { money, plural } from "@/lib/counter/format"
import { ticketOf } from "@/lib/counter/order-signs"

/**
 * One day's orders, sliced: by hour, the discounted ones, the ones with an
 * item. The store's day page and the narrowed Orders page both slice the same
 * read (`adapters/day-orders-read.ts`), so an hour never holds a different
 * number of orders on the two. Pure: no database, no clock.
 *
 * `at` is the store's own wall clock written as UTC, as Otter sends it.
 * Cancelled orders are dropped by the read, as on the Orders page's figures.
 */
export type DayOrder = {
  id: string
  /** The app's own number for it, or Otter's. */
  number: string
  storeId: string
  platform: string
  at: Date
  subtotal: number
  /** Negative when money was taken off (`order-signs.ts`). */
  discount: number
  commission: number
  items: Array<{ name: string; quantity: number }>
}

export type OrderNarrowing = {
  /** 0 to 23, on the store's clock. */
  hour: number | null
  discounted: boolean
  item: string | null
  /** Otter platform slugs. Empty is every app. */
  platforms: readonly string[]
}

export const hourOf = (o: { at: Date }): number => o.at.getUTCHours()
export const discountOf = (o: { discount: number }): number => Math.abs(o.discount)
export const isDiscounted = (o: { discount: number }): boolean => o.discount !== 0

/** "6 to 7 pm", "11 am to noon". */
export function hourSpan(hour: number): string {
  const from = hourWords(hour)
  const to = hourWords((hour + 1) % 24)
  const half = from.slice(-3)
  return /^ [ap]m$/.test(half) && to.endsWith(half) ? `${from.slice(0, -3)} to ${to}` : `${from} to ${to}`
}

/** "6pm", for under a bar. */
const hourLabel = (hour: number) => `${hour % 12 === 0 ? 12 : hour % 12}${hour < 12 ? "am" : "pm"}`

export function narrowOrders<T extends DayOrder>(orders: readonly T[], by: OrderNarrowing): T[] {
  return orders.filter(
    (o) =>
      (by.hour === null || hourOf(o) === by.hour) &&
      (!by.discounted || isDiscounted(o)) &&
      (by.item === null || o.items.some((i) => i.name === by.item)) &&
      (by.platforms.length === 0 || by.platforms.includes(o.platform)),
  )
}

export type HourCount = { hour: number; label: string; orders: number; discounted: number }

/** First hour with an order to the last, the quiet ones between at zero. */
export function hoursOf(orders: readonly DayOrder[]): HourCount[] {
  if (orders.length === 0) return []
  const by = new Map<number, HourCount>()
  for (const o of orders) {
    const hour = hourOf(o)
    const h = by.get(hour) ?? { hour, label: hourLabel(hour), orders: 0, discounted: 0 }
    h.orders += 1
    if (isDiscounted(o)) h.discounted += 1
    by.set(hour, h)
  }
  const first = Math.min(...by.keys())
  const last = Math.max(...by.keys())
  return Array.from({ length: last - first + 1 }, (_, i) => {
    const hour = first + i
    return by.get(hour) ?? { hour, label: hourLabel(hour), orders: 0, discounted: 0 }
  })
}

/** Net sales: what the guests paid for food, after discounts, before tax and tip. */
export const salesOf = (orders: readonly DayOrder[]): number => orders.reduce((t, o) => t + ticketOf(o), 0)
export const discountsOf = (orders: readonly DayOrder[]): number => orders.reduce((t, o) => t + discountOf(o), 0)

/** Every item name sold that day, most ordered first, for the item picker. */
export function itemNames(orders: readonly DayOrder[]): string[] {
  const n = new Map<string, number>()
  for (const o of orders) for (const i of o.items) n.set(i.name, (n.get(i.name) ?? 0) + i.quantity)
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name)
}

/** "2 Slider Combo and 2 more" */
export function itemsWords(items: ReadonlyArray<{ name: string; quantity: number }>): string {
  if (items.length === 0) return "Items not loaded yet"
  const [first, ...rest] = items
  const head = first.quantity > 1 ? `${first.quantity} × ${first.name}` : first.name
  return rest.length === 0 ? head : `${head} and ${rest.length} more`
}

/** The page's sentence, for whichever filters are on. */
export function narrowedSentence(all: readonly DayOrder[], by: OrderNarrowing): string {
  const shown = narrowOrders(all, by)
  const when = by.hour === null ? "that day" : `between ${hourWords(by.hour)} and ${hourWords((by.hour + 1) % 24)}`
  const withItem = by.item === null ? "" : ` with ${by.item}`
  // What the shown ones are counted against: everything else the reader picked, discount or not.
  const pool = by.discounted ? narrowOrders(all, { ...by, discounted: false }) : narrowOrders(all, { ...by, item: null })
  if (shown.length === 0) {
    return by.discounted
      ? `None of the ${plural(pool.length, "order")}${withItem} ${when} had a discount.`
      : `No orders${withItem} ${when}.`
  }
  if (by.discounted) {
    const off = money(discountsOf(shown), { cents: true })
    if (pool.length === 1) return `The only order${withItem} ${when} had a discount of ${off}.`
    const who = shown.length === pool.length ? `All ${pool.length} orders` : `${shown.length} of the ${pool.length} orders`
    return `${who}${withItem} ${when} had a discount. ${shown.length === 1 ? "It" : "Together they"} took ${off} off.`
  }
  const sales = money(salesOf(shown), { cents: true })
  if (by.item !== null) return `${shown.length} of the ${plural(pool.length, "order")} ${when} had ${by.item}. ${shown.length === 1 ? "It" : "They"} came to ${sales}.`
  return `${plural(shown.length, "order")} came in ${when}, for ${sales}.`
}

export type DayOrderRow = { key: string; title: string; sub: string; ticket: string; off: string | null; href: string }

const clock = (d: Date) => {
  const h = d.getUTCHours()
  return `${h % 12 === 0 ? 12 : h % 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`
}

export function dayOrderRow(o: DayOrder, words: { platform: (slug: string) => string; store: string | null }): DayOrderRow {
  return {
    key: o.id,
    title: itemsWords(o.items),
    sub: [`#${o.number}`, words.platform(o.platform), clock(o.at), words.store].filter(Boolean).join(", "),
    ticket: money(ticketOf(o), { cents: true }),
    off: isDiscounted(o) ? `${money(discountOf(o), { cents: true })} off` : null,
    href: orderHref(o.id),
  }
}
