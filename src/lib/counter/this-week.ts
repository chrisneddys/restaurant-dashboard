import type { PlainRow, PlainStore, PlainWeek } from "@/lib/counter/adapters/inventory-plain"
import { latestJudged, weekTotals, type BoardStore, type BoardWeek, type InventoryBoard } from "@/lib/counter/inventory-board"
import { moveSums } from "@/lib/counter/inventory-moves"
import { num, qtyWords, usdWords, type WhoDid } from "@/lib/counter/inventory-plain"
import { clock, shortDay } from "@/lib/counter/when"
import type { Place } from "@/lib/inventory/places"

/** Inventory, This week: what the page is handed, which week and store it opens on, and its words. Pure. */

/** An item missing a lot, for "Look at these first". */
export type LookItem = Pick<PlainRow, "id" | "name" | "rawName" | "hasPhoto"> & { storeId: string; amount: string | null; dollars: number | null }

export type StripWeekData = BoardWeek & { look: LookItem[] }

/** One calendar week at every store that has one to judge, by store id. */
export type WeekStores = Record<string, PlainWeek>

export type ThisWeek = {
  stores: BoardStore[]
  weeks: StripWeekData[]
  /** How many items are on the list. */
  list: number
  /** The week and the store the page opens on. */
  open: string
  store: string
  /** The opening week, for every store. */
  rows: WeekStores
}

/** An inventory being entered, as `LiveInventory` draws it. */
export type LiveView = {
  /** "open": being entered. "none": not started. "in": sent since the page was drawn. */
  state: "open" | "none" | "in"
  by: string | null
  startedAt: string | null
  done: number
  total: number
  places: Array<{ id: Place; label: string; done: number; of: number }>
  recent: Array<Pick<PlainRow, "id" | "name" | "rawName" | "hasPhoto"> & { typed: string; at: string }>
  /** The last moment it can be sent in for its week: "Wed Dec 30". */
  until: string
  /** The server's clock, for "2 min ago". */
  now: string
}

/** Rows under "Look at these first". */
export const LOOK_CAP = 4

/** The items missing a lot in week `i`, every store, most dollars first, the ones with no price last. */
export function lookFirst(board: Pick<InventoryBoard, "items" | "stores">, i: number): LookItem[] {
  return board.items
    .flatMap((item) => board.stores.flatMap((s) => {
      const p = item.points[s.id]?.[i]
      if (p?.tag !== "missing") return []
      return [{
        id: item.id, name: item.name, rawName: item.rawName, hasPhoto: item.hasPhoto, storeId: s.id, dollars: p.dollars,
        amount: p.missing !== null && item.unit ? qtyWords(p.missing, item.unit) : null,
      }]
    }))
    .sort((a, b) => (b.dollars ?? -1) - (a.dollars ?? -1) || a.name.localeCompare(b.name))
    .slice(0, LOOK_CAP)
}

/** The store a week opens on: the one asked for, else missing the most, else being entered, else the first with an inventory, else the first. */
export function openStore(week: BoardWeek, stores: ReadonlyArray<PlainStore>, asked: string | null): string {
  if (asked && stores.some((s) => s.id === asked)) return asked
  const worst = weekTotals(week, stores).worst
  if (worst) return worst.id
  const at = (test: (c: BoardWeek["cells"][string]) => boolean) => stores.find((s) => week.cells[s.id] && test(week.cells[s.id]))?.id
  return at((c) => c.kind === "open" && c.countId !== null) ?? at((c) => c.kind === "done" || c.kind === "first") ?? stores[0].id
}

/** Which week and store the page opens on: `inv` (an inventory's id) names both, `week` and `store` one each; anything unknown is left out. */
export function openingOf(board: Pick<InventoryBoard, "stores" | "weeks">, pick: { week: string | null; store: string | null; inv: string | null }): { week: BoardWeek; store: string } {
  for (const w of pick.inv ? board.weeks : []) {
    for (const s of board.stores) {
      const c = w.cells[s.id]
      if (c && c.kind !== "none" && c.countId === pick.inv) return { week: w, store: s.id }
    }
  }
  const week = board.weeks.find((w) => w.key === pick.week) ?? latestJudged(board) ?? board.weeks[board.weeks.length - 1]
  return { week, store: openStore(week, board.stores, pick.store) }
}

