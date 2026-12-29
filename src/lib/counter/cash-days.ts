import { shortStoreName } from "@/lib/checks/names"
import { money, plural } from "@/lib/counter/format"
import { businessDay } from "@/lib/counter/business-date"
import { clock, dayRange, shortDay, weekdayDay } from "@/lib/counter/when"

/**
 * The cash each day should have left in the drawer, per store, and per Monday
 * to Sunday week. The one function that owns that figure.
 *
 *   cash sales + the tax on them + cash put in − cash taken out
 *
 * Starting cash is left out: it stays in the drawer, so a day only adds to it.
 *
 * What was counted is a different record. Otter counts a DRAWER, which can run
 * past midnight or for days, so short and over are worked out inside one
 * drawer (its own start, sales and count) and shown on the day it was opened for.
 * A day's cash is never set against a count.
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

/** One opening of a drawer, from `OtterDrawer`. */
export type DrawerRow = {
  storeId: string
  /** What the crew named it, usually whoever opened it. */
  name?: string | null
  openedAt: Date
  closedAt: Date | null
  start: number
  /** Tax included. */
  sales: number
  refunds: number
  paidIn: number
  /** Positive. */
  paidOut: number
  /** Null or 0: nobody counted it (yet). A drawer closed at $0 is one closed without a count. */
  counted: number | null
}

/** "$4 short", "$2 over", "Matches", or why there is no answer. */
export type CashGap = { text: string; exact: string; tone: "ok" | "short" | "over" | "none" }

export type CashDrawer = {
  key: string
  /** "George, opened 9:05 am, closed 5:10 pm". */
  when: string
  /** "Started with $200.00, then $340.50 in cash orders." */
  how: string
  should: string
  counted: string | null
  gap: CashGap
  /** Said under it when the count cannot be judged. */
  why: string | null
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
  /** The drawers opened this day, and how their counts came out together. */
  drawers: CashDrawer[]
  gap: CashGap | null
  /** "Sun Dec 6": no drawer opened today because that one was still in use. */
  sameAs: string | null
}

export type CashStoreWeek = {
  sum: CashSum
  days: CashDay[]
  noDrawer: number
  missing: number
  bar: number
  /** The week's counted drawers together; null when none was counted. */
  gap: CashGap | null
  /** Every short drawer added up, and every over one: "$12.40". Null when none was counted. */
  short: string | null
  over: string | null
  counted: number
  /** "1 drawer not counted", "1 without starting cash", or null. */
  uncounted: string | null
}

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

/** Longest a drawer has run is four days. One uncounted for longer was never counted, not still in use. */
const LONGEST = 4

/** The restaurant's day runs to 5 am: a drawer closed at 1 am closed on the night before. */
const HOUR = 3_600_000
const drawerDay = (at: Date) => businessDay(new Date(at.getTime() - 5 * HOUR))

/**
 * The day a drawer is for. Whoever closes up often opens the next day's drawer
 * before leaving, so one opened after midnight belongs to the day ahead (#570).
 * It stays on the night before only when it was finished with by that noon:
 * closed by then, or, with no closing time from Otter, replaced by another
 * drawer the same day.
 */
function dayFor(d: DrawerRow, next: DrawerRow | undefined): string {
  const night = drawerDay(d.openedAt)
  const opened = businessDay(d.openedAt)
  if (night === opened) return opened
  const done = d.closedAt ? businessDay(new Date(d.closedAt.getTime() + 12 * HOUR)) === opened : next !== undefined && businessDay(next.openedAt) === opened
  return done ? night : opened
}

/** A count off by less than this reads as matching: it is only coins. */
const COINS = 50

function gapOf(off: number, limit: number): CashGap {
  const word = off < 0 ? "short" : "over"
  if (off === 0) return { text: "Matches", exact: "Matches", tone: "ok" }
  const v = Math.abs(off) / 100
  const fine = Math.abs(off) <= Math.round(limit * 100)
  const coins = Math.abs(off) < COINS
  return {
    text: coins && fine ? "Matches" : `${money(v, { cents: coins })} ${word}`,
    exact: `${money(v, { cents: true })} ${word}`,
    tone: fine ? "ok" : word,
  }
}

const unknown = (text: string): CashGap => ({ text, exact: text, tone: "none" })

type Counted = { row: DrawerRow; day: string; /** Counted minus should be, in cents; null when it can't be told. */ off: number | null; /** Nobody counted it because it is still running. */ inUse: boolean; view: CashDrawer }

