import { UNCONVERTED_UNIT } from "@/lib/inventory/anchor-line"
import { COUNT_AREAS, areaLabel, layersFor } from "@/lib/counter/count-layers"
import { DEFAULT_COVER_DAYS } from "@/lib/counter/draft-orders"
import { gapVerdict, type GapVerdict } from "@/lib/counter/gap-picture"
import { plainName } from "@/lib/counter/plain-names"
import type { DisplayUnit } from "@/lib/counter/inventory-plain"
import { amountWords, shelfWords } from "@/lib/counter/shown-unit"
import { ALL_STORES, type ShelfState } from "@/lib/counter/shelf-state"
import { countItems, orderFrequency, unitsOf, type OrderRow } from "./count"
import { loadStoreDraft } from "./draft-orders"
import {
  loadStores,
  loadStoresLines,
  pickShelfView,
  switcherOf,
  type ShelfLine,
  type StoreLines,
  type SwitcherData,
} from "./inventory-shelf"
import { classify, guardSection, type StreamedSections } from "./types"
import { shortStoreName } from "@/lib/checks/names"
import { countWeekStart } from "@/lib/inventory/count-week"
import { runningLow, daySay, orderDoubt, rowBox, type FlowBox, type MissingRow } from "@/lib/counter/inventory-home"
import { kitchenBox } from "@/lib/counter/bought-vs-sold"
import { loadLatestFlows, loadOrderBoard } from "./inventory-home"
import { loadOverOrdered } from "./inventory-plain"
import { loadOnTheWay } from "./sent-orders"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * Inventory — one item. Everything the other tabs say about a single line of
 * the count list, in one place: its state and what was typed (the Shelf
 * tab's own line), how long it lasts (the draft order's reading), where it
 * went since the last count (Not accounted for's own row: sold, trim, logged
 * and short), the same item at every store, and how it is ordered.
 *
 * It works nothing out. The line is `loadStoreLines`, the gap row is
 * `loadLatestFlows`, the ordering facts are `orderFrequency` and the draft is
 * `loadStoreDraft`: the page cannot disagree with the tab it was opened from.
 *
 * Tenancy: the item is looked up on the account's own count list, stores are
 * read by `accountId`, and every loader borrowed here filters by it.
 */

const BAR_DAYS = 7

export type ItemStoreBar = {
  id: string
  name: string
  /** The saved count in the item's unit. Null when not counted here, or a box has no size. */
  qty: number | null
  /** "414 lb". Null with `qty`. */
  amount: string | null
  /** The boxes as typed, every stop joined. */
  typed: string | null
  /** The day of the count the number is from: "Mon 7 Dec". */
  day: string | null
  /** That inventory is from before this week's: an older one, beside a store that has this week's. */
  older: boolean
  state: ShelfState
  stateText: string
  /** Why there is no amount: never counted here, or a box with no size. */
  why: "not_counted" | "no_size" | null
  /**
   * "Skip this week's count" is on at this store: counts from the last 7 days
   * are left out, so "not counted" means "on no count the page reads", not never.
   */
  skip: boolean
}

export type ItemOne = {
  store: { id: string; name: string }
  /** The item's lines at this store, one per stop: the Shelf tab's own. */
  lines: ShelfLine[]
  /** The day of the count shown. Null when never counted here. */
  counted: string | null
  /** "Skip this week's count" is on here: the page reads only counts from before the last 7 days. */
  skip: boolean
  /** The saved count in one unit: "414 lb". Null when not counted or a box has no size. */
  amount: string | null
  /** Σ of the lines' dollars. Null when any of them has no value. */
  worth: number | null
  /** "80 lb": expected use a day, from what sold. Null when nothing on the menu uses it. */
  perDay: string | null
  /** What each box holds: "Cases: 27 lb each". */
  sizes: string[]
  /**
   * Not accounted for's row for this item between the store's two latest
   * counts. `verdict` is null when the row can't be worked out (`row.untold`).
   */
  gap: { from: string; to: string; row: MissingRow; verdict: GapVerdict | null } | null
  /**
   * The kitchen box the gap row's shelf amounts are also said in ("1 case"),
   * sized in the row's own unit (lb for an item the recipes use in oz). Null
   * with no gap row or no sized box: the amounts are said in the unit only.
   */
  box: FlowBox
  /** Why there is no gap: the store has one count, or this item was not on both. */
  gapWhy: "one_count" | "not_compared" | null
  /** How it is ordered here, from 8 weeks of invoices. Null with no invoice. */
  ordering: OrderRow | null
  /**
   * Its line on To order, from the same board To order and the home list
   * read (`loadOrderBoard`), so the amounts agree: "15 cases" from Sysco.
   * Null when it is not on the list; `orderWhy` then says why.
   */
  order: { amount: string; vendor: string; out: boolean } | null
  orderWhy: string | null
}

