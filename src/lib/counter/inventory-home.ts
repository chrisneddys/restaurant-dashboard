import type { DraftVendor } from "@/lib/counter/adapters/draft-orders"
import type { WasteEntry, WasteItem } from "@/lib/counter/adapters/count"
import type { BvsRow, BvsScope } from "@/lib/counter/bought-vs-sold"
import { ALL_STORES_SCOPE, listWords, singular } from "@/lib/counter/bought-vs-sold-words"
import { CANT_TELL_SAY, gapTotals, type GapTotals } from "@/lib/counter/gap-picture"
import { daysLeftSay } from "@/lib/counter/days-left"
import type { ItemFlow } from "@/lib/counter/item-flow"
import type { Enough } from "@/lib/counter/adapters/item-flow"

/**
 * Inventory home (owner-approved 2026-12-07): the words and the arithmetic of
 * the home list and the five screens it opens. One function per figure, so the
 * line on the home screen and the head of the screen it opens cannot disagree:
 * `orderLine`, `boughtLine`, `missingLine` and `wasteLine` are read by both.
 *
 * Client-safe: types and arithmetic only. The rows are loaded by
 * `adapters/inventory-home.ts`.
 *
 * The owner's word is "inventory". Nothing a person reads here says anything
 * else for it (`tests/app/inventory-words.test.tsx`).
 */

export const ALL = ALL_STORES_SCOPE

/** How far a figure can be trusted. "sure" draws no tag. */
export type Sure = "sure" | "rough" | "cant"
export const SURE_WORDS: Record<Exclude<Sure, "sure">, string> = { rough: "Rough figure", cant: "Can't tell yet" }

export type HomeLineSay = { answer: string; sub: string; sure: Sure }

export const usd = (n: number) => `$${Math.round(Math.abs(n)).toLocaleString("en-US")}`
const items = (n: number) => `${n} ${n === 1 ? "item" : "items"}`

const LA = "America/Los_Angeles"
const dayKeyFmt = new Intl.DateTimeFormat("en-CA", { timeZone: LA })
const timeFmt = new Intl.DateTimeFormat("en-US", { timeZone: LA, hour: "numeric", minute: "2-digit" })
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: LA, weekday: "short", day: "numeric", month: "short" })
const shortDayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: LA, day: "numeric", month: "short" })

/** "Sun 6 Dec". */
export function daySay(iso: string): string {
  return dayFmt.format(new Date(iso)).replace(",", "")
}
/** "27 Nov". */
export function shortDay(iso: string): string {
  return shortDayFmt.format(new Date(iso))
}
/** "Today 9:41 AM", or "Sun 6 Dec" for any other day. `today` is the store's day, YYYY-MM-DD. */
export function whenSay(iso: string, today: string): string {
  const at = new Date(iso)
  return dayKeyFmt.format(at) === today ? `Today ${timeFmt.format(at)}` : daySay(iso)
}

// ---------------------------------------------------------------------------
// This week
// ---------------------------------------------------------------------------

export type WeekStore = {
  id: string
  name: string
  /** "finished": this week's is sent. "open": entered, in part or whole, and not sent. "none": nothing started. */
  state: "finished" | "open" | "none"
  /** Items of the list with an amount entered. */
  entered: number
  /** When it was finished, or last saved. Null when nothing is started. */
  at: string | null
  by: string | null
  /** The last one finished before this week. */
  last: { at: string; entered: number } | null
  /** The store's crew page for the inventory. Null when the store has no crew link yet. */
  crewLink: string | null
}

export type WeekBoard = {
  /** Items on the inventory list. */
  list: number
  /** The store's day, YYYY-MM-DD. */
  today: string
  /** "Mon 7 Dec". */
  todaySay: string
  /** 0 is Monday, 6 is Sunday: the day the week closes. */
  weekday: number
  stores: WeekStore[]
}

export const WEEK_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const

/** Sunday is the last day: an inventory still not sent then is late. */
export const isLate = (board: Pick<WeekBoard, "weekday">, s: Pick<WeekStore, "state">) => s.state !== "finished" && board.weekday === 6

export type StatePill = { words: string; tone: "good" | "warn" | "bad" | "quiet" }

export function statePill(board: Pick<WeekBoard, "weekday">, s: Pick<WeekStore, "state">): StatePill {
  if (s.state === "finished") return { words: "Finished", tone: "good" }
  if (isLate(board, s)) return { words: "Late", tone: "bad" }
  return s.state === "open" ? { words: "Not finished", tone: "warn" } : { words: "Not started", tone: "quiet" }
}

const allOr = (n: number, list: number) => (list > 0 && n >= list ? `all ${list}` : `${n} of ${list}`)

/** The tile's last line, short enough for one line on a 104px tile: "today · all 29", "7 Dec · all 29", "29 saved", "nothing yet". */
export function tileSub(board: WeekBoard, s: WeekStore): string {
  if (s.state === "finished") return `${s.at && dayKeyFmt.format(new Date(s.at)) === board.today ? "today" : s.at ? shortDay(s.at) : "done"} · ${allOr(s.entered, board.list)}`
  if (s.state === "open") return `${s.entered} saved`
  return "nothing yet"
}

/** The row's second line on This week: "Today 9:41 AM · all 29 done". */
export function weekRowSub(board: WeekBoard, s: WeekStore): string {
  if (s.state === "none") return s.last ? `Last finished ${daySay(s.last.at)}` : "No inventory yet"
  const when = s.at ? whenSay(s.at, board.today) : ""
  return `${when} · ${allOr(s.entered, board.list)} ${s.state === "finished" ? "done" : "saved"}`
}

export function closesSay(board: Pick<WeekBoard, "weekday">): string {
  const left = 6 - board.weekday
  return left === 0 ? "closes tonight" : `closes Sun night · ${left} ${left === 1 ? "day" : "days"}`
}

export type DoFirst = {
  text: string
  button: string
  /** Where the button goes: the week screen, or one store's inventory (at its last step when it only needs sending). */
  to: { screen: "week" } | { screen: "inventory"; storeId: string; finish: boolean }
}

/** The one thing to do first, or null when every store's inventory is in. */
export function doFirst(board: WeekBoard): DoFirst | null {
  const open = board.stores.filter((s) => s.state === "open")
  if (open.length > 0) {
    const names = listWords(open.map((s) => s.name))
    const whole = open.every((s) => board.list > 0 && s.entered >= board.list)
    const text = whole
      ? `${names} ${open.length === 1 ? "is" : "are"} entered, not finished.`
      : `${names} ${open.length === 1 ? "has" : "have"} an inventory started, not finished.`
    return open.length === 1
      ? { text, button: "Finish it", to: { screen: "inventory", storeId: open[0].id, finish: whole } }
      : { text, button: "Finish them", to: { screen: "week" } }
  }
  const none = board.stores.filter((s) => s.state === "none")
  if (none.length === 0) return null
  const names = listWords(none.map((s) => s.name))
  const text = `${names} ${none.length === 1 ? "has" : "have"} not started this week's inventory.`
  return none.length === 1
    ? { text, button: "Start it", to: { screen: "inventory", storeId: none[0].id, finish: false } }
    : { text, button: "See the week", to: { screen: "week" } }
}

