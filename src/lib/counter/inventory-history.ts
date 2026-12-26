import type { PlainStore } from "@/lib/counter/adapters/inventory-plain"
import { missingDollars } from "@/lib/counter/inventory-plain"
import { latestJudged, weekTotals, type BoardCell, type BoardItem, type BoardPoint, type BoardWeek, type InventoryBoard } from "@/lib/counter/inventory-board"

/**
 * What History says about the board of inventories (`InventoryBoard`): which
 * were due and done, how a week's missing dollars compare, and which items go
 * missing week after week. Pure: every figure is the board's own, added up.
 */

const isIn = (c: BoardCell | undefined): boolean => c?.kind === "done" || c?.kind === "first"

/** An inventory not on the board: older than its weeks, never finished, or one of two in a week. */
export type OtherInventory = { id: string; store: string; day: string; state: "Finished" | "Not finished" | "Never finished"; items: number }

export type Due = {
  done: number
  due: number
  /** How many weeks those were due in. */
  weeks: number
  /** Stores with at least one inventory due, and how many each missed, most first. */
  missed: Array<{ store: PlainStore; n: number }>
}

/**
 * How many of the inventories due were done. One is due at a store every week
 * from its first inventory on; a week still being entered, or not started
 * while it can still be sent, is not late and not counted.
 */
export function dueOf(board: Pick<InventoryBoard, "stores" | "weeks">): Due {
  const out: Due = { done: 0, due: 0, weeks: 0, missed: [] }
  const weeks = new Set<string>()
  for (const store of board.stores) {
    const cells = board.weeks.map((w) => ({ key: w.key, c: w.cells[store.id] }))
    const first = cells.findIndex((x) => x.c?.kind === "first")
    const from = first >= 0 ? first : cells.some((x) => isIn(x.c)) ? 0 : cells.length
    const due = cells.slice(from).filter((x) => x.c && x.c.kind !== "open")
    if (due.length === 0) continue
    const done = due.filter((x) => isIn(x.c)).length
    due.forEach((x) => weeks.add(x.key))
    out.due += due.length
    out.done += done
    out.missed.push({ store, n: due.length - done })
  }
  out.weeks = weeks.size
  out.missed.sort((a, b) => b.n - a.n)
  return out
}

