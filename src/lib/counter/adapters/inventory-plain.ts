import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { getAccountStores } from "@/lib/account-stores"
import { shortStoreName } from "@/lib/checks/names"
import { layersFor, type Layer } from "@/lib/counter/count-layers"
import { recipeUnitWords } from "@/lib/counter/shown-unit"
import { plainName } from "@/lib/counter/plain-names"
import {
  barShares, calendarWeekLabel, displayUnit, inUnit, isLate, minutesTaken, plainItem, qtyWords, storeAccent, tallyOf, typedWords,
  weekEndLabel, weekLabel, weekStartsBetween, worstFirst,
  type DisplayUnit, type PlainFigures, type PlainStatus, type Tally, type UnitPick, type WhoDid,
} from "@/lib/counter/inventory-plain"
import { countWeekOf, countWeekStart, doneAtOf, flowMarks } from "@/lib/inventory/count-week"
import {
  hintKey, hintsFor, moveBoxesOf, moveHints, moveWords,
  type HintWeek, type MoveBoxes, type MoveHint, type PlainMove,
} from "@/lib/counter/inventory-moves"
import { dayLabel } from "@/lib/checks/time"
import type { SectionData } from "@/lib/counter/section-data"
import { countItems, type ItemRow } from "./count"
import { loadCrewSupplies } from "./crew-supplies"
import type { SupplyRow } from "@/lib/checks/supply-words"
import { loadFlowRead, loadFlowWeeks, movesIn, type StoreMove, type WeekItemFlow } from "./item-flow"
import { countedByNames, loadWeekBoard, saved } from "./inventory-home"
import { classify, guardSection, type StreamedSections } from "./types"
import type { WeekBoard } from "@/lib/counter/inventory-home"

/**
 * Inventory made plain (owner-picked layout C, 2026-12-17): the home's store
 * cards, one store's screen, and what its parts open on a tap.
 *
 * Every figure is the item flow's (`loadFlowWeeks` over `itemFlow`, the one
 * function that owns short), put in the item's own unit and judged by
 * `counter/inventory-plain.ts`. Nothing is worked out a second time.
 *
 * The reads (docs/query-rules.md):
 *  - Home: ONE all-stores load of each store's latest week (`loadLatestBoard`):
 *    the stores, the finished inventories (one query, every store), the list,
 *    and one `loadFlowWeeks` over every store's last two inventories, which
 *    reads bills, orders, lines and adjustments once each for all of them.
 *  - A store's screen: the picked week and the one before it, in one
 *    `loadFlowWeeks` over three inventories: orders and bills once for the
 *    widest span, sliced into the two weeks. Its moves after the store's last
 *    inventory come from the same read (`loadFlowRead`).
 *  - On a tap only (`lib/counter/actions/inventory-plain.ts`): an item's week
 *    by week and the other stores (`loadItemDetail`: the stores, the finished
 *    inventories and the list once, ONE `loadFlowWeeks` for the store's last
 *    eight weeks and the other stores' latest, the line as typed beside
 *    them), the sheet as typed (`loadSheet`, two inventories' lines), and
 *    Past weeks (the history).
 *  - A finished inventory's week is its `countedAt`; when it was really done
 *    (`doneAt`, its last line, read with the inventories in one grouped
 *    read) is what is printed, and its stretch is cut at `flowAt`
 *    (`flowMarks`).
 *  - Moves between stores ride in the flow (`loadFlowWeeks` reads them once
 *    for the account and slices them by store and week): every figure here is
 *    after them, and each row carries its week's moves. A store's latest week
 *    also asks "Did this move?" (`moveHints`) from the home's saved board
 *    (`plain-latest`, every store's latest week) and the store's own week:
 *    it reads nothing for the other stores while that board is saved, and
 *    when it is not, builds it once for the home too. The questions answered
 *    No are one read beside it (`loadDismissed`).
 *  - Each is `cache()`d for the request and saved in Redis under the
 *    inventory version (`saved`), so a write anywhere in Inventory rebuilds it.
 *
 * Tenancy: every function takes `accountId`, and every read carries it:
 * stores and the list directly, inventories through `store: { accountId }`,
 * the flow's own reads as `loadFlowWeeks` says.
 */

/** Weeks of history an item, Past weeks and the arrows reach back: the last eight inventories' weeks. */
export const HISTORY_WEEKS = 8
/** Finished inventories are read this far back, enough for eight weeks of a store that sometimes skips one. */
const FINISHED_BACK_DAYS = 200
const DAY_MS = 86_400_000

export type PlainStore = { id: string; name: string; accent: string }

/**
 * A finished inventory: which, when (filed `at`, really `doneAt`), by whom,
 * how long, and `flowAt`, where its stretch of orders, bills and logged
 * losses is cut (`flowMarks`, the one function that owns it).
 */
export type PlainCount = WhoDid & { id: string; storeId: string; flowAt: string }

type ListItem = {
  id: string
  name: string
  rawName: string
  hasPhoto: boolean
  cost: number | null
  pick: UnitPick
  /** The first box with no size on its list, for "Entered in buckets…". */
  unsizedBox: string | null
  /** How its trim was measured, in the owner's words. Null when nobody wrote it down. */
  trimNote: string | null
  /** What a loose one is called: "slices", for an item shown in sleeves. */
  use: DisplayUnit
  /** CountItem id → its layers, for reading a line as it was typed. */
  layersBy: Map<string, Layer[]>
  /** The boxes a move between stores is entered in. Null when it has no sized box. */
  boxes: MoveBoxes | null
}