function readDrawer(raw: DrawerRow, day: string, limit: number, today: string): Counted {
  const row = { ...raw, counted: raw.counted || null }
  const name = raw.name?.trim()
  const should = cents(row.start) + cents(row.sales) - cents(row.refunds) + cents(row.paidIn) - cents(row.paidOut)
  const exact = (v: number) => said(v / 100, true)
  // Two can run at once at one store, so a newer drawer says nothing about this one.
  const inUse = row.counted === null && row.closedAt === null && day >= addDays(today, -LONGEST)
  // Nobody opens on $0: the starting cash was never typed in, and a count set
  // against it would always look far over.
  const noStart = cents(row.start) === 0
  const off = row.counted === null || noStart ? null : cents(row.counted) - should
  const closed = row.closedAt
    ? `, closed ${drawerDay(row.closedAt) === day ? "" : `${weekdayDay(row.closedAt)}, `}${clock(row.closedAt)}`
    : inUse ? ", still open" : ""
  const then = [
    `${exact(cents(row.sales))} in cash orders`,
    row.refunds ? `${exact(cents(row.refunds))} refunded` : "",
    row.paidIn ? `${exact(cents(row.paidIn))} put in` : "",
    row.paidOut ? `${exact(cents(row.paidOut))} taken out` : "",
  ].filter(Boolean).join(", ")
  return {
    row, day, off, inUse,
    view: {
      key: row.openedAt.toISOString(),
      when: `${name ? `${name[0].toUpperCase()}${name.slice(1)}, opened` : "Opened"} ${clock(row.openedAt)}${closed}`,
      how: noStart ? `${then}.` : `Started with ${exact(cents(row.start))}, then ${then}.`,
      should: exact(should),
      counted: row.counted === null ? null : exact(cents(row.counted)),
      gap: off !== null ? gapOf(off, limit) : row.counted !== null ? unknown("Can't tell") : unknown(inUse ? "Still open" : "Not counted"),
      why: row.counted === null || !noStart ? null : "No starting cash was typed in, so short or over can't be told.",
    },
  }
}

const addOff = (all: Counted[]) => all.reduce((n, c) => n + c.off!, 0)

/** A day's drawers as one word: what is wrong first, so a good count never hides a bad or a missing one. */
function together(all: Counted[], limit: number): CashGap | null {
  if (all.length === 0) return null
  const short = all.filter((c) => c.view.gap.tone === "short")
  const over = all.filter((c) => c.view.gap.tone === "over")
  if (short.length > 0 && over.length > 0) return { text: "Short, over", exact: "Some short, some over", tone: "short" }
  if (short.length + over.length > 0) return gapOf(addOff([...short, ...over]), limit)
  const told = all.filter((c) => c.off !== null)
  const lost = all.find((c) => c.off === null && !c.inUse)
  if (lost || told.length === 0) return (lost ?? all[0]).view.gap
  return { ...gapOf(addOff(told), limit), tone: "ok" }
}

/** A week's short and over apart, so one never hides the other. Null when nothing could be told. */
function sides(all: Counted[]): { short: number; over: number } | null {
  const told = all.filter((c) => c.off !== null)
  if (told.length === 0) return null
  return { short: -addOff(told.filter((c) => c.off! < 0)), over: addOff(told.filter((c) => c.off! > 0)) }
}

const sidesText = (all: Counted[]): { short: string | null; over: string | null } => {
  const s = sides(all)
  return { short: s && said(s.short / 100, true), over: s && said(s.over / 100, true) }
}

const net = (all: Counted[], limit: number): CashGap | null => {
  const s = sides(all)
  if (!s) return null
  const g = gapOf(s.over - s.short, limit)
  return Math.abs(s.over - s.short) < COINS && s.short >= COINS ? { text: "Evens out", exact: "Evens out", tone: "ok" } : g
}

