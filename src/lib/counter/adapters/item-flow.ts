import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { anchorLineWhere } from "@/lib/inventory/anchor-line"
import {
  billsOnFile, boughtIn, bucketKey, countDay, daysBetweenCounts, expectedUse, knownBought, knownSold, recipeState,
  type SoldAddOnRow, type SoldItemRow, type UseBook,
} from "@/lib/counter/bought-vs-sold"
import { isTrimMeasured, itemFlow, onHand, THROWN_OUT_REASONS, type ItemFlow, type LoggedEntry, type TrimInfo } from "@/lib/counter/item-flow"
import { packToppingMultiplier } from "@/lib/pack-toppings"
import { loadBills, loadSoldRows, loadUseInputs, type UseInputs } from "./bought-vs-sold"
import { UNCONVERTED_UNIT } from "@/lib/inventory/anchor-line"
import type { FlowWhy, LineState } from "@/lib/counter/inventory-plain"

/**
 * Inventory: each item's flow between two finished inventories of one store —
 * on hand at the first, came in, on hand at the second, sold, trim, logged,
 * and what is left over as short. With no second inventory (an open end,
 * `to` with no `countId`) there is no end, so no used and no short; the rest
 * runs to `to.at`, and on hand now is what the flow says is left. The arithmetic is `counter/item-flow.ts`;
 * this file loads its rows.
 *
 * Came in and sold are Bought vs sold's own figures for the same two counts,
 * read by its own loaders (`adapters/bought-vs-sold.ts`) and its own bill
 * rules (`boughtIn`): checked and waiting bills are came in, a waiting one
 * makes the figure rough, a rejected bill is not, free goods are stock, and
 * a line that will not convert makes came in unknown, never a smaller number. Sold is every order line and
 * add-on in the window through the recipes (`expectedUse`), so an "Add
 * Tomato" and a halal swap reach it.
 *
 * The window: orders from the first count's minute to the second's, on the
 * restaurant's clock (Bought vs sold's stretch, in at the start, out at the
 * end: `[from.at, to.at)`, kept so sold equals Bought vs sold's); bills dated after the first count's day up to the second's (the 4 am
 * turnover, `countDay`); logged adjustments in the same window as the orders,
 * `[from.at, to.at)`, so a loss logged at the second count's minute belongs to
 * the next stretch, as an order there would.
 *
 * THE MARKS ARE WHERE THE STRETCH IS CUT, NOT WHICH WEEK A COUNT IS IN. A
 * late count (counted Monday or Tuesday morning for the week that was never
 * counted, `countTargetWeek` in `count-week.ts`), or one moved to another
 * week, carries a filing stamp as `countedAt` (one minute before its week's
 * end). Cut there, the orders between the turnover and the real count would
 * fall in the next stretch while the shelf already shows them gone: a false
 * "missing a lot" in its week and too much on hand after it. So every caller
 * hands in the count's flow mark (`flowMarks` in `count-week.ts`, the one
 * function that owns it): when it was really done (the last line saved) for
 * a filed stamp, unless that would put two marks out of order, and
 * `countedAt` for every other count. `countedAt` still decides which week a
 * count belongs to and how it is labelled; the quantities are as counted.
 * Inventory made plain and the weekly email pass `PlainCount.flowAt`; Bought
 * vs sold, the draft order and Not accounted for pass the same function's
 * mark for their counts.
 *
 * Enough for: per item, the dish that used the most of it in the window and
 * how many of that dish the short would have made. It is read off the same
 * order rows as sold, one row at a time through `expectedUse`, so the pack
 * rule, removals and the halal swap count the same way; no extra read.
 *
 * Moves between stores (`StockTransfer`, 2026-12-17): stock carried out of
 * the store in the window is `movedOut`, carried in `movedIn`, both through
 * `itemFlow` (the one owner of short), in the same `[from.at, to.at)` window
 * as the orders. Read once per request for the whole account from the same
 * start the bills use (`loadAccountMoves`, `cache()`d), and sliced here by
 * store and stretch: a page that reads every store's flow pays for one read.
 *
 * Eleven reads, none per item, all started together; the bills wait only for the
 * item list, which says which ingredients to read them for (docs/query-rules.md).
 * The five account-wide ones (the list, recipes and links in `loadUseInputs`,
 * and the trims) are `cache()`d, so a page that reads every store's flow, or
 * Bought vs sold beside it, pays for them once. A caller that has the store's
 * count lines and adjustments already (draft orders) hands them in (`known`),
 * and those two are not read again.
 *
 * Tenancy: every read carries `accountId` — the count list, recipes and bills
 * directly or through the invoice, links, count lines and adjustments through
 * `store: { accountId }`, orders joined to the account's own `"Store"`, moves
 * through both `fromStore: { accountId }` and `toStore: { accountId }`.
 */

