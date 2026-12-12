import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { cached } from "@/lib/cache/cached"
import { INVENTORY_TTL, inventoryVersion, savedBoardKey } from "@/lib/cache/closed-range"
import { getAccountStores } from "@/lib/account-stores"
import { checkLink } from "@/lib/checks/crew"
import { shortStoreName } from "@/lib/checks/names"
import { countLink } from "@/lib/checks/text"
import { addDays, weekdayOf } from "@/lib/checks/time"
import { STALE_OPEN_DAYS } from "@/lib/inventory/count-core"
import { countDay, countWeekStart } from "@/lib/inventory/count-week"
import { rowSales } from "@/lib/pnl"
import { plainName } from "@/lib/counter/plain-names"
import { DEFAULT_COVER_DAYS } from "@/lib/counter/draft-orders"
import { LAST_4_WEEKS } from "@/lib/counter/bought-vs-sold-words"
import { daySay, orderDoubt, pairTotals, rowScale, trimApplies, type MissingBoard, type MissingRow, type OrderBoard, type WasteBoard, type WeekBoard, type WeekStore } from "@/lib/counter/inventory-home"
import { gapCantTell } from "@/lib/counter/gap-picture"
import { loadBoughtVsSold, viewOf, type BvsView } from "./bought-vs-sold"
import { countItems, latestTwoCounts, loadStoreWaste, wasteItemsOf } from "./count"
import { loadItemFlows, type LoadedItemFlow } from "./item-flow"
import { loadStoreDraft, type DraftVendor, type StoreDraft } from "./draft-orders"
import { UNCONVERTED_UNIT } from "@/lib/inventory/anchor-line"
import { loadStoreRows } from "@/lib/inventory/store-inventory-context"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { classify, guardSection, type StreamedSections } from "./types"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * Inventory home and the five screens it opens (owner-approved 2026-12-07).
 *
 * This file loads nothing the old five tabs did not: every figure is one of
 * their loaders, read for all the stores at once and sliced on the page
 * (docs/query-rules.md 1 and 2). A store picked in the bar is a filter over
 * what is already loaded, so switching store runs no new figure.
 *
 *  - This week:         `loadWeekBoard`, below. The only new reads here: the
 *                       open and the recent finished inventories, two queries.
 *  - To order:          `loadStoreDraft`, the order draft, per store.
 *  - Bought vs sold:    `loadBoughtVsSold` + `viewOf`, the last four weeks.
 *  - Not accounted for: `loadLatestFlows`, each item's flow (`loadItemFlows`,
 *                       Bought vs sold's own figures) between each store's
 *                       last two inventories.
 *  - Waste:             `loadStoreWaste`, the last seven days, plus one
 *                       `findFirst` that says whether anything was ever logged.
 *
 * Each loader is wrapped in React `cache()`, so the home screen and a screen
 * it opens build a figure from the same call, and a page that shows two of
 * them (To order reads the week too) pays for each once.
 *
 * Tenancy: every function takes `accountId` and every read carries it:
 * stores and the list directly, inventories and the waste log through
 * `store: { accountId }`, sales by the account's own store ids and
 * `store: { accountId }`.
 */

const DAY_MS = 86_400_000
/** Finished inventories are read this far back: enough to find each store's last one. */
const FINISHED_BACK_DAYS = 120

type Shop = { id: string; name: string; checkCode: string | null }

const loadShops = cache(async (accountId: string): Promise<Shop[]> =>
  (await getAccountStores(accountId)).map((s) => ({ id: s.id, name: shortStoreName(s.name), checkCode: s.checkCode })),
)

/** The inventory list, once per request. */
const loadList = cache((accountId: string) => countItems(accountId))

/** Ingredients on the list that can be entered (the walk leaves out one with no unit). */
const listIds = (items: Awaited<ReturnType<typeof countItems>>) =>
  new Set(items.filter((i) => i.canonicalIngredient.recipeUnit).map((i) => i.canonicalIngredientId))