/** Under the rows on This week: what the unfinished ones still need, and how thin the last ones were. */
export function weekNote(board: WeekBoard): string {
  const open = board.stores.filter((s) => s.state === "open")
  if (open.length === 0) return ""
  const whole = open.every((s) => board.list > 0 && s.entered >= board.list)
  const who = open.length === 2 ? "Both have" : open.length === 1 ? `${open[0].name} has` : `${listWords(open.map((s) => s.name))} have`
  const first = whole ? `${who} all ${board.list} items entered and only need Finish.` : `${who} an inventory started that still needs Finish.`
  const thin = open.filter((s) => s.last && s.last.entered < board.list)
  if (thin.length === 0) return first
  const sameDay = thin.every((s) => daySay(s.last!.at) === daySay(thin[0].last!.at))
  const lasts = sameDay
    ? `${thin.length === 1 ? "Its last finished inventory was" : "Their last finished inventories were"} ${daySay(thin[0].last!.at)}: ${listWords(thin.map((s) => `${thin.length === 1 ? "" : `${s.name} `}${s.last!.entered} of ${board.list}`.trim()))}.`
    : `Last finished: ${listWords(thin.map((s) => `${s.name} ${daySay(s.last!.at)}, ${s.last!.entered} of ${board.list}`))}.`
  return `${first} ${lasts}`
}

/** The text a store gets, in English and Spanish, saying the same thing. The app holds no phone numbers, so nobody is filled in. */
export function finishText(link: string | null): { en: string; es: string } {
  const to = link ? `: ${link}` : "."
  return {
    en: `Your inventory is entered. Tap Finish to send it${to}`,
    es: `Su inventario ya está anotado. Toque Terminar para enviarlo${to}`,
  }
}

/**
 * One message for several stores: the words once in each language, then each
 * store's name beside its own link, so whoever gets it knows which is theirs.
 */
export function finishTextMany(stores: ReadonlyArray<{ name: string; crewLink: string | null }>): string {
  if (stores.length === 1) {
    const t = finishText(stores[0].crewLink)
    return `${t.en}\n\n${t.es}`
  }
  const links = stores.map((s) => `${s.name}: ${s.crewLink ?? "ask for the link"}`).join("\n")
  const t = finishText(null)
  return `${t.en}\n${links}\n\n${t.es}\n${links}`
}

/** The text asking a store to tell the owner what was thrown out. Nobody but an owner can log waste, so it carries no link. */
export const WASTE_REMINDER = {
  en: "When food is thrown out, text me what it was, how much and why, so it can be logged.",
  es: "Cuando se tire comida, mándeme un mensaje con qué fue, cuánto y por qué, para anotarlo.",
}

/** A text message with the words filled in and no recipient. */
export function smsHref(parts: ReadonlyArray<string>): string {
  return `sms:?body=${encodeURIComponent(parts.join("\n\n"))}`
}

// ---------------------------------------------------------------------------
// To order
// ---------------------------------------------------------------------------

export type OrderStore = {
  id: string
  name: string
  vendors: DraftVendor[]
  /** Lines to order. */
  lines: number
  /** Σ of the priced lines. Null when none has a price. */
  dollars: number | null
  /** Items with enough, left off. */
  covered: number
  /** Items on the inventory list never on a finished inventory at this store: no figure for them. */
  neverEntered: string[]
  /** Items on the inventory the draft starts from, entered with a box that has no size: no amount to order from. */
  unsized: string[]
  /**
   * Items on the inventory list whose on hand works out below zero, on a store
   * whose list is not trusted (`orderDoubt`). A trusted store has them on its
   * list as out now instead, and this is empty.
   */
  belowZero: string[]
  /** This week's inventory is entered and not finished. */
  open: boolean
  /** The finished inventory the draft starts from. Null when the store has none. */
  from: { at: string; entered: number } | null
}

export type OrderBoard = { list: number; today: string; stores: OrderStore[] }

/** Past this many days, an inventory is too old to order from without saying so. */
export const ORDER_STALE_DAYS = 7

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T12:00:00Z`) / 86_400_000)

/**
 * Can this store's list be trusted? THE one test, read by the loader (which
 * puts a trusted store's below-zero items on its list as out now), the home
 * line, the all-stores list and the store's own screen. Not when the
 * inventory it is drafted from is missing, more than a week old, or holds
 * fewer items than the list. A store that finished this week with every item
 * is trusted.
 */
export function orderDoubt(board: Pick<OrderBoard, "list" | "today">, s: Pick<OrderStore, "from">): boolean {
  if (!s.from) return true
  if (s.from.entered < board.list) return true
  return dayNumber(board.today) - dayNumber(dayKeyFmt.format(new Date(s.from.at))) > ORDER_STALE_DAYS
}

export function orderScope(board: OrderBoard, scope: string): OrderStore[] {
  return scope === ALL ? board.stores : board.stores.filter((s) => s.id === scope)
}

export function orderTotals(stores: ReadonlyArray<Pick<OrderStore, "lines" | "dollars">>): { lines: number; dollars: number | null } {
  const priced = stores.filter((s) => s.dollars !== null)
  return { lines: stores.reduce((t, s) => t + s.lines, 0), dollars: priced.length ? priced.reduce((t, s) => t + s.dollars!, 0) : null }
}

/** "7 items · $1,312". */
export function orderSay(t: { lines: number; dollars: number | null }): string {
  if (t.lines === 0) return "Nothing to order"
  return t.dollars === null ? items(t.lines) : `${items(t.lines)} · ${usd(t.dollars)}`
}

/** "Glendale can't tell until it's finished" / "Glendale and Van Nuys can't tell until they're finished" / "…: can't tell yet". */
function cantTellSay(doubt: ReadonlyArray<OrderStore>): string {
  const open = doubt.filter((s) => s.open)
  const rest = doubt.filter((s) => !s.open)
  return [
    open.length ? `${listWords(open.map((s) => s.name))} can't tell until ${open.length === 1 ? "it's" : "they're"} finished` : "",
    rest.length ? `${listWords(rest.map((s) => s.name))} can't tell yet` : "",
  ].filter(Boolean).join(" · ")
}

/**
 * The home line. Never a "Rough figure" tag: a list either holds what a store
 * needs or the line says which store can't tell. A scope where no store can
 * tell gets one statement, not "Nothing to order" beside a tag.
 */
export function orderLine(board: OrderBoard, scope: string): HomeLineSay {
  const stores = orderScope(board, scope)
  const doubt = stores.filter((s) => orderDoubt(board, s))
  const totals = orderTotals(stores)
  if (stores.length > 0 && doubt.length === stores.length && totals.lines === 0) {
    const open = doubt.every((s) => s.open)
    const one = doubt.length === 1 ? doubt[0] : null
    return {
      answer: open ? `Can't tell until ${one ? "it's" : "they're"} finished` : "Can't tell yet",
      sub: one ? (one.from ? `Its last finished inventory is ${daySay(one.from.at)}, ${one.from.entered} of ${board.list} items` : "No finished inventory yet") : listWords(doubt.map((s) => s.name)),
      sure: "sure",
    }
  }
  const sub = doubt.length > 0 ? cantTellSay(doubt) : scope === ALL ? "From each store's latest inventory" : "From its latest inventory"
  return { answer: orderSay(totals), sub, sure: "sure" }
}

