import { countItems } from "@/lib/counter/adapters/count"
import { addDays, dayLabel } from "@/lib/checks/time"
import type { SectionData } from "@/lib/counter/section-data"
import { lookFirst, openingOf, type LiveView, type ThisWeek, type WeekStores } from "@/lib/counter/this-week"
import { countWeekOf } from "@/lib/inventory/count-week"
import { PLACES, placeOf } from "@/lib/inventory/places"
import { prisma } from "@/lib/prisma"
import { historyReads, loadInventoryBoard, loadOpenCounts, openWeekKey, type Reads } from "./inventory-board"
import { saved } from "./inventory-home"
import { asTyped, latestBoardOf, listOf, loadDismissed, mark, storeCounts, storeWeekOf } from "./inventory-plain"
import { loadFlowRead } from "./item-flow"
import { classify, guardSection, type StreamedSections } from "./types"

/**
 * Inventory, This week: the board's eight weeks (`loadInventoryBoard`) and
 * the rows of the week it opens on, at every store.
 *
 *  - With nothing saved, the board, every store's latest week ("Did this
 *    move?") and the opening rows are built from ONE read (`historyReads`).
 *  - Another week, picked on the page (`openWeek`), reads that week and the
 *    one before it at every store, once, and is saved like the rest.
 *  - An inventory being entered (`loadLive`) is never saved.
 *
 * Tenancy: `accountId` on every read, as `inventory-plain.ts` says.
 */

const keyOf = (at: string) => countWeekOf(new Date(at)).startDay

/** One calendar week at every store with a judged inventory in it. */
export async function loadWeekStores(accountId: string, key: string, reads: Reads = historyReads(accountId)): Promise<WeekStores> {
  return (await saved(`plain-stores:${key}`, accountId, async (): Promise<WeekStores> => {
    const base = await reads.base()
    const picks = base.stores.flatMap((s) => {
      const counts = storeCounts(base.finished, s.id)
      const at = counts.map((c) => keyOf(c.at)).lastIndexOf(key)
      return at >= 1 ? [{ storeId: s.id, counts, at, latest: at === counts.length - 1 }] : []
    })
    if (picks.length === 0) return {}
    // A question needs this store's latest week, and another store with a week of its own.
    const ask = picks.some((p) => p.latest) && base.stores.filter((s) => storeCounts(base.finished, s.id).length > 1).length > 1
    const [latest, dismissed] = await Promise.all([
      ask ? saved("plain-latest", accountId, async () => {
        const { flows } = await reads.flows()
        return latestBoardOf(base, (id) => flows.get(id)?.at(-1))
      }) : null,
      ask ? loadDismissed(accountId) : new Set<string>(),
    ])
    // The eight weeks are already being read: slice them. Else only the two weeks this needs.
    const whole = reads.started()
    const read = whole ? await reads.flows() : await loadFlowRead({ accountId, asks: picks.map((p) => ({ storeId: p.storeId, marks: p.counts.slice(Math.max(0, p.at - 2), p.at + 1).map(mark) })) })
    return Object.fromEntries(picks.flatMap((p) => {
      const flows = read.flows.get(p.storeId) ?? []
      const i = whole ? p.at - 1 : flows.length - 1
      const week = storeWeekOf({ base, storeId: p.storeId, at: p.at, week: flows[i], before: i > 0 ? flows[i - 1] : undefined, moves: read.moves, latest, dismissed })
      return week ? [[p.storeId, week]] : []
    }))
  })) ?? {}
}

export type OpenAt = { week: string | null; store: string | null; inv: string | null }

export async function loadThisWeek(accountId: string, pick: OpenAt, now = new Date()): Promise<ThisWeek | null> {
  const reads = historyReads(accountId)
  const board = await loadInventoryBoard(accountId, now, reads)
  if (!board) return null
  const { week, store } = openingOf(board, pick)
  const judged = Object.values(week.cells).some((c) => c.kind === "done")
  return {
    stores: board.stores,
    weeks: board.weeks.map((w, i) => ({ ...w, look: lookFirst(board, i) })),
    list: board.list,
    open: week.key,
    store,
    rows: judged ? await loadWeekStores(accountId, week.key, reads) : {},
  }
}