/**
 * The open and the recent finished inventories at every store, once per
 * request: This week reads who stands where, To order reads which items the
 * inventory it drafts from holds with a box of no size.
 */
const loadInventories = (accountId: string, nowMs?: number) => inventoriesAt(accountId, nowMs ?? null)

/*
 * Always two arguments: React's `cache` keys on how many were passed, so the
 * week board's `loadInventories(accountId, undefined)` and the order board's
 * `loadInventories(accountId)` were two entries and two pairs of reads of the
 * same rows in one render.
 */
const inventoriesAt = cache(async (accountId: string, nowMs: number | null) => {
  const now = nowMs === null ? new Date() : new Date(nowMs)
  const [open, finished] = await Promise.all([
    prisma.stockCount.findMany({
      where: { store: { accountId }, status: "IN_PROGRESS", startedAt: { gte: new Date(now.getTime() - STALE_OPEN_DAYS * DAY_MS) } },
      orderBy: { startedAt: "desc" },
      select: { storeId: true, startedAt: true, lines: { select: { canonicalIngredientId: true, createdAt: true } } },
    }),
    prisma.stockCount.findMany({
      where: { store: { accountId }, status: "COMPLETED", countedAt: { gte: new Date(now.getTime() - FINISHED_BACK_DAYS * DAY_MS), lte: now } },
      orderBy: { countedAt: "desc" },
      select: {
        storeId: true,
        countedAt: true,
        countedByCrewMember: { select: { firstName: true, lastName: true } },
        countedByUser: { select: { name: true } },
        lines: { select: { canonicalIngredientId: true, nativeUnit: true } },
      },
    }),
  ])
  return { open, finished }
})

/** Who and where this week's inventory stands at every store. Four reads, together. */
export const loadWeekBoard = cache(async (accountId: string, nowMs?: number): Promise<WeekBoard | null> => {
  const now = nowMs === undefined ? new Date() : new Date(nowMs)
  const weekStart = countWeekStart(now)
  const [shops, items, { open, finished }] = await Promise.all([
    loadShops(accountId),
    loadList(accountId),
    loadInventories(accountId, nowMs),
  ])
  if (shops.length === 0) return null
  const ids = listIds(items)
  const on = (lines: ReadonlyArray<{ canonicalIngredientId: string }>) => new Set(lines.map((l) => l.canonicalIngredientId).filter((id) => ids.has(id))).size
  const today = countDay(now)

  const stores: WeekStore[] = shops.map((shop) => {
    const mine = finished.filter((c) => c.storeId === shop.id)
    const done = mine.find((c) => c.countedAt >= weekStart) ?? null
    const before = mine.find((c) => weekStart > c.countedAt) ?? null
    const started = done ? null : (open.find((c) => c.storeId === shop.id) ?? null)
    const crew = done?.countedByCrewMember
    const saved = started ? Math.max(started.startedAt.getTime(), ...started.lines.map((l) => l.createdAt.getTime())) : null
    return {
      id: shop.id,
      name: shop.name,
      state: done ? "finished" : started ? "open" : "none",
      entered: done ? on(done.lines) : started ? on(started.lines) : 0,
      at: done ? done.countedAt.toISOString() : saved !== null ? new Date(saved).toISOString() : null,
      by: done ? (crew ? [crew.firstName, crew.lastName].filter(Boolean).join(" ") : (done.countedByUser?.name ?? null)) : null,
      last: before ? { at: before.countedAt.toISOString(), entered: on(before.lines) } : null,
      crewLink: shop.checkCode ? countLink(checkLink(shop.checkCode)) : null,
    }
  })
  return { list: ids.size, today, todaySay: daySay(now.toISOString()), weekday: (weekdayOf(today) + 6) % 7, stores }
})