/** Over the all-stores list: whose lists the total is. "Every store", or the stores that can tell. */
export function orderWhereSay(board: OrderBoard): string {
  const told = board.stores.filter((s) => !orderDoubt(board, s))
  if (told.length === board.stores.length) return "Every store"
  if (told.length === 0) return "No store can tell yet"
  return `${listWords(told.map((s) => s.name))} only`
}

/** Under a store bar name: the number on its list, or a "can't tell" mark when the list is not trusted and empty. */
export function orderFigure(board: OrderBoard, s: OrderStore): number | { mark: "cant"; say: string } {
  return s.lines === 0 && orderDoubt(board, s) ? { mark: "cant", say: "can't tell yet" } : s.lines
}

/** "From today's inventory" / "From the inventory of Sun 8 Nov". */
export function orderFromSay(board: Pick<OrderBoard, "today">, s: Pick<OrderStore, "from">): string {
  if (!s.from) return "No inventory yet"
  return dayKeyFmt.format(new Date(s.from.at)) === board.today ? "From today's inventory" : `From ${daySay(s.from.at)}`
}

const lowerName = (n: string) => (/^[A-Z][a-z]/.test(n) && !/^(Mexican|Coke|Sprite|Fanta|Pibb|Hi-C)\b/.test(n) ? n.charAt(0).toLowerCase() + n.slice(1) : n)

/** Why an empty or short list is not to be trusted yet. Null when it can be (`orderDoubt`). */
export function orderDoubtSay(board: Pick<OrderBoard, "list" | "today">, s: OrderStore): string | null {
  if (!orderDoubt(board, s)) return null
  const parts: string[] = []
  if (s.from) parts.push(`Its last finished inventory is ${daySay(s.from.at)}, ${s.from.entered} of ${board.list} items.`)
  else parts.push("It has no finished inventory yet.")
  const n = s.neverEntered.length
  const never = n > 0 ? `${n} of the ${board.list} items ${n === 1 ? "has" : "have"} never been on a finished inventory there` : ""
  const zero = s.belowZero.length > 0 ? `${listWords(s.belowZero.map(lowerName))} now work${s.belowZero.length === 1 ? "s" : ""} out below zero` : ""
  const both = [never, zero].filter(Boolean).join(", and ")
  if (both) parts.push(`${both.charAt(0).toUpperCase()}${both.slice(1)}.`)
  return parts.join(" ")
}

/**
 * Items the list leaves off because their boxes have no size, said small
 * under a trusted list: "American cheese, house sauce and yellow peppers were
 * entered on Mon 7 Dec, but some of their boxes have no size, so they are not
 * on this list." Null when there are none.
 */
export function orderUnsizedSay(s: Pick<OrderStore, "unsized" | "from">): string | null {
  if (s.unsized.length === 0 || !s.from) return null
  const one = s.unsized.length === 1
  const names = listWords(s.unsized.map((n, i) => (i === 0 ? n : lowerName(n))))
  return `${names} ${one ? "was" : "were"} entered on ${daySay(s.from.at)}, but some of ${one ? "its" : "their"} boxes have no size, so ${one ? "it is" : "they are"} not on this list.`
}

export { daysLeftSay, daysLeftShare } from "@/lib/counter/days-left"

/**
 * "Order today", or how long the vendor's first line lasts ("5 days left").
 * Never a day to order by: the app holds no vendor cut-off, and a date worked
 * out from an assumed delivery time would be an invented one.
 */
export function vendorWhen(v: DraftVendor): { words: string; urgent: boolean } {
  if (v.rows.some((r) => r.urgent)) return { words: "Order today", urgent: true }
  const days = v.rows.map((r) => r.daysLeft).filter((d): d is number => d !== null)
  return { words: days.length ? daysLeftSay(Math.min(...days)) : "Not urgent", urgent: false }
}

