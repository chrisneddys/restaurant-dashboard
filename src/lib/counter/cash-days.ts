import { shortStoreName } from "@/lib/checks/names"
import { money, plural } from "@/lib/counter/format"
import { dayRange, shortDay, weekdayDay } from "@/lib/counter/when"

/**
 * The cash each day should have left in the drawer, per store, and per Monday
 * to Sunday week. The one function that owns that figure.
 *
 *   cash sales + the tax on them + cash put in − cash taken out
 *
 * Two things it does not say, because the dashboard does not hold them: the
 * starting cash (it stays in the drawer, so a day only adds to it) and what
 * was counted at closing.
 *
 * Tax on cancelled orders: Otter takes a cancelled order off the day's sales
 * (`fpLostRevenue`) but leaves its tax in `fpTaxCollected`. Nobody paid that
 * tax, so the day's tax is cut by the same share as its sales.
 *
 * Otter leaves put in and taken out blank, not zero, on a day no drawer was
 * recorded. Such a day still has its sales, and says so (`noDrawer`).
 */

/** Weeks loaded at once, the picked one last: the arrows never wait on a read. */
export const CASH_WEEKS = 8

export type CashRow = {
  storeId: string
  /** "YYYY-MM-DD". */
  day: string
  net: number | null
  lost: number | null
  tax: number | null
  paidIn: number | null
  /** Otter signs this negative. */
  paidOut: number | null
}

export type CashStep = { key: "sales" | "tax" | "in" | "out"; label: string; text: string; from: number; size: number }

export type CashSum = {
  total: number
  /** "$340", and to the cent. */
  short: string
  exact: string
  /** The sum as bars, in the order it is added; `from` and `size` are shares of the widest point. */
  steps: CashStep[]
  /** The total's own share of that width. */
  size: number
}

export type CashDay = {
  day: string
  /** "Mon", "Dec 7", "Mon Dec 7". */
  weekday: string
  date: string
  label: string
  /** Under the figure, or instead of it: "Today so far", "No drawer", "Closed", "No cash", "No data yet". */
  note: string | null
  noDrawer: boolean
  /** A past day Otter sent nothing for: its week is short by it. */
  missing: boolean
  /** Null when there is no figure to open: closed, still to come, or no cash. */
  sum: CashSum | null
  /** Its bar beside the other days of its week, 0 to 1. */
  bar: number
}

export type CashStoreWeek = { sum: CashSum; days: CashDay[]; noDrawer: number; missing: number; bar: number }

export type CashWeek = {
  key: string
  /** "Dec 14 to Dec 20". */
  label: string
  /** "This week so far", "Last week", or null. */
  when: string | null
  sentence: string
  total: string
  byStore: Record<string, CashStoreWeek>
}

export type CashView = {
  stores: { id: string; name: string; tone: number }[]
  /** Oldest first. The last is the week the picked range ends in. */
  weeks: CashWeek[]
}

const DAY = 86_400_000
const at = (day: string) => Date.parse(`${day}T00:00:00Z`)
export const addDays = (day: string, n: number): string => new Date(at(day) + n * DAY).toISOString().slice(0, 10)
export const mondayOf = (day: string): string => addDays(day, -((new Date(at(day)).getUTCDay() + 6) % 7))

/** The days to read: `CASH_WEEKS` whole weeks, the last holding `end`. */
export function cashSpan(end: string): { from: string; to: string } {
  const last = mondayOf(end)
  return { from: addDays(last, -7 * (CASH_WEEKS - 1)), to: addDays(last, 6) }
}

/** Whole cents, so a week is exactly its days added up. */
type Parts = { sales: number; tax: number; in: number; out: number }
const cents = (v: number | null) => Math.round((v ?? 0) * 100)

function partsOf(r: CashRow): Parts {
  const net = r.net ?? 0
  const rung = net + Math.abs(r.lost ?? 0)
  const kept = rung > 0 ? Math.max(0, net) / rung : 1
  return { sales: cents(net), tax: cents((r.tax ?? 0) * kept), in: cents(r.paidIn), out: Math.abs(cents(r.paidOut)) }
}

const add = (all: Parts[]): Parts =>
  all.reduce((a, p) => ({ sales: a.sales + p.sales, tax: a.tax + p.tax, in: a.in + p.in, out: a.out + p.out }), { sales: 0, tax: 0, in: 0, out: 0 })

const LABEL = { sales: "Cash sales", tax: "Tax on them", in: "Put in", out: "Taken out" } as const

/** A day more was taken out than came in reads "−$44", not "($44)". */
const said = (v: number, exact = false) => `${v < 0 ? "−" : ""}${money(Math.abs(v), { cents: exact })}`