/** Every store's order draft, at the default "until the next order". */
export const loadOrderBoard = cache(async (accountId: string): Promise<OrderBoard | null> => {
  const shops = await loadShops(accountId)
  if (shops.length === 0) return null
  // The drafts start with the stores, not after the week board's reads: they
  // need neither, and each store's newest counts and orders are then asked
  // for alongside Not accounted for's, and read with them in one query each.
  const [week, items, { finished }, drafts] = await Promise.all([
    loadWeekBoard(accountId),
    loadList(accountId),
    loadInventories(accountId),
    // One draft per store, started together. The draft is a store's own walk of
    // its inventory, invoices and sales: there is no all-stores form of it.
    Promise.all(shops.map((s) => loadStoreDraft(accountId, s.id, DEFAULT_COVER_DAYS))),
  ])
  if (!week) return null
  // The draft walks every ingredient a recipe uses. What is said about the
  // inventory is about its list, so only the list's own items are named.
  const onList = listIds(items)
  const nameOf = new Map(items.map((i) => [i.canonicalIngredientId, plainName(i.canonicalIngredient.name)]))
  const listedNames = new Set([...onList].map((id) => nameOf.get(id)))
  return {
    list: week.list,
    today: week.today,
    stores: shops.map((s, i) => {
      const d = drafts[i]
      const w = week.stores.find((x) => x.id === s.id)
      // The draft reads the newest finished inventory: this week's when it is in, else the one before.
      const from = w?.state === "finished" && w.at ? { at: w.at, entered: w.entered } : (w?.last ?? null)
      const fromLines = from ? (finished.find((c) => c.storeId === s.id && c.countedAt.toISOString() === from.at)?.lines ?? []) : []
      // Entered on that inventory, but with a box of no size: it holds no amount the draft can start from.
      const unsizedIds = new Set(fromLines.filter((l) => l.nativeUnit === UNCONVERTED_UNIT).map((l) => l.canonicalIngredientId))
      const missing = d.notCountedIds.filter((id) => onList.has(id))
      const trusted = !orderDoubt({ list: week.list, today: week.today }, { from })
      // A trusted store's list carries the items that work out below zero, as out now: its inventory is
      // this week's and whole, so the shelf is empty or nearly. Anyone else's says so in its warning instead.
      const out = trusted ? d.outRows.filter((o) => onList.has(o.row.id)) : []
      const vendors = withOut(d.vendors, out)
      const rows = vendors.flatMap((v) => v.rows)
      const priced = rows.filter((r) => r.dollars !== null)
      return {
        id: s.id,
        name: s.name,
        vendors,
        lines: rows.length,
        dollars: priced.length ? priced.reduce((t, r) => t + r.dollars!, 0) : null,
        covered: d.covered,
        neverEntered: missing.filter((id) => !unsizedIds.has(id)).map((id) => nameOf.get(id) ?? id),
        unsized: missing.filter((id) => unsizedIds.has(id)).map((id) => nameOf.get(id) ?? id),
        belowZero: trusted ? [] : d.belowZero.filter((n) => listedNames.has(n)),
        open: w?.state === "open",
        from,
      }
    }),
  }
})

/**
 * The draft's vendors with the out-now lines put in, each under its own
 * vendor, then the vendor with the biggest order first: that is the one the
 * main button copies. Most urgent lines first inside a vendor.
 */
function withOut(vendors: ReadonlyArray<DraftVendor>, out: StoreDraft["outRows"]): DraftVendor[] {
  const byKey = new Map(vendors.map((v) => [normalizeVendorName(v.vendor), { ...v, rows: [...v.rows] }]))
  for (const o of out) {
    const g = byKey.get(o.vendorKey) ?? { vendor: o.vendor, lead: o.lead, rows: [], dollars: 0, unpriced: 0 }
    g.rows.push(o.row)
    if (o.row.dollars !== null) g.dollars += o.row.dollars
    else g.unpriced++
    byKey.set(o.vendorKey, g)
  }
  const list = [...byKey.values()]
  for (const g of list) g.rows.sort((a, b) => Number(b.urgent) - Number(a.urgent) || (a.daysLeft ?? 99) - (b.daysLeft ?? 99) || a.name.localeCompare(b.name))
  return list.sort((a, b) => b.dollars - a.dollars || b.rows.length - a.rows.length || a.vendor.localeCompare(b.vendor))
}