const names = (l: ReadonlyArray<string>) => (l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l[l.length - 1]}`)

/** The bold line after the figure: who never missed one, else who missed the most. */
export function dueWords(d: Due): string {
  if (d.due === 0) return ""
  if (d.done === d.due) return "None was missed."
  const never = d.missed.filter((m) => m.n === 0).map((m) => m.store.name)
  if (never.length > 0) return `${names(never)} never missed one.`
  const [a, b] = d.missed
  return b && b.n === a.n ? "Every store missed some." : `${a.store.name} missed the most, ${a.n}.`
}

/** The cell a page with nothing picked shows: the newest judged week, at the picked store or the one missing the most. */
export function openingCell(board: InventoryBoard, store: string | null): { week: BoardWeek; store: PlainStore } | null {
  const mine = board.stores.find((s) => s.id === store)
  const newest = [...board.weeks].reverse()
  if (mine) {
    const week = newest.find((w) => isIn(w.cells[mine.id])) ?? newest[0]
    return week ? { week, store: mine } : null
  }
  const judged = latestJudged(board)
  if (judged) {
    const t = weekTotals(judged, board.stores)
    return { week: judged, store: t.worst ?? t.judged[0] }
  }
  const week = newest.find((w) => board.stores.some((s) => isIn(w.cells[s.id]))) ?? newest[0]
  const first = week && (board.stores.find((s) => isIn(week.cells[s.id])) ?? board.stores[0])
  return week && first ? { week, store: first } : null
}

/** Below this a week's missing dollars are never tinted, however the others compare. */
const SMALL_DOLLARS = 25

/** The most any one inventory on the board was missing: what the tints are measured against. */
export function mostMissing(board: Pick<InventoryBoard, "weeks">): number {
  return Math.max(0, ...board.weeks.flatMap((w) => Object.values(w.cells).map((c) => (c.kind === "done" ? (missingDollars(c.tally) ?? 0) : 0))))
}

/** A cell's tint: how its dollars compare with the worst on the board, in thirds. */
export function tintOf(dollars: number, most: number): "good" | "warn" | "bad" {
  if (dollars < SMALL_DOLLARS || dollars < most / 3) return "good"
  return dollars < (most * 2) / 3 ? "warn" : "bad"
}

/** Whether any item in a finished inventory could be judged. */
export const judgedAny = (c: Extract<BoardCell, { kind: "done" }>) => c.tally.missing + c.tally.over + c.tally.ok > 0

export type StoodOut = { item: BoardItem; point: NonNullable<BoardPoint>; again: number }

/** One inventory's items missing a lot (most dollars first), then over-ordered. `again`: the other weeks on the board it was the same there. */
export function stoodOut(board: InventoryBoard, weekKey: string, storeId: string): StoodOut[] {
  const at = board.weeks.findIndex((w) => w.key === weekKey)
  return board.items
    .flatMap((item) => {
      const points = item.points[storeId] ?? []
      const point = points[at]
      if (!point || (point.tag !== "missing" && point.tag !== "over")) return []
      return [{ item, point, again: points.filter((p, i) => i !== at && p?.tag === point.tag).length }]
    })
    .sort((a, b) => Number(b.point.tag === "missing") - Number(a.point.tag === "missing") || (b.point.dollars ?? -1) - (a.point.dollars ?? -1))
}

/** An inventory's dollars missing in the week just before on the board. Null when there was none to judge. */
export function weekBefore(board: InventoryBoard, weekKey: string, storeId: string): number | null {
  const c = board.weeks[board.weeks.findIndex((w) => w.key === weekKey) - 1]?.cells[storeId]
  return c?.kind === "done" ? missingDollars(c.tally) : null
}

export type ItemWeek = {
  week: BoardWeek
  /** Whether it could be judged at one of the stores that week. */
  judged: boolean
  /** Null when it was not judged, or has no price. */
  dollars: number | null
  missing: number
  /** Missing a lot at one of the stores at least. */
  alot: boolean
}

export type ItemRun = {
  item: BoardItem
  weeks: ItemWeek[]
  /** Dollars missing over the weeks. Null when it has no price. */
  total: number | null
  /** The same in the item's own unit, for one with no price. */
  missing: number
  /** Weeks it was missing a lot. */
  alot: number
}

/** A judged item's dollars: nothing missing is $0. Null when something is missing and it has no price. */
const dollarsOf = (p: NonNullable<BoardPoint>): number | null => p.dollars ?? (p.missing ? null : 0)

const judged = (p: BoardPoint | undefined): p is NonNullable<BoardPoint> => p != null && p.tag !== "cant"

function runOf(item: BoardItem, weeks: ReadonlyArray<{ w: BoardWeek; i: number }>, storeIds: ReadonlyArray<string>): ItemRun {
  const out: ItemWeek[] = weeks.map(({ w, i }) => {
    const at = storeIds.map((s) => item.points[s]?.[i]).filter(judged)
    const priced = at.map(dollarsOf).filter((d) => d !== null)
    return {
      week: w,
      judged: at.length > 0,
      dollars: at.length > 0 && priced.length === at.length ? priced.reduce((n, d) => n + d, 0) : null,
      missing: at.reduce((n, p) => n + (p.missing ?? 0), 0),
      alot: at.some((p) => p.tag === "missing"),
    }
  })
  const seen = out.filter((x) => x.judged)
  return {
    item,
    weeks: out,
    total: seen.every((x) => x.dollars !== null) ? seen.reduce((n, x) => n + (x.dollars ?? 0), 0) : null,
    missing: out.reduce((n, x) => n + x.missing, 0),
    alot: out.filter((x) => x.alot).length,
  }
}

/** The weeks with a judged inventory at one of the stores, oldest first, each with its place in an item's points. */
const judgedWeeks = (board: InventoryBoard, storeIds: ReadonlyArray<string>) =>
  board.weeks.map((w, i) => ({ w, i })).filter(({ w }) => storeIds.some((s) => w.cells[s]?.kind === "done"))

/** Every item over the weeks judged, most dollars missing first; `cant` are the ones no week could be judged for. */
export function itemRuns(board: InventoryBoard, store: string | null): { runs: ItemRun[]; weeks: number; cant: BoardItem[] } {
  const ids = store ? [store] : board.stores.map((s) => s.id)
  const weeks = judgedWeeks(board, ids)
  const runs: ItemRun[] = []
  const cant: BoardItem[] = []
  for (const item of board.items) {
    const points = weeks.flatMap(({ i }) => ids.map((s) => item.points[s]?.[i]))
    if (points.some(judged)) runs.push(runOf(item, weeks, ids))
    else if (points.some((p) => p != null)) cant.push(item)
  }
  runs.sort((a, b) => (b.total ?? -1) - (a.total ?? -1) || b.alot - a.alot || a.item.name.localeCompare(b.item.name))
  return { runs, weeks: weeks.length, cant }
}

/** One item at each store over the same weeks. `judged` false: no inventory there could judge it. */
export function byStore(board: InventoryBoard, item: BoardItem): Array<{ store: PlainStore; run: ItemRun; judged: boolean }> {
  return board.stores.map((store) => {
    const weeks = judgedWeeks(board, [store.id])
    return { store, run: runOf(item, weeks, [store.id]), judged: weeks.some(({ i }) => judged(item.points[store.id]?.[i])) }
  })
}

/** Where to look at an item first: the store and week it was missing the most dollars. Null when nothing was missing. */
export function worstOf(board: InventoryBoard, item: BoardItem, store: string | null): { week: BoardWeek; store: PlainStore } | null {
  let best: { week: BoardWeek; store: PlainStore; dollars: number } | null = null
  for (const s of board.stores) {
    if (store && s.id !== store) continue
    board.weeks.forEach((week, i) => {
      const p = item.points[s.id]?.[i]
      if (judged(p) && (p.dollars ?? 0) > (best?.dollars ?? 0)) best = { week, store: s, dollars: p.dollars ?? 0 }
    })
  }
  return best
}

/** Which weeks: "Missing a lot in 2 of 7 weeks", "Never missing a lot". */
export const alotWords = (n: number, of: number) => (n > 0 ? `Missing a lot in ${n} of ${of} ${of === 1 ? "week" : "weeks"}` : "Never missing a lot")