/** "Hollywood", "Hollywood and Van Nuys", "Glendale, Hollywood and Van Nuys". */
export function names(stores: ReadonlyArray<Pick<PlainStore, "name">>): string {
  const n = stores.map((s) => s.name)
  return n.length < 2 ? (n[0] ?? "") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`
}

export type Say = Array<{ text: string; strong?: boolean }>

/** The sentence at the top, after the dollars when there are any. */
export function weekSay(week: BoardWeek, stores: ReadonlyArray<PlainStore>): Say {
  const t = weekTotals(week, stores)
  const of = (test: (c: BoardWeek["cells"][string]) => boolean) => stores.filter((s) => week.cells[s.id] && test(week.cells[s.id]))
  const say: Say = []
  if (t.judged.length > 0) {
    say.push({ text: t.dollars === null ? `Nothing missing has a price yet for the week ending ${week.end}.` : `of food is missing for the week ending ${week.end}.` })
    if (t.worst && t.judged.length > 1) say.push({ text: `${t.worst.name} is missing the most.`, strong: true })
    const unpriced = t.judged.filter((s) => weekTotals(week, [s]).dollars === null)
    if (t.dollars !== null && unpriced.length > 0) say.push({ text: `What is missing at ${names(unpriced)} has no price yet.` })
  }
  for (const s of of((c) => c.kind === "open" && c.countId !== null)) {
    const c = week.cells[s.id]
    if (c.kind === "open") say.push({ text: `${s.name} is counting now, ${c.done} of ${c.total} done.`, strong: true })
  }
  const waiting = of((c) => c.kind === "open" && c.countId === null)
  if (waiting.length > 0) say.push({ text: week.current ? `${names(waiting)} ${waiting.length > 1 ? "have" : "has"} not started.` : `${names(waiting)} can still be sent in for this week.` })
  const first = of((c) => c.kind === "first")
  if (first.length > 0) say.push({ text: `It was the first inventory at ${names(first)}.` })
  const none = of((c) => c.kind === "none")
  if (none.length > 0) {
    say.push(none.length === stores.length && stores.length > 1
      ? { text: `No store was counted for the week ending ${week.end}.` }
      : { text: `${names(none)} ${none.length > 1 ? "were" : "was"} not counted.` })
  }
  return say
}

/** The dot under a week: going on now, something missing a lot, a store not counted, or all well. */
export function weekTone(week: BoardWeek): { tone: "now" | "bad" | "late" | "ok"; say: string } {
  const cells = Object.values(week.cells)
  if (week.current) return { tone: "now", say: "this week" }
  if (cells.some((c) => c.kind === "done" && c.tally.missing > 0)) return { tone: "bad", say: "something is missing a lot" }
  if (cells.some((c) => c.kind === "none" || c.kind === "open")) return { tone: "late", say: "not every store was counted" }
  return { tone: "ok", say: "nothing is missing a lot" }
}

/** "Just now", "4 min ago"; null past an hour, where a clock time says it better. */
export function agoWords(at: string, now: string): string | null {
  const min = Math.floor((Date.parse(now) - Date.parse(at)) / 60_000)
  if (min < 1) return "Just now"
  return min < 60 ? `${min} min ago` : null
}

const isAre = (n: number) => (n === 1 ? "is" : "are")

/** How long what is left lasts at the week's own pace: "over a week", "about 3 weeks". Null when none sold. */
export function lastsWords(left: number, sold: number): string | null {
  if (!(sold > 0)) return null
  const n = left / sold
  return n < 1.75 ? "over a week" : `about ${Math.round(n)} weeks`
}

/** The sentence an open item leads with; the strong part carries what it came to. */
export function itemSay(row: Pick<PlainRow, "figs" | "unit" | "moves">, store: string): { say: Say; tone: "bad" | "warn" | "good" | null } {
  const { figs: f, unit } = row
  if (f.tag === "cant" || !unit || f.had === null || f.sold === null || f.left === null) return { say: [{ text: f.reason ?? "Not every figure is in yet." }], tone: null }
  const q = (n: number) => qtyWords(n, unit)
  const also = [
    ...moveSums(row.moves).flatMap((m) => (m.qty === null ? [] : [m.dir === "in" ? `got ${num(m.qty)} from ${m.store.name}` : `moved ${num(m.qty)} to ${m.store.name}`])),
    ...(f.logged > 0 ? [`threw out ${num(f.logged)}`] : []),
  ]
  const lead = `${store} had ${q(f.had)}${also.length > 0 ? `, ${also.join(", ")}` : ""} and sold ${num(f.sold)}.`
  const cost = f.dollars !== null && f.dollars >= 1 ? `, about ${usdWords(f.dollars)}` : ""
  if (f.tag === "missing" && f.missing !== null) {
    return { tone: "bad", say: [{ text: `${lead} ${f.left > 0 ? `${num(f.left)} ${isAre(f.left)}` : "None is"} on the shelf, so` }, { text: `${num(f.missing)} ${isAre(f.missing)} missing${cost}.`, strong: true }] }
  }
  if (f.tag === "over") {
    const lasts = lastsWords(f.left, f.sold)
    return { tone: "warn", say: [{ text: `${store} sold ${q(f.sold)} and still has ${num(f.left)}.` }, { text: lasts ? `That is ${lasts} of it on the shelf.` : "None of it sold this week.", strong: true }] }
  }
  if (f.extra !== null) return { tone: "warn", say: [{ text: lead }, { text: `It has ${q(f.extra)} more than it should.`, strong: true }, { text: "Some may have come from another store, or a bill is not in." }] }
  return {
    tone: "good",
    say: [{ text: `${lead} ${f.left > 0 ? `${num(f.left)} ${isAre(f.left)}` : "None is"} on the shelf.` }, { text: "It adds up.", strong: true }, ...(f.missing ? [{ text: `${num(f.missing)} ${isAre(f.missing)} missing${cost}, too little to worry about.` }] : [])],
  }
}

export type SumPart = { key: string; sign: "" | "+" | "\u2212" | "="; label: string; value: number | null; tone?: "bad" | "warn" | "good" }

/** The sum in the order it is done: started with + came in − sold − left = missing, each move and what was thrown out in its place. */
export function sumParts(row: Pick<PlainRow, "figs" | "moves">): SumPart[] {
  const f = row.figs
  const moves = moveSums(row.moves).map((m): SumPart => ({ key: `${m.dir}:${m.store.id}`, sign: m.dir === "in" ? "+" : "\u2212", label: m.dir === "in" ? `From ${m.store.name}` : `To ${m.store.name}`, value: m.qty }))
  return [
    { key: "start", sign: "", label: "Started with", value: f.start },
    { key: "in", sign: "+", label: "Came in", value: f.bought },
    ...moves.filter((m) => m.sign === "+"),
    { key: "sold", sign: "\u2212", label: "Sold", value: f.sold },
    ...(f.logged > 0 ? [{ key: "out", sign: "\u2212" as const, label: "Thrown out", value: f.logged }] : []),
    ...moves.filter((m) => m.sign !== "+"),
    { key: "left", sign: "\u2212", label: "Left", value: f.left },
    f.extra !== null
      ? { key: "end", sign: "=", label: "Extra", value: f.extra, tone: "warn" }
      : { key: "end", sign: "=", label: "Missing", value: f.missing, ...(f.missing === null ? {} : { tone: f.tag === "missing" ? "bad" as const : "good" as const }) },
  ]
}

/** "Counted Dec 20 at 9:42 pm by Ana M., took 34 min, done late". The time is when it was really done. */
export function countedWords(w: WhoDid): string {
  return [
    `Counted ${shortDay(new Date(w.doneAt))} at ${clock(new Date(w.doneAt))}${w.by ? ` by ${w.by}` : ""}`,
    w.minutes !== null ? `took ${w.minutes} min` : null,
    w.late ? "done late" : null,
  ].filter(Boolean).join(", ")
}
