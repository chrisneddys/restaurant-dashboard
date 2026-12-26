import type { PlainStore, PlainRow } from "@/lib/counter/adapters/inventory-plain"
import { missingDollars, type DisplayUnit, type PlainStatus, type Tally, type WhoDid } from "@/lib/counter/inventory-plain"

/**
 * Every store's inventories by the week they are filed in, newest week last:
 * what This week's strip and store rows and History's board are drawn from.
 * Loaded once for all of them by `adapters/inventory-board.ts`
 * (`loadInventoryBoard`); every figure in it is the item flow's, through the
 * same pure functions the rest of Inventory uses (`figsOf`, `tallyOf`).
 */
export type BoardCell =
  /** Finished, with an inventory before it to judge it by. */
  | { kind: "done"; countId: string; who: WhoDid; tally: Tally }
  /** Finished, but the store's first on file: nothing to compare it with. */
  | { kind: "first"; countId: string; who: WhoDid }
  /** No finished inventory for that week, and none can be sent for it now. */
  | { kind: "none" }
  /** The week can still be sent in: being entered now (`countId`), or not started. `total` is the list's length. */
  | { kind: "open"; countId: string | null; done: number; total: number; by: string | null; startedAt: string | null }

export type BoardWeek = {
  /** The Monday it starts, YYYY-MM-DD: the week's key in `?week=`. */
  key: string
  /** The Sunday it ends: "Dec 20" and "Sun, Dec 20". */
  end: string
  endLong: string
  /** The week going on now. */
  current: boolean
  /** By store id. */
  cells: Record<string, BoardCell>
}

/** One item at one store in one week. Null: no judged inventory that week. */
export type BoardPoint = { tag: PlainStatus; missing: number | null; dollars: number | null } | null

export type BoardItem = Pick<PlainRow, "id" | "name" | "rawName" | "hasPhoto"> & {
  unit: DisplayUnit | null
  /** By store id, one point per week in `InventoryBoard.weeks`' order. */
  points: Record<string, BoardPoint[]>
}

/** A store as the board holds it, with its crew's own inventory address (null: crew have no page there). */
export type BoardStore = PlainStore & { crewLink: string | null }

export type InventoryBoard = {
  stores: BoardStore[]
  /** Oldest first, at most eight, the current week last. */
  weeks: BoardWeek[]
  items: BoardItem[]
  /** How many items are on the list. */
  list: number
}

/** The newest week with a judged inventory at any store: where This week opens. Null with none. */
export function latestJudged(board: Pick<InventoryBoard, "weeks">): BoardWeek | null {
  return [...board.weeks].reverse().find((w) => Object.values(w.cells).some((c) => c.kind === "done")) ?? null
}

/** A week's missing dollars over the stores judged, and which store is missing the most. */
export function weekTotals(week: BoardWeek, stores: ReadonlyArray<PlainStore>): { dollars: number | null; worst: PlainStore | null; judged: PlainStore[]; not: PlainStore[] } {
  const done = stores.flatMap((s) => {
    const c = week.cells[s.id]
    return c?.kind === "done" ? [{ s, d: missingDollars(c.tally) }] : []
  })
  const priced = done.filter((x): x is { s: PlainStore; d: number } => x.d !== null)
  const worst = [...priced].sort((a, b) => b.d - a.d)[0]
  return {
    dollars: priced.length > 0 ? priced.reduce((n, x) => n + x.d, 0) : null,
    worst: worst && worst.d > 0 ? worst.s : null,
    judged: done.map((x) => x.s),
    not: stores.filter((s) => !done.some((x) => x.s.id === s.id)),
  }
}