export type LoadedItemFlow = ItemFlow & {
  /** On hand at the first count, the whole line, in the recipe unit. Null when it was not counted whole. */
  start: number | null
  /** Checked and not-yet-checked bills in the window. Null when it is not known. */
  cameIn: number | null
  /** Came in rests on at least one bill not checked yet: a "Rough figure". False when came in is not known. */
  rough: boolean
  /** On hand at the second count. Null with an open end. */
  end: number | null
  /** start + came in − sold − trim − thrown out − other logged (`onHand`). Null when any is not known. */
  onHandNow: number | null
  /**
   * The dish that used the most of this item in the window, its amount per
   * one sold as bought (the recipe amount ÷ the trim factor once trim is
   * measured, so trim is in it), and how many of that dish the short is.
   * Null unless short is above zero and some dish used the item.
   */
  enough: Enough | null
  /** How far size alone can swing the trim, as a share (0.1 is ±10%). Null until measured with a spread. */
  spread: number | null
  /** How the trim was measured, in the owner's words. Null when nobody wrote it down. */
  trimNote: string | null
  /** Thrown-out entries logged against it in the window (`THROWN_OUT_REASONS`). */
  thrownEntries: number
  /**
   * Only when `rateFrom` was asked for: sold and trim over [rateFrom or from,
   * whichever is earlier, to.at), and that span in days (at least one).
   * Sold null when it is not known.
   */
  rate?: { sold: number | null; trim: number; days: number }
}

export type Enough = { dish: string; per: number; n: number }

/** A finished inventory. */
type Mark = { countId: string; at: Date }
/** Now, or any time with no inventory taken. */
type OpenMark = { at: Date }

const DAY_MS = 86_400_000
/** Bills are read at least this far before the first count: an older bill says bills for the item reach us (`billsOnFile`). */
const BILLS_BEFORE_DAYS = 56

/** An item whose trim was never read: the default factor, not measured. */
const NO_TRIM: TrimInfo = { factor: 1, measuredAt: null, spread: null, note: null }

/**
 * Each item on the count list's flow from `from` to `to`, keyed by ingredient id.
 *
 * `rateFrom`: also give each item `rate`, sold and trim from this instant (or
 * `from`, if earlier) to `to`. The orders are the same one read with one more
 * mark, so a use rate over a longer span than the flow costs no query.
 */