/** Bought against sold, every store: the four finished weeks together, or the one week asked for. */
export async function loadBoughtBoard(accountId: string, week?: string): Promise<BvsView | null> {
  const loaded = await loadBoughtVsSold(accountId)
  return loaded ? viewOf(loaded, week ?? LAST_4_WEEKS) : null
}

/** What each store's last two inventories leave not accounted for. Stores in parallel, one flow read each. */
export const loadMissingBoard = cache(async (accountId: string): Promise<MissingBoard | null> => {
  const shops = await loadShops(accountId)
  if (shops.length === 0) return null
  // The pairs start with the stores, not after the week board's inventories
  // (which only say which store is open), as To order's drafts do: each
  // store's newest counts and its orders are then asked for alongside the
  // drafts', and read with them in one query each (`newestFinishedCounts`,
  // `loadSoldRows`).
  const [items, week, pairs] = await Promise.all([
    loadList(accountId),
    loadWeekBoard(accountId),
    Promise.all(shops.map((s) => loadLatestFlows(accountId, s.id))),
  ])
  return {
    list: listIds(items).size,
    stores: shops.map((s, i) => ({
      id: s.id,
      name: s.name,
      open: week?.stores.find((w) => w.id === s.id)?.state === "open",
      pair: pairs[i],
    })),
  }
})

type MissingPair = NonNullable<MissingBoard["stores"][number]["pair"]>

/**
 * A store's last two finished inventories (`latestTwoCounts`, the pair the
 * Report reads) and each item's flow between them, as Not accounted for's
 * rows. Null until the store has two. Not accounted for and the one-item page
 * both read this, so they print one figure, and it is Bought vs sold's.
 */
export const loadLatestFlows = cache(async (accountId: string, storeId: string): Promise<MissingPair | null> => {
  // The list is read alongside the flow, not before it: every store's flow
  // then asks for its orders the moment the stores' newest counts arrive,
  // with To order's drafts, and they share one read (`loadSoldRows`).
  const itemsRead = loadList(accountId)
  // Awaited below; this only keeps a failure while the counts load from being reported as unhandled.
  itemsRead.catch(() => {})
  const two = await latestTwoCounts(accountId, storeId)
  if (!two) return itemsRead.then(() => null)
  const { cur, prev } = two
  const flowsRead = loadItemFlows({
    accountId,
    storeId,
    from: { countId: prev.id, at: prev.countedAt },
    to: { countId: cur.id, at: cur.countedAt },
    // The store's finished-count lines and logged adjustments, as To order's
    // draft already read them this request (`loadStoreRows`, one read for
    // every store): the flow picks its two inventories and its stretch out
    // of them instead of reading both again, store by store. Every one of
    // those reads filters by the account as well as the store.
    known: loadStoreRows(accountId, storeId),
  })
  const [flows, items] = await Promise.all([flowsRead, itemsRead])
  const ingredient = new Map(items.map((i) => [i.canonicalIngredientId, i.canonicalIngredient]))
  const rows: MissingRow[] = []
  let wasteEntries = 0
  for (const [id, f] of flows) {
    const ing = ingredient.get(id)
    const row = ing?.recipeUnit ? missingRowOf(id, ing.name, ing.recipeUnit, ing.category ?? null, f, ing.photoBlobPathname != null) : null
    if (!row) continue
    rows.push(row)
    wasteEntries += f.thrownEntries
  }
  rows.sort((a, b) => (b.dollars ?? 0) - (a.dollars ?? 0))
  return { fromAt: prev.countedAt.toISOString(), toAt: cur.countedAt.toISOString(), ...pairTotals(rows), wasteEntries, rows }
})