/** One item's week as the screens draw it. */
export type PlainRow = {
  id: string
  name: string
  rawName: string
  hasPhoto: boolean
  unit: DisplayUnit | null
  figs: PlainFigures
  /** The same item's week before, for the change line. Null when there is no week before. */
  before: PlainFigures | null
  bar: ReturnType<typeof barShares>
  /** The week's moves to and from other stores, oldest first. */
  moves: PlainMove[]
  /**
   * Moves after the store's last finished inventory, oldest first: in no
   * finished week yet (the next one takes them in), listed under the item so
   * they can be seen and undone. Empty on the home's board.
   */
  since: PlainMove[]
  /** The boxes a move is entered in ("Moved to another store"). Null when it has no sized box. */
  boxes: MoveBoxes | null
}

export type PlainWeek = {
  /** The store's short name, for the sentence. */
  store: string
  /** The store's newest week. */
  latest: boolean
  /** The inventory that closes the week: the week's key in `?week=`. */
  countId: string
  label: string
  who: WhoDid
  rows: PlainRow[]
  tally: Tally
  /** The week before's tally, for "N the week before" and the sentence. */
  before: Tally | null
  storeId: string
  /** The week before's label, for a move put in "The week before". Null when there is no week before. */
  lastLabel: string | null
  /** The day the week on screen ends, for "Week ending Dec 14". */
  endLabel: string
  /**
   * What the move sheet needs to say where a move will show (`planMove`, the
   * rule the server saves by): every flow mark of this store and of each other
   * store, oldest first (ISO), and the index in `own` of the week on screen's
   * closing inventory.
   */
  plan: { own: string[]; end: number; others: Record<string, string[]> }
  /** The stores a move can go to. */
  others: PlainStore[]
  /** "Did this move?": only on the store's latest week, at most `HINTS_PER_STORE`. */
  hints: MoveHint[]
}

// ---------------------------------------------------------------------------
// The reads every screen shares
// ---------------------------------------------------------------------------

const loadStores = cache(async (accountId: string): Promise<PlainStore[]> =>
  (await getAccountStores(accountId)).map((s, i) => ({ id: s.id, name: shortStoreName(s.name), accent: storeAccent(i) })),
)

/**
 * Every store's finished inventories, newest first. Two reads side by side,
 * both through the account and over the same counts: the counts, and the
 * time of each one's last saved line (one grouped read, `doneAtOf`). Who: the
 * crew member with the PIN, else the user.
 */
export const loadFinished = cache(async (accountId: string, nowMs: number | null = null): Promise<PlainCount[]> => {
  const now = nowMs === null ? new Date() : new Date(nowMs)
  const where = { store: { accountId }, status: "COMPLETED" as const, countedAt: { gte: new Date(now.getTime() - FINISHED_BACK_DAYS * DAY_MS), lte: now } }
  const [stockRows, lastLines, names] = await Promise.all([
    prisma.stockCount.findMany({
      where,
      orderBy: { countedAt: "desc" },
      select: {
        id: true,
        storeId: true,
        countedAt: true,
        startedAt: true,
        completedAt: true,
        countedByCrewMemberId: true,
        countedByUserId: true,
      },
    }),
    prisma.stockCountLine.groupBy({ by: ["stockCountId"], where: { stockCount: where }, _max: { updatedAt: true } }),
    countedByNames(accountId),
  ])
  const rows = stockRows.map(({ countedByCrewMemberId, countedByUserId, ...c }) => ({
    ...c,
    countedByCrewMember: names.crew(countedByCrewMemberId),
    countedByUser: names.user(countedByUserId),
  }))
  return finishedOf(rows, new Map(lastLines.map((l) => [l.stockCountId, l._max.updatedAt ?? null])))
})

/** The finished inventories as the screens take them, newest first. Pure: `loadFinished`'s rows and each one's last line. */
export function finishedOf(
  rows: ReadonlyArray<{
    id: string
    storeId: string
    countedAt: Date
    startedAt: Date
    completedAt: Date | null
    countedByCrewMember: { firstName: string | null; lastName: string | null } | null
    countedByUser: { name: string | null } | null
  }>,
  lastLineAt: ReadonlyMap<string, Date | null>,
): PlainCount[] {
  const done = new Map(rows.map((c) => [c.id, doneAtOf({ countedAt: c.countedAt, completedAt: c.completedAt, lastLineAt: lastLineAt.get(c.id) ?? null })]))
  // Each store's flow marks, oldest first, over every one of its counts read.
  const flowAt = new Map<string, Date>()
  for (const storeId of new Set(rows.map((r) => r.storeId))) {
    const mine = rows.filter((r) => r.storeId === storeId).sort((a, b) => a.countedAt.getTime() - b.countedAt.getTime())
    flowMarks(mine.map((c) => ({ countedAt: c.countedAt, doneAt: done.get(c.id)! }))).forEach((at, i) => flowAt.set(mine[i].id, at))
  }
  return rows.map((c) => {
    const crew = c.countedByCrewMember
    const doneAt = done.get(c.id)!
    return {
      id: c.id,
      storeId: c.storeId,
      at: c.countedAt.toISOString(),
      doneAt: doneAt.toISOString(),
      flowAt: (flowAt.get(c.id) ?? c.countedAt).toISOString(),
      by: crew ? [crew.firstName, crew.lastName].filter(Boolean).join(" ") || null : (c.countedByUser?.name?.trim() || null),
      minutes: minutesTaken(c.startedAt, doneAt),
      late: isLate(c.countedAt, doneAt),
    }
  })
}