export async function loadItemFlows(opts: {
  accountId: string
  storeId: string
  from: Mark
  to: Mark | OpenMark
  rateFrom?: OpenMark
  /**
   * The store's rows its caller already read this request, so they are not
   * read again: every line of its finished inventories (`anchorLineWhere`)
   * and every logged adjustment, the store already checked against the
   * account. Draft orders passes `loadStoreRows`' own. Absent: read here.
   */
  known?: Promise<{
    countLines: ReadonlyArray<{ stockCountId: string; canonicalIngredientId: string; qtyInRecipeUnit: number }>
    adjustments: ReadonlyArray<{ canonicalIngredientId: string; reason: LoggedEntry["reason"]; qty: number; occurredAt: Date }>
  }>
}): Promise<Map<string, LoadedItemFlow>> {
  const { accountId, storeId, from, to, rateFrom, known } = opts
  // With a rate reaching back past `from`, orders are read in two stretches:
  // seg 0 before the first count, seg 1 the flow's own.
  const before = rateFrom !== undefined && rateFrom.at < from.at
  const flowSeg = before ? 1 : 0
  const toCountId = "countId" in to ? to.countId : null
  // The bill days: after the first count's day, up to the second's.
  const inDay = daysBetweenCounts(from.at, to.at)
  const lastDay = countDay(to.at)

  const useRead = loadUseInputs(accountId)
  const billsRead = useRead.then((u) => loadAccountBills(accountId, billsSince(from.at), u))
  const [use, bills, sold, lines, adjustments, trims, allMoves] = await Promise.all([
    useRead,
    billsRead,
    loadSoldRows({ accountId, storeIds: [storeId], marks: before ? [rateFrom.at, from.at, to.at] : [from.at, to.at] }),
    known
      // The same rows the query below reads, picked out of the store's own.
      ? known.then((k) => k.countLines.filter((l) => l.stockCountId === from.countId || (toCountId !== null && l.stockCountId === toCountId)))
      : prisma.stockCountLine.findMany({
          where: {
            stockCountId: { in: toCountId ? [from.countId, toCountId] : [from.countId] },
            stockCount: { storeId, status: "COMPLETED", store: { accountId } },
            ...anchorLineWhere,
          },
          select: { stockCountId: true, canonicalIngredientId: true, qtyInRecipeUnit: true },
        }),
    known
      ? known.then((k) => k.adjustments.filter((a) => a.occurredAt >= from.at && a.occurredAt < to.at))
      : prisma.inventoryAdjustment.findMany({
          where: { storeId, store: { accountId }, occurredAt: { gte: from.at, lt: to.at } },
          select: { canonicalIngredientId: true, reason: true, qty: true },
        }),
    loadTrims(accountId),
    loadAccountMoves(accountId, billsSince(from.at)),
  ])
  const moved = movesIn(allMoves, storeId, from.at, to.at)

  const { items, book } = use
  const orders = { items: sold.items, addOns: sold.addOns, book, itemRecipe: use.itemRecipe, addOnRecipe: use.addOnRecipe }
  const expected = expectedUse(orders)
  // The flow's stretch: the first count to the second (or now).
  const soldUse = expected.use.get(bucketKey(storeId, flowSeg))
  const soldBefore = before ? expected.use.get(bucketKey(storeId, 0)) : undefined
  const rateDays = rateFrom ? Math.max(1, (to.at.getTime() - (before ? rateFrom.at : from.at).getTime()) / DAY_MS) : 0
  // "Enough for" is about the flow's own stretch only.
  const dishes = dishUses({
    ...orders,
    items: sold.items.filter((r) => r.seg === flowSeg),
    addOns: sold.addOns.filter((r) => r.seg === flowSeg),
  })
  const onFile = billsOnFile(bills, from.at, lastDay)

  const start = new Map<string, number>()
  const end = new Map<string, number>()
  for (const l of lines) {
    if (l.stockCountId === from.countId) start.set(l.canonicalIngredientId, l.qtyInRecipeUnit)
    if (toCountId && l.stockCountId === toCountId) end.set(l.canonicalIngredientId, l.qtyInRecipeUnit)
  }
  const logged = new Map<string, LoggedEntry[]>()
  for (const a of adjustments) {
    const list = logged.get(a.canonicalIngredientId) ?? []
    list.push({ reason: a.reason, qty: a.qty })
    logged.set(a.canonicalIngredientId, list)
  }
  const trimOf = new Map<string, TrimInfo>(
    trims.map((t) => [t.id, { factor: t.yieldFactor, measuredAt: t.yieldMeasuredAt, spread: t.yieldSpread, note: t.yieldNote }]),
  )

  const out = new Map<string, LoadedItemFlow>()
  for (const item of items) {
    const id = item.ingredientId
    const b = boughtIn(bills, storeId, id, inDay)
    const flow = {
      start: start.get(id) ?? null,
      cameIn: knownBought({ onFile: onFile.has(`${storeId}|${id}`), qty: b.qty, unreadable: b.unreadable }),
      end: end.get(id) ?? null,
    }
    const rough = flow.cameIn !== null && b.waitingBills.size > 0
    const trim = trimOf.get(id) ?? NO_TRIM
    const state = recipeState(id, book.reached, book.unconverted)
    const input = {
      ...flow,
      sold: knownSold(soldUse?.get(id) ?? 0, state),
      trim,
      logged: logged.get(id) ?? [],
      cost: item.cost,
      movedIn: moved.get(id)?.movedIn ?? 0,
      movedOut: moved.get(id)?.movedOut ?? 0,
    }
    const f = itemFlow(input)
    const rateSold = rateFrom ? knownSold((soldUse?.get(id) ?? 0) + (soldBefore?.get(id) ?? 0), state) : null
    // The rate's trim by the same rule as the flow's (`itemFlow`), on the rate's sold.
    const rateTrim = rateFrom ? itemFlow({ start: null, cameIn: null, end: null, sold: rateSold, trim, logged: [], cost: null }).trim : null
    out.set(id, {
      ...f,
      ...flow,
      rough,
      onHandNow: onHand(input),
      enough: enoughFor(f.short, dishes.get(id), trim),
      spread: trim.spread,
      trimNote: trim.note,
      thrownEntries: input.logged.filter((e) => THROWN_OUT_REASONS.has(e.reason)).length,
      ...(rateFrom
        ? { rate: { sold: rateSold, trim: rateTrim?.state === "measured" ? (rateTrim.qty ?? 0) : 0, days: rateDays } }
        : {}),
    })
  }
  return out
}