/**
 * One item's flow as a row. Only an item on both inventories whole (no box
 * without a size) has a start and an end to compare. An item the recipes
 * count in oz is shown in lb, every amount; dollars are worked out first.
 */
function missingRowOf(ingredientId: string, rawName: string, recipeUnit: string, category: string | null, f: LoadedItemFlow, hasPhoto: boolean): MissingRow | null {
  if (f.start === null || f.end === null) return null
  const k = rowScale(recipeUnit)
  const shown = (n: number | null) => (n === null ? null : n / k)
  // Short is what should be there less what was found, so what should be there is found plus short.
  const expected = f.short === null ? null : f.end + f.short
  return {
    ingredientId,
    name: plainName(rawName),
    rawName,
    hasPhoto,
    unit: k === 16 ? "lb" : recipeUnit,
    expected: shown(expected),
    found: f.end / k,
    dollars: f.shortDollars,
    linked: (f.sold ?? 0) > 0,
    untold: expected === null || gapCantTell({ should: expected }),
    start: f.start / k,
    cameIn: shown(f.cameIn),
    rough: f.rough,
    sold: shown(f.sold),
    trim: f.trim.state === "measured" ? { state: "measured", qty: shown(f.trim.qty) } : f.trim,
    trimApplies: trimApplies(f.trim.state === "measured", category),
    thrownOut: f.thrownOut / k,
    otherLogged: f.otherLogged / k,
    withinSpread: f.withinSpread,
    spread: f.spread,
    trimNote: f.trimNote,
    enough: f.enough ? { ...f.enough, per: f.enough.per / k } : null,
  }
}

/** The waste log's last seven days at every store, and what the form can log. */
export const loadWasteBoard = cache(async (accountId: string, nowMs?: number): Promise<WasteBoard | null> => {
  const now = nowMs === undefined ? new Date() : new Date(nowMs)
  const shops = await loadShops(accountId)
  if (shops.length === 0) return null
  const [waste, items, any] = await Promise.all([
    Promise.all(shops.map((s) => loadStoreWaste(accountId, s.id))),
    loadList(accountId),
    prisma.inventoryAdjustment.findFirst({ where: { store: { accountId } }, select: { id: true } }),
  ])
  const list = waste.flatMap((w) => w.week.list).sort((a, b) => b.at.localeCompare(a.at))
  const today = countDay(now)
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6))
  // Sales are only a share's other half: with nothing logged there is no share to work out.
  const sales = list.length > 0 ? await salesByStore(accountId, shops.map((s) => s.id), days) : new Map<string, number>()
  return {
    ever: any !== null,
    days,
    stores: shops.map((s) => ({ id: s.id, name: s.name, sales: sales.get(s.id) ?? null })),
    list,
    items: wasteItemsOf(items),
  }
})

/** Net sales per store over the given days, from the daily summary table (docs/query-rules.md 7). */
async function salesByStore(accountId: string, storeIds: string[], days: string[]): Promise<Map<string, number>> {
  const rows = await prisma.otterDailySummary.findMany({
    where: { storeId: { in: storeIds }, store: { accountId }, date: { in: days.map((d) => new Date(`${d}T00:00:00Z`)) } },
    select: {
      storeId: true, platform: true, fpGrossSales: true, tpGrossSales: true, fpDiscounts: true, tpDiscounts: true,
      fpServiceCharges: true, tpServiceCharges: true, tpRefundsAdjustments: true, fpTaxCollected: true, tpTaxCollected: true,
    },
  })
  const by = new Map<string, number>()
  for (const r of rows) by.set(r.storeId, (by.get(r.storeId) ?? 0) + rowSales(r).net)
  return by
}

// ---------------------------------------------------------------------------
// Sections, one set per route
// ---------------------------------------------------------------------------