/** A store's finished inventories, oldest first, the last `HISTORY_WEEKS + 1` (eight weeks need nine). */
function storeCounts(all: ReadonlyArray<PlainCount>, storeId: string): PlainCount[] {
  return all.filter((c) => c.storeId === storeId).slice(0, HISTORY_WEEKS + 1).reverse()
}

/** The list, one entry per ingredient (an item kept in two places is one item), with the unit it is shown in. */
const loadList = cache(async (accountId: string): Promise<ListItem[]> => listOf(await countItems(accountId)))

export function listOf(rows: ReadonlyArray<ItemRow>): ListItem[] {
  const by = new Map<string, { row: ItemRow; layersBy: Map<string, Layer[]> }>()
  for (const r of rows) {
    const unit = r.canonicalIngredient.recipeUnit
    if (!unit) continue
    const layers = layersFor(r.layers, unit)
    const got = by.get(r.canonicalIngredientId)
    if (got) got.layersBy.set(r.id, layers)
    else by.set(r.canonicalIngredientId, { row: r, layersBy: new Map([[r.id, layers]]) })
  }
  return [...by.values()].map(({ row, layersBy }) => {
    const ing = row.canonicalIngredient
    const all = [...layersBy.values()].flat()
    const pick = displayUnit({ name: ing.name, recipeUnit: ing.recipeUnit!, layers: all })
    return {
      boxes: moveBoxesOf(layersBy, pick.ok ? pick.unit : null),
      id: row.canonicalIngredientId,
      name: plainName(ing.name),
      rawName: ing.name,
      hasPhoto: ing.photoBlobPathname != null,
      cost: ing.costPerRecipeUnit,
      pick: displayUnit({ name: ing.name, recipeUnit: ing.recipeUnit!, layers: all }),
      use: recipeUnitWords({ name: ing.name, recipeUnit: ing.recipeUnit! }),
      trimNote: ing.yieldNote ?? null,
      unsizedBox: all.find((l) => l.unsized)?.label ?? null,
      layersBy,
    }
  })
}

/** A finished inventory as a flow mark: cut at `flowAt` (`flowMarks`), never at the filed `at`. */
export const mark = (c: Pick<PlainCount, "id" | "flowAt">) => ({ countId: c.id, at: new Date(c.flowAt) })

export function figsOf(item: ListItem, flow: WeekItemFlow | undefined): PlainFigures {
  const f = flow ?? null
  const facts = {
    movedIn: f?.movedIn ?? 0,
    movedOut: f?.movedOut ?? 0,
    start: f?.start ?? null,
    cameIn: f?.cameIn ?? null,
    end: f?.end ?? null,
    sold: f?.sold ?? null,
    trim: f && f.trim.state === "measured" ? (f.trim.qty ?? 0) : 0,
    logged: f ? f.thrownOut + f.otherLogged : 0,
    short: f?.short ?? null,
    shortDollars: f?.shortDollars ?? null,
    rough: f?.rough ?? false,
  }
  const why = f
    ? { ...f.why, unsizedBox: item.unsizedBox }
    : { start: "missing" as const, end: "missing" as const, bills: "ok" as const, unreadable: [], recipe: "ok" as const, unsizedBox: item.unsizedBox }
  return plainItem(facts, why, item.pick)
}

/** A week's moves of one item as the screens show them: the other store by name and colour, the amount as entered. */
function plainMoves(moves: ReadonlyArray<StoreMove> | undefined, stores: ReadonlyArray<PlainStore>, item: ListItem): PlainMove[] {
  const unit = item.pick.ok ? item.pick.unit : null
  return (moves ?? []).flatMap((m) => {
    const store = stores.find((s) => s.id === m.otherStoreId)
    if (!store) return []
    return [{
      id: m.id,
      dir: m.dir,
      store,
      qty: unit ? inUnit(m.qty, unit) : null,
      words: moveWords(m.entered, m.qty, unit),
      saidAt: m.saidAt.toISOString(),
      by: m.by,
      source: m.source,
    }]
  })
}

function rowsOf(
  list: ReadonlyArray<ListItem>,
  stores: ReadonlyArray<PlainStore>,
  week: Map<string, WeekItemFlow> | undefined,
  before: Map<string, WeekItemFlow> | undefined,
  since?: ReadonlyMap<string, { list: StoreMove[] }>,
): PlainRow[] {
  return worstFirst(
    list.map((item) => {
      const flow = week?.get(item.id)
      const figs = figsOf(item, flow)
      return {
        moves: plainMoves(flow?.moves, stores, item),
        since: plainMoves(since?.get(item.id)?.list, stores, item),
        boxes: item.boxes,
        id: item.id,
        name: item.name,
        rawName: item.rawName,
        hasPhoto: item.hasPhoto,
        unit: item.pick.ok ? item.pick.unit : null,
        figs,
        before: before ? figsOf(item, before.get(item.id)) : null,
        bar: barShares(figs),
        tag: figs.tag,
        dollars: figs.dollars,
      }
    }),
  ).map(({ tag: _t, dollars: _d, ...row }) => row)
}