export function buildCashView(input: {
  /** `limit`: dollars a count may be off before it is marked (`Store.cashShortLimit`). */
  stores: { id: string; name: string; tone: number; limit?: number }[]
  rows: CashRow[]
  drawers?: DrawerRow[]
  /** `storeId|YYYY-MM-DD` with anything at all from Otter, cash or not. */
  sent: ReadonlySet<string>
  /** `storeId|YYYY-MM-DD` a store was marked closed. */
  closed: ReadonlySet<string>
  end: string
  today: string
}): CashView {
  const { sent, closed, today } = input
  const stores = input.stores.map((s) => ({ id: s.id, tone: s.tone, name: shortStoreName(s.name) }))
  const limits = new Map(input.stores.map((s) => [s.id, s.limit ?? 5]))
  const drawers = new Map(stores.map((s) => [
    s.id,
    (input.drawers ?? [])
      .filter((d) => d.storeId === s.id)
      .sort((a, b) => a.openedAt.getTime() - b.openedAt.getTime())
      .map((d, i, all) => readDrawer(d, dayFor(d, all[i + 1]), limits.get(s.id)!, today)),
  ]))
  const byKey = new Map(input.rows.map((r) => [`${r.storeId}|${r.day}`, r]))
  const { from } = cashSpan(input.end)
  const thisMonday = mondayOf(today)

  const weeks = Array.from({ length: CASH_WEEKS }, (_, w): CashWeek => {
    const monday = addDays(from, w * 7)
    const sunday = addDays(monday, 6)
    const byStore: Record<string, CashStoreWeek> = {}
    let all = 0
    const weekDrawers: Counted[] = []
    for (const s of stores) {
      const limit = limits.get(s.id)!
      const own = drawers.get(s.id)!
      const parts: Parts[] = []
      const days = Array.from({ length: 7 }, (_, d): CashDay => {
        const day = addDays(monday, d)
        const label = weekdayDay(day)
        const opened = own.filter((c) => c.day === day)
        const base = { day, label, weekday: label.slice(0, 3), date: shortDay(day), noDrawer: false, missing: false, sum: null, bar: 0, drawers: opened.map((c) => c.view), gap: together(opened, limit), sameAs: null as string | null }
        if (day > today) return { ...base, note: null }
        const row = byKey.get(`${s.id}|${day}`)
        if (opened.length === 0) base.sameAs = stillInUse(own, day, row !== undefined && partsOf(row).sales > 0)
        if (!row) {
          const key = `${s.id}|${day}`
          const missing = !sent.has(key) && !closed.has(key)
          // A drawer with no cash rung on it still has a count to open.
          return { ...base, sum: opened.length === 0 ? null : missing ? { ...sumOf(add([])), short: "–", exact: "Not in yet" } : sumOf(add([])), missing: missing && day !== today, note: closed.has(key) ? "Closed" : missing ? "No data yet" : "No cash" }
        }
        const p = partsOf(row)
        parts.push(p)
        const noDrawer = row.paidIn === null && row.paidOut === null && opened.length === 0 && base.sameAs === null
        return { ...base, sum: sumOf(p), noDrawer, note: day === today ? "So far" : noDrawer ? "No drawer" : null }
      })
      const top = Math.max(...days.map((d) => d.sum?.total ?? 0), 1)
      const sum = sumOf(add(parts))
      all += Math.round(sum.total * 100)
      const mine = own.filter((c) => c.day >= monday && c.day <= sunday)
      weekDrawers.push(...mine)
      byStore[s.id] = {
        sum,
        days: days.map((d) => ({ ...d, bar: Math.max(0, d.sum?.total ?? 0) / top })),
        noDrawer: days.filter((d) => d.noDrawer && d.day !== today).length,
        missing: days.filter((d) => d.missing).length,
        bar: 0,
        gap: net(mine, limit),
        ...sidesText(mine),
        counted: mine.filter((c) => c.row.counted !== null).length,
        uncounted: uncountedWords(mine),
      }
    }
    const cash = said(all / 100)
    const off = sidesText(weekDrawers)
    const open = monday <= today && sunday >= today
    const gaps = stores.reduce((n, s) => n + byStore[s.id].missing, 0)
    const where = stores.length === 1 ? ` at ${stores[0].name}` : ""
    return {
      key: monday,
      label: dayRange(monday, sunday),
      when: monday === thisMonday ? "This week so far" : monday === addDays(thisMonday, -7) ? "Last week" : null,
      sentence: `in cash should be there${where} for Monday, ${shortDay(monday)} to Sunday, ${shortDay(sunday)}${open ? ", so far" : ""}.${gaps > 0 ? ` ${plural(gaps, "store day")} ${gaps === 1 ? "is" : "are"} not in from Otter yet, so this is too low.` : ""}${off.short ? ` Counted drawers were ${off.short} short and ${off.over} over.` : ""}`,
      total: cash,
      byStore,
    }
  })

  for (const s of stores) {
    const top = Math.max(...weeks.map((w) => w.byStore[s.id].sum.total), 1)
    for (const w of weeks) w.byStore[s.id].bar = Math.max(0, w.byStore[s.id].sum.total) / top
  }
  return { stores, weeks }
}

/**
 * The day of the earlier drawer that was still in use on `day`, or null. One
 * that was counted but has no closing time was in use if cash was taken with no
 * other drawer opened since.
 */
function stillInUse(own: Counted[], day: string, tookCash: boolean): string | null {
  const before = own.filter((c) => c.day < day)
  const c =
    before.findLast((c) => (c.row.closedAt ? drawerDay(c.row.closedAt) >= day : c.inUse)) ??
    before.slice(-1).find((c) => tookCash && c.row.closedAt === null && c.row.counted !== null && day <= addDays(c.day, LONGEST))
  return c ? weekdayDay(c.day) : null
}

function uncountedWords(all: Counted[]): string | null {
  const open = all.filter((c) => c.row.counted === null && !c.inUse).length
  const blind = all.filter((c) => c.row.counted !== null && c.off === null).length
  const out = [open > 0 ? `${plural(open, "drawer")} not counted` : "", blind > 0 ? `${plural(blind, "drawer")} with no starting cash typed in` : ""].filter(Boolean)
  return out.length > 0 ? `${out.join(", ")}. ${open + blind === 1 ? "It is" : "They are"} left out of short and over.` : null
}

/** "1 day is not in from Otter yet, so this week is too low.", or null. */
export const missingWords = (n: number): string | null =>
  n > 0 ? `${plural(n, "day")} ${n === 1 ? "is" : "are"} not in from Otter yet, so this week is too low.` : null

/** "2 days with no drawer record", or null. */
export const noDrawerWords = (n: number): string | null => (n > 0 ? `${plural(n, "day")} with no drawer record` : null)
