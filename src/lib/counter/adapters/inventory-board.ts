import { prisma } from "@/lib/prisma"
import { getAccountStores } from "@/lib/account-stores"
import { checkLink } from "@/lib/checks/crew"
import { countLink } from "@/lib/checks/text"
import { addDays, dayLabel } from "@/lib/checks/time"
import type { BoardCell, BoardItem, BoardPoint, BoardWeek, InventoryBoard } from "@/lib/counter/inventory-board"
import { weekEndLabel } from "@/lib/counter/inventory-plain"
import { STALE_OPEN_DAYS } from "@/lib/inventory/count-core"
import { countTargetWeek, countWeekFrom, countWeekOf, filedWeekOf, inLateWindow, isFiledStamp, lateWindowEnd } from "@/lib/inventory/count-week"
import { loadFlowRead, type WeekItemFlow } from "./item-flow"
import { saved } from "./inventory-home"
import { HISTORY_WEEKS, historyAsk, historyOf, loadBase, once, storeCounts, type Base, type PlainStore } from "./inventory-plain"

/**
 * Every store's last eight inventory weeks: what This week and History stand
 * on (types in `counter/inventory-board.ts`).
 *
 *  - The judged weeks: ONE all-stores load (the stores, the finished
 *    inventories, the list), then one `loadFlowWeeks` over every store's
 *    history marks. Each store's weeks are `historyOf`'s, the function Past
 *    weeks and an item's weeks use, so every tag and dollar is the one the
 *    store's screen shows. Saved in Redis under the inventory version.
 *  - The weeks that can still be sent in are read each time and never saved:
 *    one query for the inventories open now, by the account.
 *
 * A week is the calendar week an inventory is filed in (`countWeekOf`: Monday
 * 4 am to Monday 4 am), never the stretch between two inventories.
 *
 * Tenancy: `accountId` on every read, as `inventory-plain.ts` says.
 */

const DAY_MS = 86_400_000

/** The board as it is saved: a week nobody finished is "none" until `withOpen`, and no crew addresses. */
export type ClosedBoard = Omit<InventoryBoard, "stores"> & { stores: PlainStore[] }

/** What the board, every store's latest week and one week's rows are all built from: read at most once, and only when one of them is not saved. */
export type Reads = { base: () => Promise<Base>; flows: () => ReturnType<typeof loadFlowRead>; started: () => boolean }

/** The base, and ONE flow read over every store's last eight weeks. */
export function historyReads(accountId: string): Reads {
  let started = false
  const base = once(() => loadBase(accountId))
  const flows = once(async () => {
    started = true
    const b = await base()
    return loadFlowRead({ accountId, asks: b.stores.map((s) => historyAsk(b, s.id)).filter((a) => a.marks.length > 1) })
  })
  return { base, flows, started: () => started }
}

/** The last eight calendar weeks' Mondays, oldest first, the one going on now last. */
export function boardWeekKeys(now: Date): string[] {
  const start = countWeekOf(now).startDay
  return Array.from({ length: HISTORY_WEEKS }, (_, i) => addDays(start, -7 * (HISTORY_WEEKS - 1 - i)))
}

const keyOf = (at: string) => countWeekOf(new Date(at)).startDay

/** The board from the base and every store's weeks' flows. Pure. */
export function closedBoardOf(base: Base, flows: ReadonlyMap<string, ReadonlyArray<Map<string, WeekItemFlow>>>, now: Date): ClosedBoard {
  const all = boardWeekKeys(now)
  const current = all[all.length - 1]
  const byStore = base.stores.map((store) => {
    const counts = storeCounts(base.finished, store.id)
    const cells = new Map<string, BoardCell>()
    const figs = new Map<string, ReturnType<typeof historyOf>["weeks"][number]["items"]>()
    // Newest first: with two in one week, the week is the later one's.
    for (const w of historyOf(base, store.id, flows.get(store.id) ?? []).weeks) {
      const key = keyOf(w.who.at)
      if (cells.has(key)) continue
      cells.set(key, { kind: "done", countId: w.countId, who: w.who, tally: w.tally })
      figs.set(key, w.items)
    }
    const first = counts[0]
    if (first && !cells.has(keyOf(first.at))) cells.set(keyOf(first.at), { kind: "first", countId: first.id, who: first })
    return { id: store.id, cells, figs }
  })
  // Weeks before anyone's first inventory are not on the board; this one and the last always are.
  const from = all.findIndex((k, i) => i >= all.length - 2 || byStore.some((s) => s.cells.has(k)))
  const keys = all.slice(from)
  const weeks: BoardWeek[] = keys.map((key) => {
    const w = countWeekFrom(key)
    return {
      key,
      end: weekEndLabel(new Date(w.end.getTime() - 1)),
      endLong: dayLabel(w.endDay),
      current: key === current,
      cells: Object.fromEntries(byStore.map((s) => [s.id, s.cells.get(key) ?? { kind: "none" as const }])),
    }
  })
  const items: BoardItem[] = base.list.map((i) => ({
    id: i.id,
    name: i.name,
    rawName: i.rawName,
    hasPhoto: i.hasPhoto,
    unit: i.pick.ok ? i.pick.unit : null,
    points: Object.fromEntries(byStore.map((s) => [s.id, keys.map((k): BoardPoint => {
      const f = s.figs.get(k)?.[i.id]
      return f ? { tag: f.tag, missing: f.missing, dollars: f.dollars } : null
    })])),
  }))
  return { stores: base.stores, weeks, items, list: base.list.length }
}