/** "1 case", "15 cases", "40 oz". */
export function qtySay(n: number, word: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 || !/^[a-z]+$/i.test(word) || word.length <= 2 ? word : `${word}s`}`
}

/** The order as plain text, to paste into a text or an email. `qty` is each line's amount as the owner left it. */
export function orderText(vendor: string, store: string, rows: ReadonlyArray<{ name: string; qty: number; word: string }>): string {
  return [`${vendor} order for ${store}`, ...rows.filter((r) => r.qty > 0).map((r) => `- ${qtySay(r.qty, r.word)} ${r.name}`)].join("\n")
}

// ---------------------------------------------------------------------------
// Bought vs sold
// ---------------------------------------------------------------------------

/** "sold $2,012 more than bought" / "bought $2,774 more than sold". Null when there is no difference to give. */
export function directionSay(dollars: number | null, long = true): string | null {
  if (dollars === null) return null
  if (Math.round(dollars) === 0) return "bought and sold even"
  const sold = dollars < 0
  return `${sold ? "sold" : "bought"} ${usd(dollars)} more${long ? ` than ${sold ? "bought" : "sold"}` : ""}`
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

export function boughtLine(scope: BvsScope | null): HomeLineSay {
  if (!scope) return { answer: "Can't tell yet", sub: "No stores to compare", sure: "cant" }
  const say = directionSay(scope.totals.basisDollars)
  if (!say) return { answer: "Can't tell yet", sub: scope.totals.noBills > 0 ? "No invoices on file to set against sales" : "Nothing to compare yet", sure: "cant" }
  const waiting = scope.unchecked.bills
  // A figure resting on an invoice not checked yet is rough, whatever else it is.
  const exact = scope.totals.checked > 0 && scope.totals.compared === scope.totals.checked && scope.totals.rough === 0
  const sub = waiting > 0
    ? `Last 4 weeks · ${waiting} ${waiting === 1 ? "invoice" : "invoices"} not checked yet, included`
    : scope.totals.noBills > 0
      ? `Last 4 weeks · ${items(scope.totals.noBills)} with no invoice left out`
      : "Last 4 weeks"
  return { answer: cap(say), sub, sure: exact ? "sure" : "rough" }
}

/** The centred axis: each bar's share of the half-width, from the biggest figure on the card. */
export function axisShare(dollars: number | null, biggest: number): number {
  if (dollars === null || !(biggest > 0)) return 0
  return Math.min(1, Math.abs(dollars) / biggest)
}

/**
 * Weeks of a row's four with sales and nothing on any invoice. The app cannot
 * tell an invoice that never reached it from a week with no delivery, so such
 * a week is never read as "used more than came in". The item sheet's store
 * lines and the lists both count them here.
 */
export function noInvoiceWeeks(weekly: { bought: number[]; sold: number[] } | null | undefined): number {
  return weekly ? weekly.bought.filter((q, i) => q === 0 && weekly.sold[i] > 0).length : 0
}

/** From this many weeks without an invoice, a row's dollar figure is mostly missing invoices: it is marked, not given. */
export const INVOICES_MISSING_WEEKS = 2

/**
 * The rows of a list whose figure is not given because invoices are missing
 * for `INVOICES_MISSING_WEEKS` or more of the weeks: on a store's list, that
 * store's own weeks; on the all-stores list, any store's, since the company's
 * figure has that store's gap in it.
 */
export function invoicesMissing(scope: BvsScope, stores: ReadonlyArray<BvsScope>): Set<string> {
  const rowsOf = scope.id === ALL ? stores : [scope]
  const out = new Set<string>()
  for (const s of rowsOf) for (const r of s.rows) if (noInvoiceWeeks(r.weekly) >= INVOICES_MISSING_WEEKS) out.add(r.ingredientId)
  return out
}

/** "3 rows are marked invoices missing: …". Null when none is. */
export function missingMarkSay(n: number): string | null {
  if (n === 0) return null
  return `${n === 1 ? "1 row is" : `${n} rows are`} marked “invoices missing”: no invoice is on file for ${INVOICES_MISSING_WEEKS} or more of the 4 weeks, so no figure is given for ${n === 1 ? "it" : "them"}.`
}

/** A row of the item list: "$2,983" and "bought more", or why there is no figure. */
export function rowSay(r: BvsRow, marked = false): { amount: string; words: string } {
  if (marked) return { amount: "", words: "invoices missing" }
  if (!r.basis || r.basis.dollars === null) {
    return { amount: "", words: r.state === "no_bills" ? "no invoice" : r.state === "no_recipe" ? "no recipe" : r.basis ? "no price" : "can't tell" }
  }
  const d = r.basis.dollars
  return { amount: usd(d), words: Math.round(d) === 0 ? "even" : d > 0 ? "bought more" : "sold more" }
}

export type ItemStoreLook = {
  id: string
  name: string
  /** Came in and used over the span, in the box the sheet is drawn in. Null when it is not known. */
  cameIn: number | null
  used: number | null
  /** Week by week, oldest first. Null when the store's figures are not week by week. */
  weeks: { cameIn: number[]; used: number[] } | null
  /**
   * Weeks with sales and nothing delivered on any invoice. The app cannot tell
   * an invoice that never reached it from a week with no delivery, so such a
   * week is said as what it is and is never read as "used more than came in".
   */
  noInvoiceWeeks: number
  verdict: string
}

const round1 = (n: number) => (Math.abs(n) < 10 ? Math.round(n * 10) / 10 : Math.round(n))
export const boxNum = (n: number) => round1(n).toLocaleString("en-US")
/** "1 box", "12 boxes": an amount in the sheet's box, singular when it reads as one. */
export const boxSay = (n: number, box: string) => `${boxNum(n)} ${boxNum(n) === "1" ? singular(box) : box}`

/** "40 cases more came in", "15 cases more were used", "About even", or that invoices are missing for some weeks. */
export function itemVerdict(cameIn: number | null, used: number | null, box: string, noInvoiceWeeks = 0, weeks = 4): string {
  if (cameIn === null) return "No invoices on file"
  if (used === null) return "No recipe uses it yet"
  if (noInvoiceWeeks > 0) return `No invoice on file for ${noInvoiceWeeks} of ${weeks} weeks`
  const diff = cameIn - used
  if (Math.abs(diff) < Math.max(1, 0.05 * Math.max(cameIn, used))) return "About even"
  const one = boxNum(Math.abs(diff)) === "1"
  return `${boxSay(Math.abs(diff), box)} more ${diff > 0 ? "came in" : one ? "was used" : "were used"}`
}

/** Each store's weeks of one item, all in the company row's box so the small charts share a scale. */
export function itemLook(stores: ReadonlyArray<BvsScope>, ingredientId: string, box: { label: string; per: number }): ItemStoreLook[] {
  const per = box.per > 0 ? box.per : 1
  return stores.flatMap((s) => {
    const r = s.rows.find((x) => x.ingredientId === ingredientId)
    if (!r) return []
    const cameIn = r.bought ? r.bought.qty / per : null
    const used = r.sold ? r.sold.qty / per : null
    const weeks = r.weekly ? { cameIn: r.weekly.bought.map((q) => q / per), used: r.weekly.sold.map((q) => q / per) } : null
    const gaps = noInvoiceWeeks(r.weekly)
    // A line on its invoice that can't be read is said as that, as the row's own words say it, not as "no invoices".
    const verdict = r.state === "bill_unit" ? "An invoice line can't be read as an amount" : itemVerdict(cameIn, used, box.label, gaps, weeks?.cameIn.length ?? 4)
    return [{ id: s.id, name: s.name, cameIn, used, weeks, noInvoiceWeeks: gaps, verdict }]
  })
}

/**
 * The item sheet's store lines, biggest gap first: the difference between
 * what came in and what was used, in the sheet's box. A store with no figure
 * for either, or with weeks of no invoice (its gap is not given), goes after
 * the ones that have one, in name order.
 */
export function looksByGap(looks: ReadonlyArray<ItemStoreLook>): ItemStoreLook[] {
  const gap = (l: ItemStoreLook) => (l.cameIn !== null && l.used !== null && l.noInvoiceWeeks === 0 ? Math.abs(l.cameIn - l.used) : null)
  return [...looks].sort((a, b) => {
    const ga = gap(a)
    const gb = gap(b)
    if (ga !== null && gb !== null) return gb - ga || a.name.localeCompare(b.name)
    if (ga !== null) return -1
    if (gb !== null) return 1
    return a.name.localeCompare(b.name)
  })
}

/** "bought", "$2,983 more", "than sold": a difference in three parts, so the figure can be set in bold. Null with no difference to give. */
export function directionParts(dollars: number | null): { verb: string; figure: string; tail: string } | null {
  if (dollars === null) return null
  if (Math.round(dollars) === 0) return { verb: "bought and sold", figure: "even", tail: "" }
  const sold = dollars < 0
  return { verb: sold ? "sold" : "bought", figure: `${usd(dollars)} more`, tail: `than ${sold ? "bought" : "sold"}` }
}

/** "Lettuce invoices", "Cup invoices" (House sauce cups 1.5 oz): the item's own word when one is short enough, else "Its invoices". */
export function invoicesWord(name: string): string {
  const bare = name.replace(/\s+[\d./]+\s*(oz|lb|gal|g|kg|ml|l|ct|in)?\b.*$/i, "").trim()
  if (bare.length > 0 && bare.length <= 14) return `${bare} invoices`
  const last = bare.split(/\s+/).pop() ?? ""
  const one = singular(last)
  return one.length >= 3 && one.length <= 10 && /^[a-z]+$/i.test(one) ? `${one.charAt(0).toUpperCase()}${one.slice(1).toLowerCase()} invoices` : "Its invoices"
}

/**
 * What the weeks support, and nothing they do not.
 *
 *  - `lead`: the store with the biggest difference among those with an
 *    invoice in every week: which way it ran, in how many of the weeks
 *    ("every week" only when it is every week), and the totals. No multiple
 *    is given ("twice"): the weeks rarely hold one.
 *  - `gaps`: stores with a week of sales and no invoice. Said as that. Such a
 *    store is never said to have used more than it brought in.
 *
 * No cause is offered: the app does not know one. Every number has its unit.
 */
export function itemFinding(looks: ReadonlyArray<ItemStoreLook>, box: string): { lead: string | null; detail: string | null; gaps: string | null } | null {
  const charted = looks.filter((l) => l.cameIn !== null && l.used !== null && l.weeks)
  const whole = charted.filter((l) => l.noInvoiceWeeks === 0)
  const holes = charted.filter((l) => l.noInvoiceWeeks > 0)
  const top = [...whole].sort((a, b) => Math.abs(b.cameIn! - b.used!) - Math.abs(a.cameIn! - a.used!))[0]
  let lead: string | null = null
  let detail: string | null = null
  if (top && top.verdict !== "About even") {
    const w = top.weeks!
    const more = top.cameIn! > top.used!
    const n = w.cameIn.length
    const same = w.cameIn.filter((q, i) => (more ? q > w.used[i] : q < w.used[i])).length
    const span = same === n ? "every week" : `${same} weeks of ${n}`
    lead = more ? `More came in at ${top.name} than it used, ${span}` : `${top.name} used more than came in, ${span}`
    detail = `${boxSay(top.cameIn!, box)} in and ${boxSay(top.used!, box)} used over the ${n} weeks (${w.cameIn.map(boxNum).join(", ")} ${box} in; ${w.used.map(boxNum).join(", ")} ${box} used).`
  }
  const gaps = holes.length > 0
    ? `${listWords(holes.map((l) => `${l.name} has no invoice on file for ${l.noInvoiceWeeks} of ${l.weeks!.cameIn.length} weeks`))}, so what it used can't be set against what came in.`.replace("so what it used", holes.length === 1 ? "so what it used" : "so what they used")
    : null
  return lead || gaps ? { lead, detail, gaps } : null
}