export type WeekSections = { week: SectionData<WeekBoard | null> }
export type OrderSections = { order: SectionData<OrderBoard | null> }
export type BoughtSections = { bought: SectionData<BvsView | null>; missing: SectionData<MissingBoard | null> }
export type MissingSections = { missing: SectionData<MissingBoard | null> }
export type WasteSections = { waste: SectionData<WasteBoard | null> }
export type HomeSections = WeekSections & {
  order: SectionData<OrderBoard | null>
  bought: SectionData<BvsView | null>
  missing: SectionData<MissingBoard | null>
  waste: SectionData<WasteBoard | null>
}

type Opts = { accountId: string }

const section = <T>(name: string, load: () => Promise<T | null>): Promise<SectionData<T | null>> =>
  guardSection(classify(load, { retryAction: name, isEmpty: (d) => d === null, emptyReason: "no_stores" }), name)

/*
 * Each board is saved in Redis under the inventory version
 * (`inventoryVersion` in `@/lib/cache/closed-range`): any write to a count, a
 * waste entry, the count list, an invoice, a recipe or a mapping, and the
 * hourly sales sync, moves the version, so the next look builds the board
 * again. Until then a look is one Redis read instead of the 70-odd queries a
 * board set costs (2026-12-09), none of which were cached before.
 *
 * The version is read once per render, before any board's data, and the key
 * carries it. A board that fails to load is not saved (`cached` saves only a
 * value), so a failure is never served from Redis.
 */
const versionThisRequest = cache(async (): Promise<string | null> => {
  try {
    return await inventoryVersion()
  } catch (err) {
    console.error("[cache] inventory version read failed", err)
    return null
  }
})

async function saved<T>(board: string, accountId: string, load: () => Promise<T | null>): Promise<T | null> {
  const version = await versionThisRequest()
  if (version === null) return load()
  return cached(savedBoardKey(board, accountId, version), INVENTORY_TTL, [], load)
}

const weekSection = ({ accountId }: Opts) => section("inventory.week", () => saved("week", accountId, () => loadWeekBoard(accountId)))
const orderSection = ({ accountId }: Opts) => section("inventory.order", () => saved("order", accountId, () => loadOrderBoard(accountId)))
const boughtSection = ({ accountId, week }: Opts & { week?: string }) =>
  section("inventory.bought", () => saved(`bought:${week ?? LAST_4_WEEKS}`, accountId, () => loadBoughtBoard(accountId, week)))
const missingSection = ({ accountId }: Opts) => section("inventory.missing", () => saved("missing", accountId, () => loadMissingBoard(accountId)))
const wasteSection = ({ accountId }: Opts) => section("inventory.waste", () => saved("waste", accountId, () => loadWasteBoard(accountId)))

/** Home: the store tiles and the four lines, each its own stream so a slow one holds up nothing above it. */
export function getInventoryHomeSectionPromises(opts: Opts): StreamedSections<HomeSections> {
  return { week: weekSection(opts), order: orderSection(opts), bought: boughtSection(opts), missing: missingSection(opts), waste: wasteSection(opts) }
}

export function getInventoryWeekSectionPromises(opts: Opts): StreamedSections<WeekSections> {
  return { week: weekSection(opts) }
}

export function getInventoryOrderSectionPromises(opts: Opts): StreamedSections<OrderSections> {
  return { order: orderSection(opts) }
}

/**
 * Bought vs sold. `missing` feeds one sentence of an item's sheet (what the
 * last inventory found of it). The sheet opens without a trip to the server,
 * so it is loaded with the page, as its own stream: the list never waits on it.
 */
export function getInventoryBoughtSectionPromises(opts: Opts & { week?: string }): StreamedSections<BoughtSections> {
  return { bought: boughtSection(opts), missing: missingSection(opts) }
}

export function getInventoryMissingSectionPromises(opts: Opts): StreamedSections<MissingSections> {
  return { missing: missingSection(opts) }
}

export function getInventoryWasteSectionPromises(opts: Opts): StreamedSections<WasteSections> {
  return { waste: wasteSection(opts) }
}