/** An inventory being entered now. */
export type OpenCount = { id: string; storeId: string; countedAt: Date; startedAt: Date; by: string | null; lines: ReadonlyArray<{ canonicalIngredientId: string; updatedAt: Date; breakdown?: unknown }> }

/** The inventories open at every store, or at one, newest first: one query, never saved. `breakdown` is read for one store only. */
export async function loadOpenCounts(accountId: string, now = new Date(), storeId?: string): Promise<OpenCount[]> {
  const rows = await prisma.stockCount.findMany({
    where: { ...(storeId ? { storeId } : {}), store: { accountId }, status: "IN_PROGRESS", startedAt: { gte: new Date(now.getTime() - STALE_OPEN_DAYS * DAY_MS) } },
    orderBy: { startedAt: "desc" },
    select: {
      id: true, storeId: true, countedAt: true, startedAt: true,
      countedByCrewMember: { select: { firstName: true, lastName: true } },
      countedByUser: { select: { name: true } },
      lines: { select: { canonicalIngredientId: true, updatedAt: true, breakdown: storeId !== undefined } },
    },
  })
  return rows.map(({ countedByCrewMember: crew, countedByUser: user, ...c }) => ({
    ...c,
    by: crew ? [crew.firstName, crew.lastName].filter(Boolean).join(" ") || null : (user?.name?.trim() || null),
  }))
}

/**
 * The week an open inventory will be filed in when it is sent: the counter's
 * pick while the week before can still be sent (`countTargetWeek`); after
 * that, still the week it was stamped for when its last item was entered in
 * time (`finishStamp`, count-core.ts), else this week. Pure.
 */
export function openWeekKey(c: OpenCount, now: Date, finished: { previous: boolean; current: boolean }): string {
  if (inLateWindow(now)) {
    return countTargetWeek(now, { previousWeekHasFinishedCount: finished.previous, currentWeekHasFinishedCount: finished.current, choice: filedWeekOf(c.countedAt, now) }).startDay
  }
  const week = countWeekOf(c.countedAt)
  const last = Math.max(0, ...c.lines.map((l) => l.updatedAt.getTime()))
  if (!finished.previous && last > 0 && isFiledStamp(c.countedAt) && last < lateWindowEnd(week).getTime()) return week.startDay
  return countWeekOf(now).startDay
}

const isIn = (c: BoardCell | undefined) => c?.kind === "done" || c?.kind === "first"

/** Lays the weeks that can still be sent in over a saved board. Pure. */
export function withOpen<B extends ClosedBoard>(board: B, open: ReadonlyArray<OpenCount>, now: Date): B {
  const current = countWeekOf(now).startDay
  const previous = addDays(current, -7)
  const cell = (key: string, storeId: string) => board.weeks.find((w) => w.key === key)?.cells[storeId]
  const onList = new Set(board.items.map((i) => i.id))
  const at = new Map<string, { key: string; count: OpenCount }>()
  for (const c of open) {
    if (at.has(c.storeId)) continue
    at.set(c.storeId, { count: c, key: openWeekKey(c, now, { previous: isIn(cell(previous, c.storeId)), current: isIn(cell(current, c.storeId)) }) })
  }
  const canSend = (key: string) => key === current || (key === previous && inLateWindow(now))
  return {
    ...board,
    weeks: board.weeks.map((w) => ({
      ...w,
      cells: Object.fromEntries(board.stores.map((s) => {
        const was = w.cells[s.id] ?? { kind: "none" as const }
        const o = at.get(s.id)
        const mine = o?.key === w.key ? o.count : null
        if (isIn(was) || (!mine && !canSend(w.key))) return [s.id, was]
        return [s.id, {
          kind: "open" as const,
          countId: mine?.id ?? null,
          done: mine ? new Set(mine.lines.map((l) => l.canonicalIngredientId).filter((id) => onList.has(id))).size : 0,
          total: board.list,
          by: mine?.by ?? null,
          startedAt: mine?.startedAt.toISOString() ?? null,
        }]
      })),
    })),
  }
}

/** Every store's last eight inventory weeks. Null with no stores. `reads` when the caller builds more from the same read. */
export async function loadInventoryBoard(accountId: string, now = new Date(), reads = historyReads(accountId)): Promise<InventoryBoard | null> {
  const [board, open, rows] = await Promise.all([
    // The week in the key: a board saved on Sunday is not this week's on Monday.
    saved(`plain-board:${countWeekOf(now).startDay}`, accountId, async () => {
      const base = await reads.base()
      return base.stores.length === 0 ? null : closedBoardOf(base, (await reads.flows()).flows, now)
    }),
    loadOpenCounts(accountId, now),
    getAccountStores(accountId),
  ])
  if (!board) return null
  const code = new Map(rows.map((s) => [s.id, s.checkCode]))
  const stores = board.stores.map((s) => ({ ...s, crewLink: code.get(s.id) ? countLink(checkLink(code.get(s.id)!)) : null }))
  return withOpen({ ...board, stores }, open, now)
}