export type ItemView = SwitcherData & {
  /** "all", or the id of the store shown. */
  view: string
  /** Null when the id is not an item on this account's count list. */
  item: { id: string; name: string; fullName: string; hasPhoto: boolean; unit: string; areas: string } | null
  one: ItemOne | null
  /** The same item at every store, in one unit. */
  byStore: ItemStoreBar[]
  /** Every store with a whole count added up. Null when none has one. */
  across: { amount: string; stores: number } | null
  barDays: number
}

export type ItemSections = { item: SectionData<ItemView | null> }

function storeBar(store: { id: string; name: string }, read: StoreLines, ingredientId: string, shown: DisplayUnit, weekStart: Date): ItemStoreBar {
  const lines = read.lines.filter((l) => l.ingredientId === ingredientId)
  const saved = read.latest.get(ingredientId) ?? null
  const partial = saved?.nativeUnit === UNCONVERTED_UNIT
  const qty = saved && !partial ? saved.qtyInRecipeUnit : null
  const typed = lines.map((l) => l.typed).filter(Boolean).join("; ")
  return {
    id: store.id,
    name: store.name,
    qty,
    amount: qty !== null ? amountWords(qty, shown) : null,
    typed: typed || null,
    day: saved ? daySay(saved.countedAt.toISOString()) : null,
    older: saved ? saved.countedAt < weekStart : false,
    state: lines[0]?.state ?? "not_counted",
    stateText: lines[0]?.stateText ?? "Not on an inventory",
    why: !saved ? "not_counted" : partial ? "no_size" : null,
    skip: read.skip,
  }
}

/** Short, about right or more than expected, as the Report says it. Null when the sum can't be done. */
function verdictOf(row: MissingRow): GapVerdict | null {
  if (row.untold || row.expected === null) return null
  return gapVerdict({ should: row.expected, counted: row.found, missing: row.expected - row.found })
}