// ---------------------------------------------------------------------------
// Home: every store's latest week
// ---------------------------------------------------------------------------

/** One store's card. */
export type LatestStretchRow = {
  store: PlainStore
  /** Its newest finished inventory, even with no week to show yet. Null when it has none. */
  last: PlainCount | null
  /** Its latest week. Null until it has two finished inventories. */
  week: { countId: string; label: string; tally: Tally; rows: PlainRow[]; span: Span; weekKey: string } | null
}

/** A week's stretch, cut where its inventories are cut (`flowAt`), ISO. */
export type Span = { from: string; to: string }

/** The inventory week a closing inventory is filed in, as a "Did this move?" No is kept: its Monday. */
const weekKeyOf = (c: Pick<PlainCount, "at">) => countWeekOf(new Date(c.at)).startDay

export type LatestBoard = { stores: LatestStretchRow[]; list: number }

/**
 * Every store's latest week, from ONE all-stores load: the stores, the
 * finished inventories and the list, then one `loadFlowWeeks` over every
 * store's last two inventories. The home's cards, To order's left-off line and
 * an item's "at your other stores" all read this.
 */
export const loadLatestBoard = cache(async (accountId: string): Promise<LatestBoard | null> => {
  const [stores, finished, list] = await Promise.all([loadStores(accountId), loadFinished(accountId), loadList(accountId)])
  if (stores.length === 0) return null
  const base = { stores, finished, list }
  const flows = await loadFlowWeeks({ accountId, asks: latestAsks(base) })
  return latestBoardOf(base, (id) => flows.get(id)?.[0])
})

/**
 * THE rule for items left off an order (the owner's ask, 2026-12-17): tagged
 * Over-ordered on the store's latest inventory week, so there is more on the
 * shelf than the week sold. Per store id. To order, the one-item page, Ask
 * and Week ahead all read this, from the home's saved board. An item running
 * low is ordered whatever its tag says (`runningLow`): each caller keeps those.
 */
export async function loadOverOrdered(accountId: string): Promise<Map<string, Array<{ id: string; name: string }>>> {
  const board = await saved("plain-latest", accountId, () => loadLatestBoard(accountId))
  return new Map(
    (board?.stores ?? []).map((s) => [
      s.store.id,
      (s.week?.rows ?? []).filter((r) => r.figs.tag === "over").map((r) => ({ id: r.id, name: r.name })),
    ]),
  )
}

/** What the latest inventories found missing, and which ones: "14–20 Dec", or "3 stores". */
export type LatestMissing = { dollars: number; say: string }

/**
 * Every priced item's missing dollars at a store's latest inventory week, or
 * at every store's added up: the total Inventory and the weekly email print
 * (`tallyOf`). Null when no store asked has a week with a price in it.
 */
export async function loadLatestMissing(accountId: string, storeId: string | null): Promise<LatestMissing | null> {
  const board = await saved("plain-latest", accountId, () => loadLatestBoard(accountId))
  const weeks = (board?.stores ?? []).flatMap((s) =>
    (storeId === null || s.store.id === storeId) && s.week && s.week.tally.allMissingDollars !== null
      ? [{ store: s.store.name, label: s.week.label, dollars: s.week.tally.allMissingDollars }]
      : [],
  )
  if (weeks.length === 0) return null
  const dollars = weeks.reduce((t, w) => t + w.dollars, 0)
  const labels = new Set(weeks.map((w) => w.label))
  const when = labels.size === 1 ? weeks[0]!.label : "each store's latest week"
  const who = storeId !== null ? "" : weeks.length === 1 ? `${weeks[0]!.store}, ` : `${weeks.length} stores, `
  return { dollars, say: `${who}${when}` }
}

/** What every Inventory made plain read starts from: the stores, their finished inventories and the list. */
type Base = { stores: PlainStore[]; finished: PlainCount[]; list: ListItem[] }

/** Each store's last two inventories, as flow asks: the latest week of every store with two. */
function latestAsks(base: Base): Array<{ storeId: string; marks: ReturnType<typeof mark>[] }> {
  return base.stores.flatMap((s) => {
    const pair = storeCounts(base.finished, s.id).slice(-2)
    return pair.length === 2 ? [{ storeId: s.id, marks: pair.map(mark) }] : []
  })
}

/** The board from the base and each store's latest week's flow (`week`), whichever read it came from. Pure. */
function latestBoardOf(base: Base, week: (storeId: string) => Map<string, WeekItemFlow> | undefined): LatestBoard {
  return {
    list: base.list.length,
    stores: base.stores.map((store) => {
      const pair = storeCounts(base.finished, store.id).slice(-2)
      const last = pair.at(-1) ?? null
      const flow = week(store.id)
      if (!last || pair.length < 2 || !flow) return { store, last, week: null }
      const rows = rowsOf(base.list, base.stores, flow, undefined)
      return {
        store,
        last,
        week: {
          countId: last.id,
          label: weekLabel(pair[0].at, last.at),
          tally: tallyOf(rows.map((r) => r.figs)),
          rows,
          span: { from: pair[0].flowAt, to: last.flowAt },
          weekKey: weekKeyOf(last),
        },
      }
    }),
  }
}