/** One item's flow over one week of a store, with why any figure is unknown (`FlowWhy`). */
export type WeekItemFlow = ItemFlow & {
  start: number | null
  cameIn: number | null
  end: number | null
  rough: boolean
  why: FlowWhy
  /** Every move of this item in or out of the store in the week, oldest first. */
  moves: StoreMove[]
}

/** A move as one store sees it: out to another store, or in from one. Qty in recipe units. */
export type StoreMove = {
  id: string
  dir: "out" | "in"
  /** The store at the other end. */
  otherStoreId: string
  qty: number
  /** What was typed, as stored (`{ countItemId, parts }`). */
  entered: unknown
  occurredAt: Date
  /** When it was put in the app. */
  saidAt: Date
  by: string | null
  source: string
}

/** A move between two of the account's stores, as read. */
export type MoveRow = {
  id: string
  fromStoreId: string
  toStoreId: string
  canonicalIngredientId: string
  qty: number
  entered: unknown
  occurredAt: Date
  createdAt: Date
  source: string
  createdByUser: { name: string | null } | null
}

/**
 * Each listed item's flow over several weeks of several stores at once, for
 * Inventory made plain. A store's weeks are the stretches between its finished
 * inventories in `marks` (oldest first): week `i` runs from `marks[i]` to
 * `marks[i + 1]`. Every figure is `loadItemFlows`' own, by the same rules and
 * through the same `itemFlow`; what differs is the reading:
 *
 *  - ONE read of each kind for every store and week asked (docs/query-rules.md
 *    1 to 4): the bills once from the oldest week's start (`loadAccountBills`,
 *    shared with every other flow of the render), each store's orders once
 *    over all its weeks, bucketed by its marks (`loadSoldRows`; the stores'
 *    reads go as one pair inside a render, `readSold`), every inventory line
 *    of every mark in one query, the logged adjustments in one. The list,
 *    recipes and trims are the `cache()`d account-wide reads.
 *  - Lines are read whole or not (no `anchorLineWhere`), so a line entered
 *    with a box of no size says so (`why.start`/`why.end` "unsized") instead
 *    of looking like an item left off.
 *  - No "enough for" and no use rate: nothing here shows them.
 *
 *  - Moves between stores once for the account (`loadAccountMoves`), sliced
 *    by store and week like the adjustments.
 *
 * Tenancy: the lines through `stockCount.store.accountId`, adjustments through
 * `store: { accountId }`, orders joined to the account's own `"Store"`, bills
 * by `invoice.accountId`, moves through both stores' `accountId`. A store id
 * or mark from another account reads nothing.
 */
export async function loadFlowWeeks(opts: FlowAsks): Promise<Map<string, Array<Map<string, WeekItemFlow>>>> {
  return (await loadFlowRead(opts)).flows
}

type FlowAsks = {
  accountId: string
  asks: ReadonlyArray<{ storeId: string; marks: ReadonlyArray<Mark> }>
}

/**
 * `loadFlowWeeks`, and the account's moves it read on the way (every move from
 * the bills' start on, with no end), for a caller that also shows the moves
 * after a store's last inventory (`movesIn` from its last mark): no second
 * read for them.
 */
