import type { PlainStore } from "@/lib/counter/adapters/inventory-plain"
import type { DraftRow } from "@/lib/counter/adapters/draft-orders"
import type { SupplyRow } from "@/lib/checks/supply-words"
import type { SentItem, SentView } from "@/lib/counter/sent-orders"
import { daysLeftSay } from "@/lib/counter/days-left"
import { DEFAULT_COVER_DAYS } from "@/lib/counter/draft-orders"
import { num, qtyWords, usdWords, type DisplayUnit } from "@/lib/counter/inventory-plain"
import { weekdayDay } from "@/lib/counter/when"

/**
 * To order's page: what it shows and how it is said. Types, words and
 * arithmetic only, safe in the browser; `adapters/order-page.ts` loads it.
 */

/** One item to order: the draft's own line, less what the page does not print. */
export type OrderLine = Pick<
  DraftRow,
  "id" | "name" | "rawName" | "hasPhoto" | "onHand" | "perDay" | "order" | "counted" | "partial" | "cases" | "orderQty" | "buy" | "eachDollars" | "daysLeft" | "startDay" | "spare" | "urgent" | "sendIn" | "out"
>

/** One vendor's order at one store. */
export type StoreOrder = {
  /** Unique on the page: the store and the vendor. */
  key: string
  storeId: string
  /** The vendor as its orders are kept. Null for items no bill at this store names. */
  vendor: string | null
  leadDays: number
  /** False while `leadDays` is the usual guess. */
  leadSet: boolean
  /** Whole days until it has to be sent: 0 today, 1 tomorrow. */
  sendIn: number
  lines: OrderLine[]
}

/** What is true of a store's orders as a whole, said in its cards. */
export type OrderStoreView = {
  store: PlainStore
  /** Why its list is not to be trusted yet. Null when it can be. */
  doubt: string | null
  /** This week's inventory is entered and not finished. */
  open: boolean
  /** Items entered with a box of no size, so no amount can be given. */
  unsized: string | null
  /** Left off: more on the shelf than a week sells. */
  over: string[]
  /** Left off: on an order already sent. */
  onWay: string[]
  /** Recipes use them and the inventory list does not have them. */
  offList: string[]
}

export type Pictured = { rawName: string; hasPhoto: boolean }
export type SentOrderView = Omit<SentView, "items"> & { items: Array<SentItem & Pictured> }
/** What crew asked for, with the item's last inventory when it has one. */
export type AskedRow = SupplyRow & { last: { left: string; day: string } | null }

export type OrderPage = {
  /** The stores' day, YYYY-MM-DD. */
  today: string
  stores: OrderStoreView[]
  /** Soonest to send first, then the biggest. */
  orders: StoreOrder[]
  sent: SentOrderView[]
  asked: AskedRow[]
}