/** "Hollywood's inventory on Mon 7 Dec found 12 cases, 4 cases fewer than expected." Amounts in the sheet's box, so each has its unit. */
export function foundSay(store: string, toAt: string, row: Pick<MissingRow, "expected" | "found" | "untold">, box: { label: string; per: number }): string | null {
  if (row.untold || row.expected === null) return null
  const per = box.per > 0 ? box.per : 1
  const found = row.found / per
  const diff = (row.expected - row.found) / per
  const how = Math.abs(diff) < Math.max(0.05, 0.05 * Math.abs(row.expected / per)) ? "about what was expected" : `${boxSay(Math.abs(diff), box.label)} ${diff > 0 ? "fewer" : "more"} than expected`
  return `${store}'s inventory on ${daySay(toAt)} found ${boxSay(found, box.label)}, ${how}.`
}

/**
 * Why the company's bar is not the stores' bars added up: the company's
 * covers only the items every store has invoices for, and a store's bar
 * covers every item it has both an invoice and a recipe for. Only the stores
 * whose set differs are named (on 2026-12-07 that was Hollywood, 22 against
 * 13); when none differs there is nothing to explain.
 */
export function coverSay(company: BvsScope, stores: ReadonlyArray<BvsScope>): string | null {
  if (stores.length < 2) return null
  const differ = stores.filter((s) => s.totals.checked !== company.totals.checked)
  if (differ.length === 0) return null
  const each = listWords(differ.map((s, i) => `${s.name}'s${i === 0 ? " covers" : ""} ${s.totals.checked}`))
  const same = stores.filter((s) => !differ.includes(s))
  const rest = same.length === 0 ? "" : ` ${listWords(same.map((s) => `${s.name}'s`))} ${same.length === 1 ? "covers" : "cover"} the same ${company.totals.checked}.`
  return `The bars don't add up: all stores covers only the ${items(company.totals.checked)} every store has invoices for, while ${each}.${rest}`
}

// ---------------------------------------------------------------------------
// Not accounted for
// ---------------------------------------------------------------------------

/**
 * One item between a store's last two inventories: its flow
 * (`loadItemFlows`, the figures Bought vs sold prints), in `unit`. Every
 * amount is in the unit shown: an item whose recipes use oz is shown in lb.
 *
 * expected = start + came in − sold − trim − thrown out − other logged, and
 * found is what the second inventory counted, so expected − found is short.
 */
export type MissingRow = {
  ingredientId: string
  name: string
  rawName: string
  /** An uploaded photo is served for the item. */
  hasPhoto: boolean
  unit: string
  /** What should be on the shelf. Null when came in or sold is not known (`untold`). */
  expected: number | null
  found: number
  /** Short in dollars: positive is short, negative is more than expected. Null when short is not known or the item has no price. */
  dollars: number | null
  /** Sales used some of it since the first inventory. False: nothing sold uses it, so "expected" is deliveries only. */
  linked: boolean
  /**
   * The sum can't be done, so the row is in neither total: the expected
   * amount works out below zero (more was used than the app knows came in,
   * so the starting inventory or the deliveries are incomplete), or what
   * came in or what sold is not known. Not a finding about the shelf.
   */
  untold: boolean
  /** On hand at the first inventory. */
  start: number
  /** Checked and not-yet-checked invoices between the two. Null when not known. */
  cameIn: number | null
  /** Came in rests on an invoice not checked yet, so the row's figures are a "Rough figure". */
  rough: boolean
  /** What sales used, every modifier and the halal swap through the recipes. Null when no recipe uses it. */
  sold: number | null
  /** Cut off as trim: counted only once measured. */
  trim: ItemFlow["trim"]
  /**
   * Trim can come off this item: it was measured, or it is fresh produce
   * (`trimApplies`). False for syrup, cups, buns: no trim line, no "Trim not measured".
   */
  trimApplies: boolean
  /** Thrown out, logged (dropped, burnt, remade, expired, damaged). */
  thrownOut: number
  /** Theft, sent back and any other logged reason. */
  otherLogged: number
  /** Short is within what size alone can swing the trim. Null with no spread or no figure. */
  withinSpread: boolean | null
  /** How far size alone can swing the trim, as a share. Null until measured with one. */
  spread: number | null
  /** How the trim was measured, in the owner's words. */
  trimNote: string | null
  /** How many of the dish that uses it most the short would have made. Null unless short. */
  enough: Enough | null
}

export type MissingStore = {
  id: string
  name: string
  /** Null until the store has two finished inventories to compare. */
  pair: {
    fromAt: string
    toAt: string
    /** Σ of the shortages. Null when nothing compared has a price. */
    shortDollars: number | null
    shortItems: number
    /** Σ of what was found over the expected amount. Kept apart, never taken off the shortages. */
    extraDollars: number
    compared: number
    /** Items on both inventories left out of both totals because their expected amount works out below zero. */
    leftOut: number
    /** Waste entries logged between the two, on the compared items. */
    wasteEntries: number
    rows: MissingRow[]
  } | null
  /** An inventory is entered and not finished: finishing it gives a second one to compare. */
  open: boolean
}

export type MissingBoard = { list: number; stores: MissingStore[] }

const DAY_MS = 86_400_000
export const daysBetween = (fromAt: string, toAt: string) => Math.max(1, Math.round((Date.parse(toAt) - Date.parse(fromAt)) / DAY_MS))