export async function loadFlowRead(opts: FlowAsks): Promise<{ flows: Map<string, Array<Map<string, WeekItemFlow>>>; moves: MoveRow[] }> {
  const { accountId } = opts
  const asks = opts.asks.filter((a) => a.marks.length >= 2)
  const out = new Map<string, Array<Map<string, WeekItemFlow>>>()
  if (asks.length === 0) return { flows: out, moves: [] }
  const first = new Date(Math.min(...asks.map((a) => a.marks[0].at.getTime())))
  const last = new Date(Math.max(...asks.map((a) => a.marks[a.marks.length - 1].at.getTime())))
  const storeIds = [...new Set(asks.map((a) => a.storeId))]
  const countIds = [...new Set(asks.flatMap((a) => a.marks.map((m) => m.countId)))]

  const useRead = loadUseInputs(accountId)
  const billsRead = useRead.then((u) => loadAccountBills(accountId, billsSince(first), u))
  const [use, bills, solds, lines, adjustments, trims, allMoves] = await Promise.all([
    useRead,
    billsRead,
    Promise.all(asks.map((a) => loadSoldRows({ accountId, storeIds: [a.storeId], marks: a.marks.map((m) => m.at) }))),
    prisma.stockCountLine.findMany({
      where: { stockCountId: { in: countIds }, stockCount: { storeId: { in: storeIds }, status: "COMPLETED", store: { accountId } } },
      select: { stockCountId: true, canonicalIngredientId: true, qtyInRecipeUnit: true, nativeUnit: true },
    }),
    prisma.inventoryAdjustment.findMany({
      where: { storeId: { in: storeIds }, store: { accountId }, occurredAt: { gte: first, lt: last } },
      select: { storeId: true, canonicalIngredientId: true, reason: true, qty: true, occurredAt: true },
    }),
    loadTrims(accountId),
    loadAccountMoves(accountId, billsSince(first)),
  ])

  const { items, book } = use
  const trimOf = new Map<string, TrimInfo>(
    trims.map((t) => [t.id, { factor: t.yieldFactor, measuredAt: t.yieldMeasuredAt, spread: t.yieldSpread, note: t.yieldNote }]),
  )
  // countId -> ingredient -> the line, whole or not.
  const byCount = new Map<string, Map<string, { qty: number; whole: boolean }>>()
  for (const l of lines) {
    let m = byCount.get(l.stockCountId)
    if (!m) byCount.set(l.stockCountId, (m = new Map()))
    m.set(l.canonicalIngredientId, { qty: l.qtyInRecipeUnit, whole: l.nativeUnit !== UNCONVERTED_UNIT })
  }
  const shelf = (countId: string, id: string): { qty: number | null; state: LineState } => {
    const line = byCount.get(countId)?.get(id)
    if (!line) return { qty: null, state: "missing" }
    return line.whole ? { qty: line.qty, state: "entered" } : { qty: null, state: "unsized" }
  }

  asks.forEach((ask, k) => {
    const sold = solds[k]
    const expected = expectedUse({ items: sold.items, addOns: sold.addOns, book, itemRecipe: use.itemRecipe, addOnRecipe: use.addOnRecipe })
    const weeks: Array<Map<string, WeekItemFlow>> = []
    for (let i = 0; i + 1 < ask.marks.length; i++) {
      const from = ask.marks[i]
      const to = ask.marks[i + 1]
      const inDay = daysBetweenCounts(from.at, to.at)
      const onFile = billsOnFile(bills, from.at, countDay(to.at))
      const soldUse = expected.use.get(bucketKey(ask.storeId, i))
      const logged = new Map<string, LoggedEntry[]>()
      for (const a of adjustments) {
        if (a.storeId !== ask.storeId || a.occurredAt < from.at || a.occurredAt >= to.at) continue
        const list = logged.get(a.canonicalIngredientId) ?? []
        list.push({ reason: a.reason, qty: a.qty })
        logged.set(a.canonicalIngredientId, list)
      }
      const moved = movesIn(allMoves, ask.storeId, from.at, to.at)
      const week = new Map<string, WeekItemFlow>()
      for (const item of items) {
        const id = item.ingredientId
        const b = boughtIn(bills, ask.storeId, id, inDay)
        const has = onFile.has(`${ask.storeId}|${id}`)
        const start = shelf(from.countId, id)
        const end = shelf(to.countId, id)
        const state = recipeState(id, book.reached, book.unconverted)
        const cameIn = knownBought({ onFile: has, qty: b.qty, unreadable: b.unreadable })
        const flow = itemFlow({
          start: start.qty,
          cameIn,
          end: end.qty,
          sold: knownSold(soldUse?.get(id) ?? 0, state),
          trim: trimOf.get(id) ?? NO_TRIM,
          logged: logged.get(id) ?? [],
          cost: item.cost,
          movedIn: moved.get(id)?.movedIn ?? 0,
          movedOut: moved.get(id)?.movedOut ?? 0,
        })
        week.set(id, {
          ...flow,
          start: start.qty,
          cameIn,
          end: end.qty,
          rough: cameIn !== null && b.waitingBills.size > 0,
          why: {
            start: start.state,
            end: end.state,
            bills: b.unreadable.length > 0 ? "unreadable" : has ? "ok" : "none",
            unreadable: b.unreadable,
            recipe: state,
            unsizedBox: null,
          },
          moves: moved.get(id)?.list ?? [],
        })
      }
      weeks.push(week)
    }
    out.set(ask.storeId, weeks)
  })
  return { flows: out, moves: allMoves }
}