function sumOf(p: Parts): CashSum {
  const total = p.sales + p.tax + p.in - p.out
  const width = Math.max(p.sales + p.tax + p.in, 1)
  const share = (v: number) => Math.min(1, Math.max(0, v / width))
  const steps: CashStep[] = []
  let run = 0
  for (const key of ["sales", "tax", "in", "out"] as const) {
    const v = key === "out" ? -p.out : p[key]
    if (v === 0) continue
    const sign = v < 0 ? "−" : steps.length > 0 ? "+" : ""
    const from = share(Math.min(run, run + v))
    steps.push({ key, label: LABEL[key], text: `${sign}${money(Math.abs(v) / 100, { cents: true })}`, from, size: share(Math.max(run, run + v)) - from })
    run += v
  }
  return { total: total / 100, short: said(total / 100), exact: said(total / 100, true), steps, size: share(total) }
}

export function buildCashView(input: {
  stores: { id: string; name: string; tone: number }[]
  rows: CashRow[]
  /** `storeId|YYYY-MM-DD` with anything at all from Otter, cash or not. */
  sent: ReadonlySet<string>
  /** `storeId|YYYY-MM-DD` a store was marked closed. */
  closed: ReadonlySet<string>
  end: string
  today: string
}): CashView {
  const { sent, closed, today } = input
  const stores = input.stores.map((s) => ({ ...s, name: shortStoreName(s.name) }))
  const byKey = new Map(input.rows.map((r) => [`${r.storeId}|${r.day}`, r]))
  const { from } = cashSpan(input.end)
  const thisMonday = mondayOf(today)

  const weeks = Array.from({ length: CASH_WEEKS }, (_, w): CashWeek => {
    const monday = addDays(from, w * 7)
    const sunday = addDays(monday, 6)
    const byStore: Record<string, CashStoreWeek> = {}
    let all = 0
    for (const s of stores) {
      const parts: Parts[] = []
      const days = Array.from({ length: 7 }, (_, d): CashDay => {
        const day = addDays(monday, d)
        const label = weekdayDay(day)
        const base = { day, label, weekday: label.slice(0, 3), date: shortDay(day), noDrawer: false, missing: false, sum: null, bar: 0 }
        if (day > today) return { ...base, note: null }
        const row = byKey.get(`${s.id}|${day}`)
        if (!row) {
          const key = `${s.id}|${day}`
          const missing = !sent.has(key) && !closed.has(key)
          return { ...base, missing: missing && day !== today, note: closed.has(key) ? "Closed" : missing ? "No data yet" : "No cash" }
        }
        const p = partsOf(row)
        parts.push(p)
        const noDrawer = row.paidIn === null && row.paidOut === null
        return { ...base, sum: sumOf(p), noDrawer, note: day === today ? "So far" : noDrawer ? "No drawer" : null }
      })
      const top = Math.max(...days.map((d) => d.sum?.total ?? 0), 1)
      const sum = sumOf(add(parts))
      all += Math.round(sum.total * 100)
      byStore[s.id] = {
        sum,
        days: days.map((d) => ({ ...d, bar: Math.max(0, d.sum?.total ?? 0) / top })),
        noDrawer: days.filter((d) => d.noDrawer && d.day !== today).length,
        missing: days.filter((d) => d.missing).length,
        bar: 0,
      }
    }
    const total = said(all / 100)
    const open = monday <= today && sunday >= today
    const gaps = stores.reduce((n, s) => n + byStore[s.id].missing, 0)
    const where = stores.length === 1 ? ` at ${stores[0].name}` : ""
    return {
      key: monday,
      label: dayRange(monday, sunday),
      when: monday === thisMonday ? "This week so far" : monday === addDays(thisMonday, -7) ? "Last week" : null,
      sentence: `in cash should be there${where} for Monday, ${shortDay(monday)} to Sunday, ${shortDay(sunday)}${open ? ", so far" : ""}.${gaps > 0 ? ` ${plural(gaps, "store day")} ${gaps === 1 ? "is" : "are"} not in from Otter yet, so it is short.` : ""}`,
      total,
      byStore,
    }
  })

  for (const s of stores) {
    const top = Math.max(...weeks.map((w) => w.byStore[s.id].sum.total), 1)
    for (const w of weeks) w.byStore[s.id].bar = Math.max(0, w.byStore[s.id].sum.total) / top
  }
  return { stores, weeks }
}

/** "1 day is not in from Otter yet, so this week is short.", or null. */
export const missingWords = (n: number): string | null =>
  n > 0 ? `${plural(n, "day")} ${n === 1 ? "is" : "are"} not in from Otter yet, so this week is short.` : null

/** "2 days with no drawer record", or null. */
export const noDrawerWords = (n: number): string | null => (n > 0 ? `${plural(n, "day")} with no drawer record` : null)
