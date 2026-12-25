/**
 * What a TV menu board can get wrong without anyone noticing: its picture was
 * uploaded before a menu price changed, or it went off while the store is
 * selling. Nothing can read the prices on a picture, so the first is worked
 * out from the register: what an item sold for in the days around the upload,
 * against what it sells for now.
 *
 * Register orders only (`css-pos`): the boards hang in the store, and the
 * delivery apps have their own prices.
 */

const DAY_MS = 86_400_000

/** Sale days that say what an item cost when the picture went up. */
const UPLOAD_SALE_DAYS = 3
/** And how soon after it they have to be: a slow item's third sale can be a month on. */
const UPLOAD_WITHIN_DAYS = 7
/** Sale days that say what it costs now: two, so a new price shows by its second day. */
const NOW_SALE_DAYS = 2
/** One odd sale is not a price. */
const MIN_SALES = 2
/** A sale before this hour belongs to the night before. */
const DAY_STARTS_AT = 5

/** One item's sales at one price on one store day ("YYYY-MM-DD"). */
export type PriceDay = { storeId: string; name: string; price: number; day: string; n: number }
/** An hour of a calendar day in which a store took an order. */
export type HourDay = { storeId: string; day: string; hour: number }
export type PriceChange = { item: string; was: number; now: number; since: string }
export type RegisterFacts = {
  prices: PriceDay[]
  /** The first day `prices` covers. A picture older than that is compared from there on. */
  pricesFrom: string | null
  hours: HourDay[]
}

/** The price most of these sales were at; the newer one when two tie. Null under `MIN_SALES`. */
function usualPrice(rows: readonly PriceDay[]): number | null {
  const by = new Map<number, { n: number; day: string }>()
  for (const r of rows) {
    const e = by.get(r.price)
    by.set(r.price, { n: (e?.n ?? 0) + r.n, day: e && e.day > r.day ? e.day : r.day })
  }
  const best = [...by].sort(([, a], [, b]) => b.n - a.n || b.day.localeCompare(a.day))[0]
  return best && best[1].n >= MIN_SALES ? best[0] : null
}

const daysOf = (rows: readonly PriceDay[]) => [...new Set(rows.map((r) => r.day))].sort()
const on = (rows: readonly PriceDay[], days: readonly string[]) => rows.filter((r) => days.includes(r.day))

/** Every item one store sells at a different price now than when the picture went up, newest change first. */
export function priceChangesSince(prices: readonly PriceDay[], storeId: string, uploadedOn: string): PriceChange[] {
  const items = new Map<string, PriceDay[]>()
  for (const r of prices) {
    if (r.storeId !== storeId) continue
    const list = items.get(r.name)
    if (list) list.push(r)
    else items.set(r.name, [r])
  }
  const out: PriceChange[] = []
  for (const [item, rows] of items) {
    const days = daysOf(rows)
    const after = days.filter((d) => d >= uploadedOn)
    const before = days.filter((d) => d < uploadedOn)
    // A picture is often made for a price that starts with it, so the days
    // right after the upload speak first and the days before only fill in.
    const first = after.filter((d) => Date.parse(d) - Date.parse(uploadedOn) < UPLOAD_WITHIN_DAYS * DAY_MS).slice(0, UPLOAD_SALE_DAYS)
    const atUpload = on(rows, first)
    const was = usualPrice(atUpload) ?? usualPrice(on(rows, before.slice(-UPLOAD_SALE_DAYS)))
    const now = usualPrice(on(rows, after.slice(-NOW_SALE_DAYS)))
    if (was === null || now === null || was === now) continue
    // Already sold at today's price when the picture went up: a picture made for
    // the new price, or an item that always sells at two.
    if (atUpload.some((r) => r.price === now)) continue
    // The first day of the run at today's price: the day after the last day it mostly sold at another.
    const dayPrice = (d: string) => [...on(rows, [d])].sort((a, b) => b.n - a.n || Number(b.price === now) - Number(a.price === now))[0].price
    let since = after[after.length - 1]
    for (let i = after.length - 1; i >= 0; i--) {
      if (dayPrice(after[i]) === now) since = after[i]
      else if (i < after.length - NOW_SALE_DAYS) break
    }
    out.push({ item, was, now, since })
  }
  return out.sort((a, b) => b.since.localeCompare(a.since) || a.item.localeCompare(b.item))
}

/**
 * Is the store selling right now? Yes when it has taken an order this business
 * day and this is an hour it sells in on at least half of its recent days. A
 * closed day (Christmas) sells nothing, so its dark TVs are left alone, even
 * when the night before ran past midnight.
 */
export function sellingNow(hours: readonly HourDay[], storeId: string, day: string, hour: number): boolean {
  const today = businessDayOf(day, hour)
  const mine = hours.filter((h) => h.storeId === storeId).map((h) => ({ day: businessDayOf(h.day, h.hour), hour: h.hour }))
  if (!mine.some((h) => h.day === today)) return false
  const past = mine.filter((h) => h.day < today)
  const days = new Set(past.map((h) => h.day)).size
  return days > 0 && past.filter((h) => h.hour === hour).length * 2 >= days
}

const businessDayOf = (day: string, hour: number) =>
  hour >= DAY_STARTS_AT ? day : new Date(Date.parse(day) - DAY_MS).toISOString().slice(0, 10)