const amount = (n: number) => {
  const a = Math.abs(n)
  return (a < 10 ? Math.round(n * 10) / 10 : Math.round(n)).toLocaleString("en-US")
}
const unitSay = (unit: string) => (/^(each|ea|unit|units)$/i.test(unit.trim()) ? "" : ` ${unit}`)

/**
 * The two totals of a pair, from its rows: `gapTotals`, the one function that
 * owns them (an `untold` row is in neither), so this screen, the one-item
 * page and the Ask tool cannot disagree.
 */
export function pairTotals(rows: ReadonlyArray<Pick<MissingRow, "dollars" | "untold">>): GapTotals {
  return gapTotals(rows.map((r) => ({ missingDollars: r.dollars, untold: r.untold })))
}

/** Why a row's sum can't be done: which of its figures is missing, or that expected works out below zero. */
export function rowCantTellSay(r: Pick<MissingRow, "expected" | "sold" | "cameIn">): string {
  if (r.expected !== null) return CANT_TELL_SAY
  if (r.sold === null) return "can't tell: no recipe uses it yet, so nothing sold can be taken off"
  return "can't tell: what came in isn't known from the invoices"
}

/** "expected 2,886, found 2,160"; "expected 37 lb after trim, found 30 lb" once a measured trim was taken off. */
export function rowWorking(r: MissingRow): string {
  if (r.untold || r.expected === null) return rowCantTellSay(r)
  const u = unitSay(r.unit)
  const after = r.trim.state === "measured" && (r.trim.qty ?? 0) > 0 ? " after trim" : ""
  const say = `expected ${amount(r.expected)}${u}${after}, found ${amount(r.found)}${u}`
  return r.linked ? say : `no sale is linked to it · ${say}`
}

/**
 * Where trim can come off an item: one whose trim was measured, or fresh
 * produce by its supplier category ("Produce": tomatoes, onions, lettuce,
 * peppers on 2026-12-09). Syrup, cups, buns and sauce have no trim, so they
 * get no trim line and no "Trim not measured".
 */
export function trimApplies(measured: boolean, category: string | null): boolean {
  return measured || /^\s*produce\s*$/i.test(category ?? "")
}

/** Trim can come off it, was never measured and sales used it, so none was taken off: the row says so rather than show a number. */
export const trimUnmeasured = (r: Pick<MissingRow, "trim" | "trimApplies" | "sold" | "untold">) =>
  !r.untold && r.trimApplies && r.trim.state === "not_measured" && (r.sold ?? 0) > 0

/** A short figure that rounds to no dollars: said "None short", never "$0 short". */
export const noneShort = (dollars: number | null) => dollars !== null && Math.round(dollars) === 0

export const shortRows = (rows: ReadonlyArray<MissingRow>) => rows.filter((r) => !r.untold && (r.dollars ?? 0) > 0).sort((a, b) => b.dollars! - a.dollars!)

/**
 * Nothing compared came up short (the priced rows were all over, or matched).
 * A sum of no shortages is not "$0 short": it says how many were compared,
 * and how many the app could not do the sum for.
 */
export function noneShortSay(compared: number, leftOut: number): string {
  return `None short ${comparedSay(compared, leftOut)}`
}

/** "of 5 compared · 3 can't tell": under a "None" short figure. */
export function comparedSay(compared: number, leftOut: number): string {
  return `of ${compared} compared${leftOut > 0 ? ` · ${leftOut} can't tell` : ""}`
}

export function missingLine(board: MissingBoard, scope: string): HomeLineSay {
  const stores = scope === ALL ? board.stores : board.stores.filter((s) => s.id === scope)
  const known = stores.filter((s) => s.pair && s.pair.shortDollars !== null)
  if (known.length === 0) {
    const open = stores.filter((s) => s.open)
    return {
      answer: "Can't tell yet",
      sub: open.length > 0 ? `${open.length === 1 ? "One inventory" : `${open.length} inventories`} waiting to be finished` : "Needs two finished inventories at a store",
      sure: "cant",
    }
  }
  const short = known.reduce((t, s) => t + s.pair!.shortDollars!, 0)
  const extra = known.reduce((t, s) => t + s.pair!.extraDollars, 0)
  const one = known.length === 1 ? known[0] : null
  const where = scope !== ALL ? "" : one ? ` · ${one.name}` : ` · ${known.length} stores`
  const span = one ? `${shortDay(one.pair!.fromAt)} – ${shortDay(one.pair!.toAt)}` : "Between each store's last two inventories"
  const sum = (k: "compared" | "leftOut") => known.reduce((t, s) => t + s.pair![k], 0)
  return {
    answer: noneShort(short) ? `${noneShortSay(sum("compared"), sum("leftOut"))}${where}` : `${usd(short)} short${where}`,
    sub: Math.round(extra) > 0 ? `${span} · ${usd(extra)} more than expected` : span,
    // More turning up than expected means a wrong number or a late invoice somewhere, so the short figure is rough too;
    // so does one resting on an invoice not checked yet.
    sure: Math.round(extra) > 0 || known.some((s) => s.pair!.compared < board.list || s.pair!.rows.some((r) => !r.untold && r.rough)) ? "rough" : "sure",
  }
}

/**
 * Under the two figures, short: why the short one is rough, and how much of
 * the list it covers. The count of items is the rows the list under it holds
 * ("All 18 items"), with any it can't do the sum for said apart.
 */
export function missingNote(board: MissingBoard, s: MissingStore): string {
  const p = s.pair
  if (!p) return ""
  const apart = Math.round(p.extraDollars) > 0
    ? "Kept apart, never netted. More than expected usually means a wrong number or an invoice not in yet, so the short figure is rough."
    : "What was on the shelf, plus deliveries, less what sold, measured trim and what was logged."
  const on = p.rows.length
  const out = p.leftOut > 0 ? ` (${p.leftOut} can't be worked out)` : ""
  const waste = p.wasteEntries === 0 ? " No waste was logged." : ` ${p.wasteEntries} waste ${p.wasteEntries === 1 ? "entry" : "entries"} taken off first.`
  return `${apart} ${on} of ${board.list} items on both inventories${out}.${waste}`
}

// ---------------------------------------------------------------------------
// The item breakdown: where every pound went
// ---------------------------------------------------------------------------

/** One line of the breakdown, in the order the sum is done. `value` null: the line has no amount (trim not measured). */
export type FlowLine = {
  key: "start" | "in" | "sold" | "trim" | "thrown" | "other" | "should" | "found" | "answer"
  sign: "" | "+" | "−" | "="
  label: string
  note: string | null
  value: string | null
  total: boolean
}

/** The item's kitchen box and how many of the row's unit one holds. Null: the item has no sized box, so it is said in its unit. */
export type FlowBox = { label: string; per: number } | null

/** How many of the recipe unit make one of the unit a Not accounted for row is said in: an item the recipes count in oz is said in lb. */
export const rowScale = (recipeUnit: string) => (recipeUnit.trim().toLowerCase() === "oz" ? 16 : 1)

/**
 * A kitchen box (`kitchenBox`, sized in the recipe unit) in the unit a Not
 * accounted for row is said in: an oz item's rows are in lb, so its box holds
 * per ÷ 16 of them. Null when the box is only the recipe unit itself (no
 * sized box), so the row's amounts are said in the row's own unit, never
 * labelled "oz". The one-item page and the Bought vs sold sheet both use it.
 */