/**
 * Where a flow from `from` starts reading bills: `BILLS_BEFORE_DAYS` before
 * it, floored to the first of that month (UTC), so the stores of one page,
 * whose inventories are days apart, ask for the same span and share one read.
 */
function billsSince(from: Date): number {
  const d = new Date(from.getTime() - (BILLS_BEFORE_DAYS + 1) * DAY_MS)
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)
}

/**
 * The account's bills for the list's items from `sinceMs` on, every store,
 * no end: once per request for each start (`billsSince`), however many
 * stores' flows read them. Each flow keeps only its own store and days
 * (`boughtIn`, `billsOnFile`), so bills outside its window are never counted.
 * `use` is `loadUseInputs`' own result, the same object all request long.
 */
const loadAccountBills = cache((accountId: string, sinceMs: number, use: Pick<UseInputs, "items" | "packs" | "boughtAs">) =>
  loadBills({ accountId, items: use.items, packs: use.packs, boughtAs: use.boughtAs, from: new Date(sinceMs), to: null }),
)

/**
 * The account's moves between stores from `sinceMs` on, oldest first: once per
 * request for each start (`billsSince`), however many stores' flows slice it.
 * Both ends must be the account's own stores.
 */
export const loadAccountMoves = cache((accountId: string, sinceMs: number): Promise<MoveRow[]> =>
  prisma.stockTransfer.findMany({
    where: { occurredAt: { gte: new Date(sinceMs) }, fromStore: { accountId }, toStore: { accountId } },
    orderBy: { occurredAt: "asc" },
    select: {
      id: true, fromStoreId: true, toStoreId: true, canonicalIngredientId: true, qty: true, entered: true, occurredAt: true, createdAt: true, source: true,
      createdByUser: { select: { name: true } },
    },
  }),
)

/**
 * One store's moves in `[from, to)` (the window the orders and logged losses
 * use, so a move at the closing inventory's minute belongs to the next week),
 * by ingredient: the totals `itemFlow` takes and the moves themselves. Pure.
 */
export function movesIn(
  rows: ReadonlyArray<MoveRow>,
  storeId: string,
  from: Date,
  to: Date,
): Map<string, { movedIn: number; movedOut: number; list: StoreMove[] }> {
  const out = new Map<string, { movedIn: number; movedOut: number; list: StoreMove[] }>()
  for (const r of rows) {
    if (r.occurredAt < from || r.occurredAt >= to) continue
    const dir = r.fromStoreId === storeId ? "out" : r.toStoreId === storeId ? "in" : null
    if (!dir || r.fromStoreId === r.toStoreId || !(r.qty > 0)) continue
    let got = out.get(r.canonicalIngredientId)
    if (!got) out.set(r.canonicalIngredientId, (got = { movedIn: 0, movedOut: 0, list: [] }))
    if (dir === "out") got.movedOut += r.qty
    else got.movedIn += r.qty
    got.list.push({
      id: r.id,
      dir,
      otherStoreId: dir === "out" ? r.toStoreId : r.fromStoreId,
      qty: r.qty,
      entered: r.entered,
      occurredAt: r.occurredAt,
      saidAt: r.createdAt,
      by: r.createdByUser?.name?.trim() || null,
      source: r.source,
    })
  }
  return out
}