const DAY_MS = 86_400_000
const dayAt = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10)
/** "Tue". */
const weekday = (day: string) => weekdayDay(day).slice(0, 3)
export const things = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`

/** The amount a line starts at: whole cases or, with no case size, the item's own unit. */
export const startQty = (l: Pick<OrderLine, "cases" | "orderQty">): number => l.cases ?? Math.ceil(l.orderQty)

/** An order's money at the amounts on the screen. `dollars` is null when none of it has a price. */
export function orderMoney(lines: ReadonlyArray<OrderLine>, qtyOf: (l: OrderLine) => number): { dollars: number | null; items: number; unpriced: number } {
  const on = lines.filter((l) => qtyOf(l) > 0)
  const priced = on.filter((l) => l.eachDollars !== null)
  return {
    dollars: priced.length > 0 ? priced.reduce((t, l) => t + qtyOf(l) * l.eachDollars!, 0) : null,
    items: on.length,
    unpriced: on.length - priced.length,
  }
}

/** Under an order's total: "13 items", "13 items, 2 with no price". */
export const moneySay = (m: { items: number; unpriced: number }): string =>
  `${things(m.items, "item")}${m.unpriced > 0 ? `, ${m.unpriced === m.items ? "none has a price" : `${m.unpriced} with no price`}` : ""}`

export const DUE_WORDS = ["Send today", "Send tomorrow", "Can wait"] as const
export const dueOf = (o: Pick<StoreOrder, "sendIn">): 0 | 1 | 2 => (o.sendIn <= 0 ? 0 : o.sendIn === 1 ? 1 : 2)

/** The day it comes when sent on the day it should be. Null while the vendor's days are a guess: no day is made up. */
export const arriveIn = (o: Pick<StoreOrder, "sendIn" | "leadDays" | "leadSet">): number | null => (o.leadSet ? Math.max(0, o.sendIn) + Math.ceil(o.leadDays) : null)

/** "Send today and it should come Tue Dec 29". */
export function sendSay(o: StoreOrder, today: string): string {
  const due = dueOf(o)
  const send = due === 2 ? `Send by ${weekdayDay(dayAt(today, o.sendIn))}` : DUE_WORDS[due]
  const n = arriveIn(o)
  return n === null ? send : `${send} and it should come ${n === 0 ? "the same day" : weekdayDay(dayAt(today, n))}`
}

/** Days from the start of today until the shelf runs out. Null when they can't be read. */
const outIn = (l: Pick<OrderLine, "daysLeft" | "startDay" | "out">, today: string): number | null =>
  l.out ? 0 : l.daysLeft === null ? null : l.daysLeft + (l.startDay > today ? 1 : 0)

/** "Runs out today", "Runs out Tue", "9 days left". */
export function runOutSay(l: Pick<OrderLine, "daysLeft" | "startDay" | "out">, today: string): string {
  if (l.out) return "Out now, by the numbers"
  const n = outIn(l, today)
  if (n === null) return ""
  if (n >= 7) return daysLeftSay(l.daysLeft)
  const d = Math.floor(n)
  return d === 0 ? "Runs out today" : d === 1 ? "Runs out tomorrow" : `Runs out ${weekday(dayAt(today, d))}`
}

export type ShelfDay = { day: string; letter: string; /** How much of the day the shelf lasts, 0 to 1. */ full: number; arrives: boolean }

/** The next seven days, how far the shelf lasts into them and the day the order comes. Null when the days can't be read. */
export function shelfDays(l: OrderLine, o: StoreOrder, today: string): { days: ShelfDay[]; tone: "bad" | "warn" | "good" } | null {
  const n = outIn(l, today)
  if (n === null) return null
  const at = arriveIn(o)
  const before = n - (Math.max(0, o.sendIn) + o.leadDays)
  return {
    days: Array.from({ length: 7 }, (_, i) => {
      const day = dayAt(today, i)
      return { day, letter: weekday(day).charAt(0), full: Math.max(0, Math.min(1, n - i)), arrives: at === i }
    }),
    tone: before < 0 ? "bad" : before < l.spare ? "warn" : "good",
  }
}

/** Why this much, in the numbers it was worked out from. `so` is the part that says what the amount covers. */
export function whySay(l: OrderLine, o: StoreOrder, store: string): { from: string; so: string } {
  const read = l.counted.charAt(0).toLowerCase() + l.counted.slice(1)
  const left = l.out
    ? `Sales since the ${read} used more than it found, so this starts from an empty shelf. Check the shelf before you order.`
    : `About ${l.onHand} left, worked out from the ${read} and what sold since.${l.partial ? " Some deliveries since then can’t be read, so there may be more." : ""}`
  const lead = `${num(o.leadDays)} until it comes${o.leadSet ? "" : " (a guess until you type it)"}`
  return {
    from: `${left} ${store} uses about ${l.perDay} a day.`,
    so: `${l.order} covers about ${num(o.leadDays + DEFAULT_COVER_DAYS + l.spare)} days: ${lead}, ${DEFAULT_COVER_DAYS} after that and ${num(l.spare)} to be safe.`,
  }
}

/** The sentence beside the number of orders to send today. */
export function toSendSay(orders: ReadonlyArray<StoreOrder>, stores: ReadonlyArray<OrderStoreView>, qtyOf: (o: StoreOrder, l: OrderLine) => number): { today: number; say: string; strong: string; after: string } {
  const now = orders.filter((o) => dueOf(o) === 0)
  const later = orders.length - now.length
  const m = now.map((o) => orderMoney(o.lines, (l) => qtyOf(o, l)))
  const priced = m.flatMap((x) => (x.dollars === null ? [] : [x.dollars]))
  const unpriced = m.reduce((t, x) => t + x.unpriced, 0)
  const doubt = stores.filter((s) => s.doubt !== null)
  const cant = doubt.length === 0 ? "" : `We can\u2019t be sure about ${doubt.length === stores.length && stores.length > 1 ? "any store" : doubt.map((s) => s.store.name).join(" and ")} yet.`
  const strong = priced.length > 0
    ? `about ${usdWords(priced.reduce((t, d) => t + d, 0))}${unpriced > 0 ? `, and ${things(unpriced, "item")} with no price` : ""}.`
    : now.length === 0 && orders.length === 0 && doubt.length === 0 ? "You are covered." : ""
  return {
    today: now.length,
    say: `${now.length === 1 ? "order" : "orders"} to send today${strong && now.length > 0 ? "," : "."}`,
    strong,
    after: [later > 0 ? `${later}${now.length > 0 ? " more" : ""} can wait.` : "", cant].filter(Boolean).join(" "),
  }
}

/** How a sent order stands, in the words and tone every place on the page uses. */
export function sentState(s: Pick<SentView, "state" | "differs">): { words: string; tone: "good" | "warn" | "bad" | undefined } {
  if (s.state === "way") return { words: "On the way", tone: undefined }
  if (s.state === "late") return { words: "No bill yet", tone: "warn" }
  return s.differs.length > 0 ? { words: "Check the bill", tone: "bad" } : { words: "Bill matches", tone: "good" }
}

/** "1 more than you ordered", "Not on the bill". Empty when there is nothing to say. */
export function billedSay(i: Pick<SentItem, "qty" | "billed" | "how">): string {
  if (i.how === "missing") return "Not on the bill"
  if (i.how === "unsure") return "Can’t compare the amount"
  if (i.how !== "differs" || i.billed === null) return ""
  const d = Math.round((i.billed - i.qty) * 10) / 10
  return `${num(Math.abs(d))} ${d > 0 ? "more" : "fewer"} than you ordered`
}

export type Step = { label: string; day: string; mark: "done" | "bad" | null }
/** Sent, Arrives, Bill, Matches, each with its day when the app knows it. `reach` is how far along the line is, 0 to 1. */
export function sentSteps(s: SentOrderView): { steps: Step[]; reach: number } {
  const billed = s.state === "billed"
  const bad = billed && s.differs.length > 0
  return {
    steps: [
      { label: "Sent", day: s.sent, mark: "done" },
      { label: billed ? "Arrived" : "Arrives", day: billed ? "" : (s.due ?? "Day not set"), mark: billed ? "done" : null },
      { label: "Bill", day: s.bills[0]?.day ?? "", mark: billed ? "done" : null },
      { label: bad ? "Does not match" : "Matches", day: "", mark: bad ? "bad" : billed ? "done" : null },
    ],
    reach: billed ? 1 : 0,
  }
}

/** The order as plain text, to paste into a text or an email. `qty` is each line's amount as the owner left it. */
export function orderText(vendor: string, store: string, rows: ReadonlyArray<{ name: string; qty: number; unit: Pick<DisplayUnit, "one" | "noun"> }>): string {
  return [`${vendor} order for ${store}`, ...rows.filter((r) => r.qty > 0).map((r) => `- ${qtyWords(r.qty, r.unit)} ${r.name}`)].join("\n")
}