/** Rows under "Just counted". */
const RECENT = 8

/** One store's inventory for the week starting on `weekKey`, as it is being entered: three reads, never saved. An inventory open for another week is not this one's. */
export async function loadLive(accountId: string, storeId: string, weekKey: string, now = new Date()): Promise<LiveView | null> {
  const [items, open, finished] = await Promise.all([
    countItems(accountId),
    loadOpenCounts(accountId, now, storeId),
    // This week's and last week's finished ones: which week an open one is for, and whether it was sent meanwhile.
    prisma.stockCount.findMany({
      where: { storeId, store: { accountId }, status: "COMPLETED", countedAt: { gte: countWeekOf(new Date(countWeekOf(now).start.getTime() - 1)).start, lte: now } },
      select: { id: true, countedAt: true },
    }),
  ])
  const current = countWeekOf(now)
  const previous = countWeekOf(new Date(current.start.getTime() - 1))
  const has = (key: string) => finished.some((c) => countWeekOf(c.countedAt).startDay === key)
  const did = { previous: has(previous.startDay), current: has(current.startDay) }
  const count = open[0] && openWeekKey(open[0], now, did) === weekKey ? open[0] : null
  const week = weekKey === previous.startDay ? previous : current
  const list = listOf(items)
  const byId = new Map(list.map((i) => [i.id, i]))
  const lines = new Map((count?.lines ?? []).map((l) => [l.canonicalIngredientId, l]))
  // An item kept in two places is done in each once that place has a number.
  const stopDone = (stop: { id: string; canonicalIngredientId: string }) => {
    const l = lines.get(stop.canonicalIngredientId)
    if (!l) return false
    const b = l.breakdown
    return b && typeof b === "object" && !Array.isArray(b) ? Array.isArray((b as Record<string, unknown>)[stop.id]) : true
  }
  const stops = items.filter((i) => byId.has(i.canonicalIngredientId)).map((i) => ({ place: placeOf({ area: i.area, name: i.canonicalIngredient.name }), done: stopDone(i) }))
  return {
    state: count ? "open" : has(weekKey) ? "in" : "none",
    by: count?.by ?? null,
    startedAt: count?.startedAt.toISOString() ?? null,
    done: [...lines.keys()].filter((id) => byId.has(id)).length,
    total: list.length,
    places: PLACES.flatMap((p) => {
      const mine = stops.filter((s) => s.place === p.id)
      return mine.length > 0 ? [{ id: p.id, label: p.label, done: mine.filter((s) => s.done).length, of: mine.length }] : []
    }),
    recent: [...lines.values()]
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .flatMap((l) => {
        const item = byId.get(l.canonicalIngredientId)
        return item ? [{ id: item.id, name: item.name, rawName: item.rawName, hasPhoto: item.hasPhoto, typed: asTyped(l, item) ?? (noneTyped(l.breakdown) ? "None" : "Entered"), at: l.updatedAt.toISOString() }] : []
      })
      .slice(0, RECENT),
    until: dayLabel(addDays(week.endDay, 3)),
    now: now.toISOString(),
  }
}

export type ThisWeekSections = { week: SectionData<ThisWeek | null> }

export function getThisWeekSectionPromises(opts: { accountId: string } & OpenAt): StreamedSections<ThisWeekSections> {
  const { accountId, ...pick } = opts
  return {
    week: guardSection(
      classify(() => loadThisWeek(accountId, pick), { retryAction: "inventory.week", isEmpty: (d) => d === null, emptyReason: "no_stores" }),
      "inventory.week",
    ),
  }
}

/** Every box was typed as zero. Numbers that no longer fit the item's sizes are not none. */
const noneTyped = (breakdown: unknown) =>
  !!breakdown && typeof breakdown === "object" && !Object.values(breakdown).flat().some((v) => typeof v === "number" && v > 0)