export function rowBox(box: { label: string; per: number } | null, recipeUnit: string): FlowBox {
  if (!box || box.per <= 0 || (box.per === 1 && box.label === recipeUnit)) return null
  return { label: box.label, per: box.per / rowScale(recipeUnit) }
}

/** A menu add-on's name as the owner says it: "Mod: Chris's Way" is "Chris's Way". */
export const dishSay = (dish: string) => dish.replace(/^mod:\s*/i, "").trim()

const NO_VALUE = "—"
const trimQty = (r: Pick<MissingRow, "trim" | "sold">) => (r.trim.state === "measured" && r.trim.qty !== null && (r.sold ?? 0) > 0 ? r.trim.qty : null)

/**
 * The breakdown's figures as shown, so the column adds up on screen. Every
 * figure takes one precision, from the biggest in the breakdown: whole
 * numbers when any is 10 or more, else one decimal. Should be there is the
 * shown lines added up, and short is shown Should less shown Found, so
 * "37 − 30" reads "7", never "7.3". Dollars stay the exact figure's.
 */
export type FlowFigures = {
  start: number; cameIn: number | null; sold: number | null; trim: number | null
  thrownOut: number; otherLogged: number; should: number | null; found: number
  /** should − found. Null when should is not known. */
  short: number | null
  /** start + came in − found: what left the shelf. Null when came in is not known. */
  used: number | null
  say: (n: number) => string
}

export function flowFigures(r: MissingRow): FlowFigures {
  const exact = [r.start, r.cameIn, r.sold, trimQty(r), r.thrownOut, r.otherLogged, r.expected, r.found]
  const p = exact.some((n) => n !== null && Math.abs(n) >= 10) ? 0 : 1
  const f = 10 ** p
  const at = (n: number) => Math.round(n * f) / f
  const opt = (n: number | null) => (n === null ? null : at(n))
  const start = at(r.start), cameIn = opt(r.cameIn), sold = opt(r.sold), trim = opt(trimQty(r))
  const thrownOut = at(r.thrownOut), otherLogged = at(r.otherLogged), found = at(r.found)
  const should = r.expected === null || cameIn === null || sold === null
    ? null
    : at(start + cameIn - sold - (trim ?? 0) - thrownOut - otherLogged)
  return {
    start, cameIn, sold, trim, thrownOut, otherLogged, should, found,
    short: should === null ? null : at(should - found),
    used: cameIn === null ? null : at(start + cameIn - found),
    say: (n) => at(n).toLocaleString("en-US", { maximumFractionDigits: p }),
  }
}

/**
 * The breakdown's lines: Inventory of · + Came in · − Sold · − Cut off as trim
 * (or Trim not measured, only where trim can apply) · − Thrown out, logged ·
 * − Theft, sent back (only when some was) · = Should be there · Found · and
 * the answer, Short or More than expected. Amounts in the row's unit; the
 * shelf amounts also in the kitchen box when the item has one.
 */
export function flowLines(r: MissingRow, from: string, to: string, box: FlowBox): FlowLine[] {
  const g = flowFigures(r)
  const inBox = (q: number | null) => (box && box.per > 0 && q !== null ? boxSay(q / box.per, box.label) : null)
  const val = (q: number | null) => (q === null ? NO_VALUE : g.say(q))
  const line = (key: FlowLine["key"], sign: FlowLine["sign"], label: string, note: string | null, value: string | null, total = false): FlowLine =>
    ({ key, sign, label, note, value, total })
  const lines: FlowLine[] = [
    line("start", "", `Inventory of ${from}`, inBox(r.start), val(g.start)),
    line("in", "+", "Came in", inBox(r.cameIn), val(g.cameIn)),
    line("sold", "−", "Sold", r.sold === null ? "no recipe uses it" : r.enough ? `mostly ${dishSay(r.enough.dish)}` : null, val(g.sold)),
  ]
  if (r.trim.state === "measured") {
    const exact = trimQty(r)
    lines.push(exact === null
      // Measured, but nothing sold to scale it by: an unknown, never "0 lb".
      ? line("trim", "−", "Cut off as trim", "nothing sold", NO_VALUE)
      : line("trim", "−", "Cut off as trim", `${Math.round((exact / (r.sold! + exact)) * 100)}%`, val(g.trim)))
  } else if (r.trimApplies) {
    lines.push(line("trim", "−", "Trim not measured", "none taken off", null))
  }
  lines.push(line("thrown", "−", "Thrown out, logged", null, val(g.thrownOut)))
  if (r.otherLogged > 0) lines.push(line("other", "−", "Theft, sent back", null, val(g.otherLogged)))
  lines.push(
    line("should", "=", "Should be there", null, val(g.should), true),
    line("found", "", `Found ${to}`, inBox(r.found), val(g.found)),
    flowAnswer(r, g),
  )
  return lines
}

/** The last line: Short, or More than expected, said as a size and never as a negative short. */
export function flowAnswer(r: MissingRow, g: FlowFigures = flowFigures(r)): FlowLine {
  const short = r.untold ? null : g.short
  const u = unitSay(r.unit)
  const money = r.dollars === null ? "no price" : usd(r.dollars)
  const answer = (label: string, value: string | null): FlowLine => ({ key: "answer", sign: "", label, note: null, value, total: true })
  if (short === null) return answer("Can't tell", null)
  if (short === 0) return answer("As expected", null)
  return short > 0 ? answer("Short", `${g.say(short)}${u} · ${money}`) : answer("More than expected", `${g.say(-short)}${u} · ${money}`)
}

export type FlowPart = { key: "sold" | "trim" | "logged" | "short"; qty: number; share: number }

/** The bar under the lines: what was used, split as the sentence is (sold, trim, logged, short). Null with nothing to draw. */
export function flowParts(r: MissingRow): FlowPart[] | null {
  if (r.untold) return null
  const g = flowFigures(r)
  const raw: Array<Omit<FlowPart, "share">> = [
    { key: "sold", qty: g.sold ?? 0 },
    { key: "trim", qty: g.trim ?? 0 },
    { key: "logged", qty: g.thrownOut + g.otherLogged },
    { key: "short", qty: g.short !== null && g.short > 0 ? g.short : 0 },
  ]
  const kept = raw.filter((p) => p.qty > 0)
  const all = kept.reduce((t, p) => t + p.qty, 0)
  return all > 0 ? kept.map((p) => ({ ...p, share: (p.qty / all) * 100 })) : null
}

const PART_SAY: Record<FlowPart["key"], string> = { sold: "sold", trim: "cut off as trim", logged: "thrown out or logged", short: "short" }

/** The bar in words, for a screen reader: "70 lb used: 46 sold, 14 cut off as trim, 3 thrown out or logged, 7 short". */
export function flowBarSay(r: MissingRow, parts: ReadonlyArray<FlowPart>): string {
  const g = flowFigures(r)
  const head = g.used !== null && g.short !== null && g.short >= 0 ? `${g.say(g.used)}${unitSay(r.unit)} used` : "Taken off the shelf"
  return `${head}: ${parts.map((p) => `${g.say(p.qty)} ${PART_SAY[p.key]}`).join(", ")}`
}