/** The home card's slim form: no rows, only the three to look at. */
export type HomeCard = {
  store: PlainStore
  last: PlainCount | null
  week: { countId: string; label: string; tally: Tally; look: Array<Pick<PlainRow, "id" | "name" | "rawName" | "hasPhoto"> & { tag: PlainStatus }> } | null
}
export type HomeCards = { list: number; stores: HomeCard[] }

export function homeCardsOf(board: LatestBoard): HomeCards {
  return {
    list: board.list,
    stores: board.stores.map(({ store, last, week }) => ({
      store,
      last,
      week: week && {
        countId: week.countId,
        label: week.label,
        tally: week.tally,
        look: week.rows
          .filter((r) => r.figs.tag === "missing" || r.figs.tag === "over")
          .slice(0, 3)
          .map((r) => ({ id: r.id, name: r.name, rawName: r.rawName, hasPhoto: r.hasPhoto, tag: r.figs.tag })),
      },
    })),
  }
}

// ---------------------------------------------------------------------------
// One store's screen
// ---------------------------------------------------------------------------

export type StoreHead = {
  store: PlainStore
  stores: PlainStore[]
  /** The picked week's closing inventory, or null when the store has no week yet. */
  week: { countId: string; label: string; who: WhoDid; latest: boolean } | null
  /** The weeks the arrows step through, newest last. */
  older: string | null
  newer: string | null
  /** The store's newest finished inventory, for a store with only one. */
  last: PlainCount | null
}

/** The store, the stores to switch to and which week is open: no figure, so it is on screen first. */
export const loadStoreHead = cache(async (accountId: string, storeId: string, weekId: string | null): Promise<StoreHead | null> => {
  const [stores, finished] = await Promise.all([loadStores(accountId), loadFinished(accountId)])
  const store = stores.find((s) => s.id === storeId)
  if (!store) return null
  const counts = storeCounts(finished, storeId)
  const at = pickWeek(counts, weekId)
  const last = counts.at(-1) ?? null
  if (at < 1) return { store, stores, week: null, older: null, newer: null, last }
  const end = counts[at]
  return {
    store,
    stores,
    week: { countId: end.id, label: weekLabel(counts[at - 1].at, end.at), who: end, latest: at === counts.length - 1 },
    older: at >= 2 ? counts[at - 1].id : null,
    newer: at < counts.length - 1 ? counts[at + 1].id : null,
    last,
  }
})

/** The index of the picked week's closing inventory (the newest when none or an unknown one is asked for); -1 with fewer than two. */
function pickWeek(counts: ReadonlyArray<PlainCount>, weekId: string | null): number {
  if (counts.length < 2) return -1
  const i = weekId ? counts.findIndex((c) => c.id === weekId) : -1
  return i >= 1 ? i : counts.length - 1
}

/**
 * The answered-No "Did this move?" questions for the account, from the
 * inventory weeks still on a screen. One read, through both stores' account.
 */
export const loadDismissed = cache(async (accountId: string): Promise<Set<string>> => {
  const since = countWeekOf(new Date(Date.now() - FINISHED_BACK_DAYS * DAY_MS)).startDay
  const rows = await prisma.stockTransferDismissal.findMany({
    where: { fromStore: { accountId }, toStore: { accountId }, weekKey: { gte: since } },
    select: { fromStoreId: true, toStoreId: true, canonicalIngredientId: true, weekKey: true },
  })
  return new Set(rows.map((r) => hintKey(r.fromStoreId, r.toStoreId, r.canonicalIngredientId, r.weekKey)))
})

const NONE_DISMISSED: Promise<ReadonlySet<string>> = Promise.resolve(new Set())

/** Every store's latest week as the "Did this move?" rule reads it. */
function hintWeeks(latest: ReadonlyArray<{ store: PlainStore; week: LatestStretchRow["week"] }>): HintWeek[] {
  return latest.flatMap(({ store, week }) =>
    week ? [{ store, countId: week.countId, from: new Date(week.span.from), to: new Date(week.span.to), weekKey: week.weekKey, rows: week.rows }] : [],
  )
}

/** After every mark: a store's moves since its last inventory run to here. */
const NO_END = new Date(8.64e15)

/**
 * The picked week at one store and the week before it: one flow read over
 * three inventories, sliced, with the store's moves since its last inventory
 * from the same read. On the store's latest week, "Did this move?" from the
 * home's saved board (`plain-latest`) with this store's own week in it, and
 * the questions answered No read beside it: no read for any other store's
 * figures while that board is saved (the usual way in is from the home), and
 * the board built once, for the home as well, when it is not.
 */