export function getInventoryItemSectionPromises(opts: {
  accountId: string
  ingredientId: string
  storeId?: string
}): StreamedSections<ItemSections> {
  return {
    item: guardSection(
      classify(async (): Promise<ItemView | null> => {
        const { accountId, ingredientId } = opts
        // Short names, as every other Inventory screen writes them.
        const stores = (await loadStores(accountId)).map((s) => ({ id: s.id, name: shortStoreName(s.name) }))
        const weekStart = countWeekStart(new Date())
        const view = pickShelfView(stores, opts.storeId)
        if (view === null) return null
        // One store's own reads start with the lines, not after them (docs/query-rules.md
        // 4): the gap's orders are then read with the drafts' in one pair, and the page
        // waits for one wave of reads instead of two. Awaited below; for an id that is
        // not on the list they are not used, and a failure there is not reported.
        const own = view === ALL_STORES
          ? null
          : {
              pair: loadLatestFlows(accountId, view),
              ordering: orderFrequency(accountId, view, [ingredientId]),
              board: loadOrderBoard(accountId),
            }
        if (own) for (const p of [own.pair, own.ordering, own.board]) p.catch(() => {})
        const [items, reads] = await Promise.all([
          countItems(accountId),
          loadStoresLines(accountId, stores.map((s) => s.id), DEFAULT_COVER_DAYS),
        ])
        const switcher = switcherOf(stores.map((s, i) => ({ id: s.id, name: s.name, toOrder: reads[i].toOrder })))
        const stops = items.filter((it) => it.canonicalIngredientId === ingredientId && it.canonicalIngredient.recipeUnit)
        if (stops.length === 0) {
          return { ...switcher, view, item: null, one: null, byStore: [], across: null, barDays: BAR_DAYS }
        }
        const ing = stops[0].canonicalIngredient
        const unit = ing.recipeUnit ?? ""
        const { shown, use } = unitsOf(stops)(ingredientId)!
        const areas = COUNT_AREAS.map((a) => a.id).filter((a) => stops.some((s) => s.area === a)).map(areaLabel)
        const byStore = stores.map((s, i) => storeBar(s, reads[i], ingredientId, shown, weekStart))
        const whole = byStore.filter((b) => b.qty !== null)

        let one: ItemOne | null = null
        if (own) {
          const i = stores.findIndex((s) => s.id === view)
          const store = stores[i]
          const lines = reads[i].lines.filter((l) => l.ingredientId === ingredientId)
          const [draft, pair, ordering, board, overBy, wayBy] = await Promise.all([
            loadStoreDraft(accountId, store.id, DEFAULT_COVER_DAYS),
            own.pair,
            own.ordering,
            own.board,
            loadOverOrdered(accountId),
            loadOnTheWay(accountId),
          ])
          const onBoard = board?.stores.find((s) => s.id === store.id) ?? null
          const vendor = onBoard?.vendors.find((v) => v.rows.some((r) => r.id === ingredientId)) ?? null
          const orderRow = vendor?.rows.find((r) => r.id === ingredientId) ?? null
          // To order leaves it off until it runs low: the same rule, from the same read.
          const over = orderRow !== null && !runningLow(orderRow) && (overBy.get(store.id) ?? []).some((o) => o.id === ingredientId)
          const way = wayBy.get(store.id)?.get(ingredientId)
          const order = vendor && orderRow && !over && !way
            ? { amount: orderRow.order, vendor: vendor.vendor, out: orderRow.out === true }
            : null
          const orderWhy = order || !onBoard || !board
            ? null
            : way ? `Not on To order: ordered from ${way.vendor} ${way.sent}, on the way.`
            : over ? "Not on To order: it is tagged Over-ordered, more was left than the last inventory week sold. It comes back when it runs low."
            : orderDoubt(board, onBoard)
              ? onBoard.open ? `Can't tell until ${store.name}'s inventory is finished.` : `Can't tell yet: ${store.name}'s last finished inventory is too old or too short.`
              : onBoard.unsized.includes(plainName(ing.name)) ? "Not on To order: a box on the inventory has no size, so there is no amount to order from."
                : "Not on To order: there is enough until the next order."
          const row = pair?.rows.find((r) => r.ingredientId === ingredientId) ?? null
          const stock = draft.stock.find((r) => r.id === ingredientId) ?? null
          // A stop's boxes, once each by name and size: "Cases: 27 lb each". Two
          // shelves can hold a box of the same name in two sizes; both are said.
          const sizes = new Map<string, string>()
          for (const s of stops) {
            for (const l of layersFor(s.layers, unit)) {
              if (l.per === 1) continue
              // "Cases: 24 bottles"; the box it is said in says what it holds in the recipe's unit.
              const amt = l.per === shown.per ? amountWords(l.per, use) : shelfWords(l.per, shown, use)
              sizes.set(`${l.label}|${l.per}`, l.per > 0 ? `${l.label}: ${amt}` : `${l.label}: no size yet`)
            }
          }
          // The box the first inventory's amount fills, as Bought vs sold picks one (`kitchenBox`), in the row's unit (`rowBox`).
          const kb = row ? kitchenBox(layersFor(stops[0].layers, unit), unit, row.start * shown.per) : null
          one = {
            store,
            lines,
            counted: byStore[i].day,
            skip: reads[i].skip,
            amount: byStore[i].amount,
            worth: lines.length > 0 && lines.every((l) => l.dollars !== null) ? lines.reduce((t, l) => t + (l.dollars ?? 0), 0) : null,
            perDay: stock && lines.some((l) => l.daysLeft !== null) ? stock.perDay : null,
            sizes: [...sizes.values()],
            gap: pair && row ? { from: daySay(pair.fromAt), to: daySay(pair.toAt), row, verdict: verdictOf(row) } : null,
            gapWhy: !pair ? "one_count" : !row ? "not_compared" : null,
            box: rowBox(kb, shown),
            ordering: ordering[0] ?? null,
            order,
            orderWhy,
          }
        }

        return {
          ...switcher,
          view,
          item: { id: ingredientId, name: plainName(ing.name), fullName: ing.name, hasPhoto: ing.photoBlobPathname != null, unit: shown.noun, areas: areas.join(" · ") },
          one,
          byStore,
          across: whole.length
            ? { amount: amountWords(whole.reduce((t, b) => t + (b.qty ?? 0), 0), shown), stores: whole.length }
            : null,
          barDays: BAR_DAYS,
        }
      }, { retryAction: "count.item", isEmpty: (d) => d === null, emptyReason: "no_stores" }),
      "count.item",
    ),
  }
}