/** "7 lb is enough for about 143 Chris's Way orders" (an add-on) or "... 40 Smash Burger" (a menu item). Null unless short and a dish uses it. */
export function enoughSay(r: MissingRow): string | null {
  const g = flowFigures(r)
  if (!r.enough || r.untold || g.short === null || !(g.short > 0)) return null
  if (!(r.enough.n >= 1)) return null
  const dish = dishSay(r.enough.dish)
  const what = /^mod:/i.test(r.enough.dish.trim()) ? `${dish} orders` : dish
  return `${g.say(g.short)}${unitSay(r.unit)} is enough for about ${r.enough.n.toLocaleString("en-US")} ${what}.`
}

/**
 * "7 lb is 10% of what was used; within what size alone can swing (about
 * 8%)." Only for a short item whose trim was measured with a spread; nothing
 * otherwise. The share is the exact figures'.
 */
export function spreadSay(r: MissingRow): string | null {
  const g = flowFigures(r)
  const short = r.expected === null ? null : r.expected - r.found
  const used = r.cameIn === null ? null : r.start + r.cameIn - r.found
  if (r.untold || short === null || g.short === null || !(g.short > 0) || r.spread === null || r.withinSpread === null || used === null || !(used > 0)) return null
  const swing = r.withinSpread ? "within what size alone can swing" : "more than size alone can swing"
  return `${g.say(g.short)}${unitSay(r.unit)} is ${Math.round((short / used) * 100)}% of what was used; ${swing} (about ${Math.round(r.spread * 100)}%).`
}

// ---------------------------------------------------------------------------
// Waste
// ---------------------------------------------------------------------------

export type WasteStore = {
  id: string
  name: string
  /** Net sales over the same seven days. Null when it was not read (nothing is logged) or there were none. */
  sales: number | null
}

export type WasteBoard = {
  /** Something has been logged at some store, at any time. */
  ever: boolean
  /** The last seven days, oldest first, the store's days as YYYY-MM-DD. */
  days: string[]
  stores: WasteStore[]
  /** Thrown out in the last seven days, every store, newest first. */
  list: WasteEntry[]
  /** What can be logged, in list order. */
  items: WasteItem[]
}

export const wasteIn = (board: WasteBoard, scope: string) => (scope === ALL ? board.list : board.list.filter((e) => e.storeId === scope))

/** Σ of the priced entries. Null when none has a price: an unknown, never $0. */
export function wasteDollars(list: ReadonlyArray<Pick<WasteEntry, "dollars">>): number | null {
  const priced = list.filter((e) => e.dollars !== null)
  return priced.length ? priced.reduce((t, e) => t + e.dollars!, 0) : null
}

export function wasteLine(board: WasteBoard, scope: string): HomeLineSay {
  const list = wasteIn(board, scope)
  if (list.length === 0) {
    return board.ever
      ? { answer: "Nothing logged this week", sub: "Last 7 days · so it sits inside the lines above", sure: "cant" }
      : { answer: "Never logged", sub: "At any store, so it hides in the lines above", sure: "cant" }
  }
  const d = wasteDollars(list)
  const logs = `${list.length} ${list.length === 1 ? "log" : "logs"}`
  const quiet = scope === ALL ? board.stores.filter((s) => !board.list.some((e) => e.storeId === s.id)) : []
  return {
    answer: d === null ? `${logs}, no prices yet` : `${usd(d)} thrown out`,
    sub: `Last 7 days · ${logs}${quiet.length > 0 ? ` · none at ${listWords(quiet.map((s) => s.name))}` : ""}`,
    sure: quiet.length > 0 ? "rough" : "sure",
  }
}

const dayOf = (iso: string) => dayKeyFmt.format(new Date(iso))
export const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"]
/** The weekday letter of a YYYY-MM-DD day. */
export const dayLetter = (day: string) => DAY_LETTERS[new Date(`${day}T12:00:00Z`).getUTCDay()]

/** Per store, how many entries each of the seven days holds. */
export function wasteGrid(board: WasteBoard): Array<{ id: string; name: string; byDay: number[]; total: number }> {
  return board.stores.map((s) => {
    const mine = board.list.filter((e) => e.storeId === s.id)
    const byDay = board.days.map((d) => mine.filter((e) => dayOf(e.at) === d).length)
    return { id: s.id, name: s.name, byDay, total: mine.length }
  })
}

/** The items thrown out most, by dollars, each with the reason most of it went under. */
type WasteTopItem = Pick<WasteEntry, "ingredientId" | "name" | "rawName" | "hasPhoto"> & { dollars: number }
export function wasteTop(list: ReadonlyArray<WasteEntry>, n = 3): Array<WasteTopItem & { mostly: string }> {
  const by = new Map<string, WasteTopItem & { reasons: Map<string, number> }>()
  for (const e of list) {
    if (e.dollars === null) continue
    const cur = by.get(e.name) ?? { ingredientId: e.ingredientId, name: e.name, rawName: e.rawName, hasPhoto: e.hasPhoto, dollars: 0, reasons: new Map<string, number>() }
    cur.dollars += e.dollars
    cur.reasons.set(e.reason, (cur.reasons.get(e.reason) ?? 0) + e.dollars)
    by.set(e.name, cur)
  }
  return [...by.values()]
    .sort((a, b) => b.dollars - a.dollars)
    .slice(0, n)
    .map((x) => ({ ingredientId: x.ingredientId, name: x.name, rawName: x.rawName, hasPhoto: x.hasPhoto, dollars: x.dollars, mostly: `mostly ${[...x.reasons].sort((a, b) => b[1] - a[1])[0][0].toLowerCase()}` }))
}

/** "Fries, dropped, 1 case": one waste entry in words. */
export function wasteSay(item: string, reason: string, qty: number, unit: string): string {
  return `${item}, ${reason.toLowerCase()}, ${qty.toLocaleString("en-US")} ${unit.toLowerCase()}`
}

/**
 * "Save · Hollywood · Fries, dropped, 1 case": the button reads back what it
 * will save and where. Until every part is picked it says which is missing,
 * the store first: an entry is never saved to a store nobody chose.
 */
/**
 * A save or an Undo that did not reach the server (the connection dropped, the
 * server did not answer): `useAct` reports it as "network". Said in words,
 * with the entry left as it was so the next tap tries again.
 */
export const NOT_SAVED = "That didn't save. Try again."
/** The words for a failed save or Undo: the action's own when it gave one, else `NOT_SAVED`. */
export const failSay = (error: string) => (error === "network" || !error.trim() ? NOT_SAVED : error)

export function saveSay(store: string | null, item: string | null, reason: string | null, qty: number, unit: string | null): string {
  if (!store) return "Pick a store first"
  if (!item) return `Pick what was thrown out · ${store}`
  if (!reason) return `Pick why · ${store} · ${item}`
  if (!(qty > 0) || !unit) return `Say how much · ${store} · ${item}`
  return `Save · ${store} · ${wasteSay(item, reason, qty, unit)}`
}