export const loadStoreWeek = cache(async (accountId: string, storeId: string, weekId: string | null): Promise<PlainWeek | null> => {
  const [stores, finished, list] = await Promise.all([loadStores(accountId), loadFinished(accountId), loadList(accountId)])
  const store = stores.find((s) => s.id === storeId)
  if (!store) return null
  const counts = storeCounts(finished, storeId)
  const at = pickWeek(counts, weekId)
  if (at < 1) return null
  const latest = at === counts.length - 1
  const marks = counts.slice(Math.max(0, at - 2), at + 1)
  // A question needs another store with a week of its own.
  const ask = latest && latestAsks({ stores, finished, list }).some((a) => a.storeId !== storeId)
  const [read, board, dismissed] = await Promise.all([
    loadFlowRead({ accountId, asks: [{ storeId, marks: marks.map(mark) }] }),
    ask ? saved("plain-latest", accountId, () => loadLatestBoard(accountId)) : null,
    ask ? loadDismissed(accountId) : NONE_DISMISSED,
  ])
  const weeks = read.flows.get(storeId) ?? []
  const week = weeks.at(-1)
  const before = weeks.length > 1 ? weeks.at(-2) : undefined
  const since = movesIn(read.moves, storeId, new Date(counts[counts.length - 1].flowAt), NO_END)
  const rows = rowsOf(list, stores, week, before, since)
  const end = counts[at]
  let hints: MoveHint[] = []
  if (board) {
    // This store's own week as just read; every other store's from the board.
    const all = board.stores.map((s) => (s.store.id === storeId && s.week ? { ...s, week: { ...s.week, rows } } : s))
    hints = hintsFor(moveHints({ weeks: hintWeeks(all), dismissed }), storeId)
  }
  const own = finished.filter((c) => c.storeId === storeId).reverse()
  return {
    store: store.name,
    storeId,
    latest,
    countId: end.id,
    label: weekLabel(counts[at - 1].at, end.at),
    lastLabel: at >= 2 ? weekLabel(counts[at - 2].at, counts[at - 1].at) : null,
    endLabel: weekEndLabel(end.at),
    who: end,
    rows,
    tally: tallyOf(rows.map((r) => r.figs)),
    before: before ? tallyOf(rows.flatMap((r) => (r.before ? [r.before] : []))) : null,
    others: stores.filter((s) => s.id !== storeId),
    hints,
    plan: {
      own: own.map((c) => c.flowAt),
      end: own.findIndex((c) => c.id === end.id),
      others: Object.fromEntries(stores.filter((s) => s.id !== storeId).map((s) => [s.id, finished.filter((c) => c.storeId === s.id).reverse().map((c) => c.flowAt)])),
    },
  }
})

/** The account's "Did this move?" questions, every store, from the home's board and the answered-No ones: for the weekly email. Pure. */
export function boardHints(board: LatestBoard, dismissed: ReadonlySet<string>, now?: Date): MoveHint[] {
  return moveHints({ weeks: hintWeeks(board.stores), dismissed, now })
}

// ---------------------------------------------------------------------------
// On a tap: history, other stores, the sheet as typed
// ---------------------------------------------------------------------------

/** One week of a store's history: who took its closing inventory, and every item's figures. */
export type HistoryWeek = { countId: string; label: string; who: WhoDid; tally: Tally; items: Record<string, PlainFigures> }
export type StoreHistory = { weeks: HistoryWeek[]; units: Record<string, DisplayUnit | null> }

/** A store's last eight weeks, newest first, in one flow read (orders and bills once over the whole span). */
export async function loadStoreHistory(accountId: string, storeId: string): Promise<StoreHistory | null> {
  return saved(`plain-history:${storeId}`, accountId, async () => {
    const [stores, finished, list] = await Promise.all([loadStores(accountId), loadFinished(accountId), loadList(accountId)])
    const base = { stores, finished, list }
    if (!stores.some((s) => s.id === storeId)) return null
    const weeks = (await loadFlowWeeks({ accountId, asks: [historyAsk(base, storeId)] })).get(storeId) ?? []
    return historyOf(base, storeId, weeks)
  })
}

/** A store's history as a flow ask: every one of its last `HISTORY_WEEKS + 1` inventories. */
function historyAsk(base: Base, storeId: string) {
  return { storeId, marks: storeCounts(base.finished, storeId).map(mark) }
}

/** The history from the base and the store's weeks' flows, oldest first as `loadFlowWeeks` gives them. Pure. */
function historyOf(base: Base, storeId: string, weeks: ReadonlyArray<Map<string, WeekItemFlow>>): StoreHistory {
  const counts = storeCounts(base.finished, storeId)
  const out: HistoryWeek[] = weeks.map((w, i) => {
    const items: Record<string, PlainFigures> = {}
    for (const item of base.list) items[item.id] = figsOf(item, w.get(item.id))
    return { countId: counts[i + 1].id, label: weekLabel(counts[i].at, counts[i + 1].at), who: counts[i + 1], tally: tallyOf(Object.values(items)), items }
  })
  return { weeks: out.reverse(), units: Object.fromEntries(base.list.map((i) => [i.id, i.pick.ok ? i.pick.unit : null])) }
}

export type ItemDetail = {
  /** Week by week, newest first. `late`: done after the week it is filed in ended (`doneAt`). */
  weeks: Array<{ countId: string; label: string; by: string | null; late: boolean; figs: PlainFigures }>
  /** The same item at the other stores, each at its own latest week. */
  others: Array<{ store: PlainStore; label: string | null; figs: PlainFigures | null }>
  /** What was left at the close of the open week, as it was typed. Null when it was not entered box by box. */
  typed: string | null
  /** How its trim was measured, for a case of tomatoes in slices (`packBreakdown`). */
  trimNote: string | null
}