/** Every listed item's trim factor and how it was measured: account-wide, once per request. */
const loadTrims = cache((accountId: string) =>
  prisma.canonicalIngredient.findMany({
    where: { accountId, countItems: { some: { accountId, active: true } } },
    select: { id: true, yieldFactor: true, yieldMeasuredAt: true, yieldSpread: true, yieldNote: true },
  }),
)

/** One dish's use of one item: by recipe, named by the menu name rung most. */
type DishTally = { names: Map<string, number>; used: number; per: number | null }

/**
 * Item id → dish → what that dish used of it in the window. An order line is
 * its item's recipe; an add-on that adds is its own recipe (after the pack
 * rule); a removal or a halal swap belongs to the item it was rung on, so the
 * halal beef a swap moves counts toward that dish. `per` is the amount one
 * sale (one use) puts on the plate, in the recipe unit.
 */
function dishUses(orders: {
  items: ReadonlyArray<SoldItemRow>
  addOns: ReadonlyArray<SoldAddOnRow>
  book: UseBook
  itemRecipe: (storeId: string, name: string) => string | undefined
  addOnRecipe: (storeId: string, skuId: string) => string | undefined
}): Map<string, Map<string, DishTally>> {
  const out = new Map<string, Map<string, DishTally>>()
  const add = (rows: Pick<Parameters<typeof expectedUse>[0], "items" | "addOns">, key: string, name: string, times: number) => {
    // The one row through the same rules as sold: cancelled, unlinked and
    // nothing-to-swap rows use nothing here either.
    const one = expectedUse({ ...orders, ...rows })
    for (const use of one.use.values()) {
      for (const [id, q] of use) {
        let dishes = out.get(id)
        if (!dishes) out.set(id, (dishes = new Map()))
        let t = dishes.get(key)
        if (!t) dishes.set(key, (t = { names: new Map(), used: 0, per: null }))
        t.used += q
        t.names.set(name, (t.names.get(name) ?? 0) + times)
        if (q > 0 && times > 0) t.per = q / times
      }
    }
  }
  for (const row of orders.items) {
    const recipe = orders.itemRecipe(row.storeId, row.name)
    if (recipe) add({ items: [row], addOns: [] }, `item:${recipe}`, row.name, row.qty)
  }
  for (const row of orders.addOns) {
    const recipe = row.skuId ? orders.addOnRecipe(row.storeId, row.skuId) : undefined
    if (!recipe) continue
    const uses = row.uses * packToppingMultiplier(row.parentName, row.name, row.subHeader)
    if (orders.book.modifier(recipe).kind === "add") {
      add({ items: [], addOns: [row] }, `addon:${recipe}`, row.name, uses)
      continue
    }
    const parent = orders.itemRecipe(row.storeId, row.parentName)
    if (parent) add({ items: [], addOns: [row] }, `item:${parent}`, row.parentName, uses)
  }
  return out
}

/** How many of the dish that used the most of the item the short would have made. */
function enoughFor(short: number | null, dishes: Map<string, DishTally> | undefined, trim: TrimInfo): Enough | null {
  if (short === null || !(short > 0) || !dishes) return null
  let top: DishTally | null = null
  for (const t of dishes.values()) {
    if (t.used > 0 && t.per !== null && t.per > 0 && (top === null || t.used > top.used)) top = t
  }
  if (!top || top.per === null) return null
  // As bought: a measured trim means each plate took more off the shelf than it holds.
  const per = isTrimMeasured(trim) ? top.per / trim.factor : top.per
  let dish = ""
  let most = -Infinity
  for (const [name, w] of top.names) if (w > most) [dish, most] = [name, w]
  const n = Math.round(short / per)
  // Under half a plate is not "enough for about 0".
  return n >= 1 ? { dish, per, n } : null
}