/** Runs `load` once, on the first call, and hands every caller the same promise. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let p: Promise<T> | null = null
  return () => (p ??= load())
}

/**
 * An item opened in place: its weeks, the other stores and the shelf as
 * typed. It runs in a server action, where `cache()` does not dedupe
 * (docs/query-rules.md 5), so it reads everything once and passes it down:
 *
 *  - the stores, the finished inventories and the list, once each, and only
 *    when something needs them;
 *  - ONE `loadFlowWeeks` for both the store's history and every other store's
 *    latest week (the recipes, bills, trims, lines and adjustments once; the
 *    store's own latest week is the last week of its history, the same
 *    stretch read the same way);
 *  - the line as typed, from the moment its inventory is known: at once with
 *    `weekId`, else as soon as the finished inventories are in.
 *
 * The history and the board are still kept in Redis under their own keys
 * (`saved`), so a warm one is not built again, and one built here serves the
 * store screen and the home. Figures are those `loadStoreHistory` and
 * `loadLatestBoard` give, built by the same pure functions.
 */
export async function loadItemDetail(accountId: string, storeId: string, ingredientId: string, weekId: string | null): Promise<ItemDetail | null> {
  const stores = once(() => loadStores(accountId))
  const finished = once(() => loadFinished(accountId))
  const list = once(() => loadList(accountId))
  const base = once(async (): Promise<Base> => {
    const [s, f, l] = await Promise.all([stores(), finished(), list()])
    return { stores: s, finished: f, list: l }
  })
  const flows = once(async () => {
    const b = await base()
    return loadFlowWeeks({ accountId, asks: [historyAsk(b, storeId), ...latestAsks(b).filter((a) => a.storeId !== storeId)] })
  })
  const closing = weekId ? Promise.resolve(weekId) : finished().then((f) => storeCounts(f, storeId).slice(-2)).then((c) => (c.length === 2 ? c[1].id : null))
  const lineRead = closing.then((id) => (id ? typedLineRow(accountId, storeId, id, ingredientId) : null))
  const [history, latest, items, line] = await Promise.all([
    saved(`plain-history:${storeId}`, accountId, async () => {
      const b = await base()
      if (!b.stores.some((s) => s.id === storeId)) return null
      return historyOf(b, storeId, (await flows()).get(storeId) ?? [])
    }),
    saved("plain-latest", accountId, async () => {
      const b = await base()
      if (b.stores.length === 0) return null
      const f = await flows()
      return latestBoardOf(b, (id) => (id === storeId ? f.get(id)?.at(-1) : f.get(id)?.[0]))
    }),
    list(),
    lineRead,
  ])
  const item = items.find((i) => i.id === ingredientId)
  if (!history || !latest || !item) return null
  return {
    weeks: history.weeks.map((w) => ({ countId: w.countId, label: w.label, by: w.who.by, late: w.who.late, figs: w.items[ingredientId] })).filter((w) => w.figs),
    others: latest.stores
      .filter((s) => s.store.id !== storeId)
      .map((s) => ({ store: s.store, label: s.week?.label ?? null, figs: s.week?.rows.find((r) => r.id === ingredientId)?.figs ?? null })),
    typed: line ? asTyped(line, item) : null,
    trimNote: item.trimNote,
  }
}

/** One line of one inventory, as saved, for reading it as it was typed (`asTyped`). */
function typedLineRow(accountId: string, storeId: string, countId: string, ingredientId: string) {
  return prisma.stockCountLine.findFirst({
    where: { stockCountId: countId, canonicalIngredientId: ingredientId, stockCount: { storeId, store: { accountId } } },
    select: { breakdown: true, nativeQty: true, nativeUnit: true },
  })
}

function asTyped(line: { breakdown: unknown; nativeQty: number | null; nativeUnit: string | null }, item: ListItem): string | null {
  const b = line.breakdown
  if (b && typeof b === "object" && !Array.isArray(b)) {
    // The same box in two places is one box: "2 cases" in the walk-in and "1 case" up front is 3 cases.
    const parts = new Map<string, number>()
    for (const [countItemId, values] of Object.entries(b as Record<string, unknown>)) {
      const layers = item.layersBy.get(countItemId)
      if (!layers || !Array.isArray(values)) continue
      layers.forEach((l, i) => {
        const v = values[i]
        if (typeof v === "number" && Number.isFinite(v) && v > 0) parts.set(l.label, (parts.get(l.label) ?? 0) + v)
      })
    }
    if (parts.size > 0) return typedWords([...parts].map(([label, qty]) => ({ label, qty })), item.use)
  }
  return null
}

export type SheetRow = { id: string; name: string; typed: string; comesTo: string | null; before: string | null; change: string | null }
export type Sheet = { who: WhoDid; rows: SheetRow[] }

/** One finished inventory exactly as typed, beside the one before it. Two reads of lines. */
export async function loadSheet(accountId: string, storeId: string, countId: string): Promise<Sheet | null> {
  const [finished, list] = await Promise.all([loadFinished(accountId), loadList(accountId)])
  const counts = finished.filter((c) => c.storeId === storeId)
  const i = counts.findIndex((c) => c.id === countId)
  if (i < 0) return null
  const prev = counts[i + 1] ?? null
  const lines = await prisma.stockCountLine.findMany({
    where: { stockCountId: { in: prev ? [countId, prev.id] : [countId] }, stockCount: { storeId, store: { accountId }, status: "COMPLETED" } },
    select: { stockCountId: true, canonicalIngredientId: true, qtyInRecipeUnit: true, nativeQty: true, nativeUnit: true, breakdown: true },
  })
  const now = new Map(lines.filter((l) => l.stockCountId === countId).map((l) => [l.canonicalIngredientId, l]))
  const was = new Map(lines.filter((l) => prev && l.stockCountId === prev.id).map((l) => [l.canonicalIngredientId, l]))
  const rows: SheetRow[] = list.flatMap((item) => {
    const l = now.get(item.id)
    if (!l) return []
    const unit = item.pick.ok ? item.pick.unit : null
    const whole = l.nativeUnit !== "partial"
    const q = unit && whole ? inUnit(l.qtyInRecipeUnit, unit) : null
    const p = was.get(item.id)
    const pq = unit && p && p.nativeUnit !== "partial" ? inUnit(p.qtyInRecipeUnit, unit) : null
    const diff = q !== null && pq !== null ? Math.round((q - pq) * 10) / 10 : null
    return [{
      id: item.id,
      name: item.name,
      typed: asTyped(l, item) ?? (q !== null && unit ? qtyWords(q, unit) : "as one figure"),
      comesTo: q !== null && unit ? qtyWords(q, unit) : null,
      before: pq !== null && unit ? qtyWords(pq, unit) : null,
      change: diff === null ? null : diff === 0 ? "same" : `${diff > 0 ? "▲" : "▼"} ${Math.abs(diff).toLocaleString("en-US")}`,
    }]
  })
  return { who: counts[i], rows }
}

/** Past weeks: every inventory week of the store, newest first, the ones with none said so. */
export type PastWeek =
  | {
      kind: "done"
      countId: string
      label: string
      /** The Sunday the week it is filed in ends, as the owner reads it: "Sun Dec 13". */
      weekEnding: string
      who: WhoDid
      tally: Pick<Tally, "missing" | "missingALotDollars">
    }
  | { kind: "none"; label: string }

export async function loadPastWeeks(accountId: string, storeId: string): Promise<PastWeek[] | null> {
  const history = await loadStoreHistory(accountId, storeId)
  if (!history) return null
  if (history.weeks.length === 0) return []
  const oldest = new Date(history.weeks.at(-1)!.who.at)
  const out: PastWeek[] = []
  const used = new Set<string>()
  for (const start of weekStartsBetween(oldest, new Date())) {
    const end = start.getTime() + 7 * DAY_MS
    const w = history.weeks.find((h) => !used.has(h.countId) && countWeekStart(new Date(h.who.at)).getTime() === start.getTime())
    if (w) {
      used.add(w.countId)
      out.push({ kind: "done", countId: w.countId, label: w.label, weekEnding: dayLabel(countWeekOf(new Date(w.who.at)).endDay), who: w.who, tally: { missing: w.tally.missing, missingALotDollars: w.tally.missingALotDollars } })
    } else if (end <= Date.now()) {
      out.push({ kind: "none", label: calendarWeekLabel(start) })
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

export type PlainHomeSections = { cards: SectionData<HomeCards | null>; supplies: SectionData<SupplyRow[]>; week: SectionData<WeekBoard | null> }
export type PlainStoreSections = { head: SectionData<StoreHead | null>; week: SectionData<PlainWeek | null> }

/** A section. `nullIsEmpty`: a null is "no stores"; otherwise a null is handed to the page, which says what is missing. */
const section = <T>(name: string, load: () => Promise<T | null>, nullIsEmpty = true): Promise<SectionData<T | null>> =>
  guardSection(classify(load, { retryAction: name, ...(nullIsEmpty ? { isEmpty: (d: T | null) => d === null, emptyReason: "no_stores" as const } : {}) }), name)

/** Home: the store cards (one all-stores load) and the Do first line (this week's board). */
export function getInventoryPlainHomeSectionPromises({ accountId }: { accountId: string }): StreamedSections<PlainHomeSections> {
  return {
    cards: section("inventory.cards", async () => {
      const board = await saved("plain-latest", accountId, () => loadLatestBoard(accountId))
      return board ? homeCardsOf(board) : null
    }),
    // Not saved with the boards: a flag shows the moment crew write it.
    supplies: guardSection(
      classify(() => loadCrewSupplies(accountId), { retryAction: "inventory.supplies", isEmpty: (d) => d.length === 0, emptyReason: "all_clear" }),
      "inventory.supplies",
    ),
    week: section("inventory.week", () => saved("week", accountId, () => loadWeekBoard(accountId))),
  }
}

/** One store's screen: the head at once, the week's figures streamed under it. */
export function getInventoryStoreSectionPromises(opts: { accountId: string; storeId: string; week: string | null }): StreamedSections<PlainStoreSections> {
  const { accountId, storeId, week } = opts
  return {
    head: section("inventory.store", () => loadStoreHead(accountId, storeId, week)),
    week: section("inventory.store.week", () => saved(`plain-week:${storeId}:${week ?? "latest"}`, accountId, () => loadStoreWeek(accountId, storeId, week)), false),
  }
}
