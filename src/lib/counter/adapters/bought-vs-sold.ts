import { cache } from "react"
import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { getAccountStores } from "@/lib/account-stores"
import { UNCONVERTED_UNIT } from "@/lib/inventory/anchor-line"
import { countWeekStart, doneAtOf, flowMarks } from "@/lib/inventory/count-week"
import { convertDelivered, deliveryMisread } from "@/lib/inventory/usage-math"
import { businessDay, businessWallClock } from "@/lib/counter/business-date"
import { PRICED_INVOICE_STATUSES } from "@/lib/invoice-verify"
import { layersFor } from "@/lib/counter/count-layers"
import { plainName } from "@/lib/counter/plain-names"
import { boughtAsOf, type BoughtAs } from "@/lib/counter/ready-cups"
import { shortStoreName } from "@/lib/checks/names"
import {
  CANCELED_STATUS, FLOW_WEEKS, bucketKey, buildSpan, buildUseBook, expectedUse,
  type BillLine, type BvsScope, type CountMark, type CountRef, type ItemInfo, type RecipeBook,
  type SoldAddOnRow, type SoldItemRow, type Use, type UseBook,
} from "@/lib/counter/bought-vs-sold"
import { LAST_4_WEEKS } from "@/lib/counter/bought-vs-sold-words"
import { classify, guardSection, type StreamedSections } from "./types"
import { WINDOW_MS, batchedDayRows, dayStart, utcDay } from "@/lib/counter/day-batch"
import type { SectionData } from "@/lib/counter/section-data"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { shortDay } from "@/lib/counter/when"

/**
 * Inventory — Summary: bought versus sold for a count week, the company
 * first and then each store. The arithmetic is `counter/bought-vs-sold.ts`;
 * this file loads its rows.
 *
 * One load covers the widest span the page offers (this week and the four
 * before it) and every store; a week, "last 4 weeks" and a store are slices
 * of it in memory (docs/query-rules.md 1 and 2). Ten reads, none in a loop: six
 * start together (stores, the count list, counts, recipes, the two recipe
 * links), then four more together (orders, their add-ons, bills, each store's
 * first order). Orders wait for the counts because a store's week is cut at
 * the minute of its count. Orders are summed
 * in the database per store and stretch of time; the daily summary tables
 * cannot answer this (no add-ons, no cancelled flag, no time of day).
 *
 * Tenancy: every read carries `accountId`: stores and the count list
 * directly, counts and links through `store: { accountId }`, bills through
 * `invoice: { accountId }`, orders by the account's own store ids joined to
 * `"Store"` on the account.
 *
 * The item list with its recipes (`loadUseInputs`), the orders
 * (`loadSoldRows`) and the bills (`loadBills`) are exported, each over a
 * window it is given, so the inventory item flow (`adapters/item-flow.ts`)
 * reads them by the same rules and gets the same figures.
 */

const DAY_MS = 86_400_000
/** Complete weeks offered before the one in progress. */
const WEEKS_BACK = 4
/** Bills are read this far before the oldest week shown: `buildSpan` looks eight weeks back for "on file". */
const BILLS_BEFORE_DAYS = 56

export type BvsWeekOption = { key: string; label: string; inProgress: boolean }

export type BvsStoreWeek = {
  id: string
  name: string
  /** This week's finished count, whatever week is shown. Null when it is not in. */
  count: CountRef | null
}

export type BvsView = {
  weeks: BvsWeekOption[]
  /** The picked week's key, or `LAST_4_WEEKS`. */
  week: string
  /** "23–29 Nov". */
  label: string
  inProgress: boolean
  company: BvsScope
  stores: BvsScope[]
  thisWeek: BvsStoreWeek[]
  /**
   * The same figure the week before, per scope id ("all" or a store), for
   * "more or less than". Null on "last 4 weeks" and on the oldest week shown.
   */
  before: { label: string; basisDollars: Record<string, number | null> } | null
  /**
   * Halal add-ons rung in the span, per store. They move no beef yet; kept so
   * "how much halal was sold" can be answered once a rule is settled.
   */
  halalUses: Array<{ storeId: string; name: string; uses: number }>
  /** Sold in the span with no recipe linked, so not in "sold". */
  unlinkedItems: number
  unlinkedAddOns: number
  /** Units on cancelled orders, left out of "sold". */
  canceledItems: number
  /** Known holes in the data that touch this span, in words. */
  /** `items` are the kitchen names the gap is about, where it is about items. */
  gaps: Array<{ storeId: string | null; kind: "bills" | "orders" | "sizes"; text: string; store: string; items: string[] }>
}

export type BoughtVsSoldSections = { summary: SectionData<BvsView | null> }

/** For a wall-clock reading stored as if UTC (an order's time): the day it says. */
const wallDayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" })
/**
 * Which bills count as bought: the same rule that decides which bills may
 * price an ingredient (`PRICED_INVOICE_STATUSES`), so a bill is never in one
 * and out of the other.
 */
const billStatus = (status: string): BillLine["status"] =>
  (PRICED_INVOICE_STATUSES as readonly string[]).includes(status) ? "counted" : status === "REJECTED" ? "rejected" : "waiting"
const dayFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", day: "numeric" })
const dayMonthFmt = new Intl.DateTimeFormat("en-GB", { timeZone: "America/Los_Angeles", day: "numeric", month: "short" })

/** "23–29 Nov", or "30 Nov – 6 Dec" across a month end. `to` is the Monday after. */
export function weekLabel(from: Date, to: Date): string {
  const last = new Date(to.getTime() - DAY_MS)
  const sameMonth = businessDay(from).slice(0, 7) === businessDay(last).slice(0, 7)
  return sameMonth ? `${dayFmt.format(from)}–${dayMonthFmt.format(last)}` : `${dayMonthFmt.format(from)} – ${dayMonthFmt.format(last)}`
}

/** The Monday 4 am after this one. Eight days on lands inside next week whatever the clocks did. */
const nextWeek = (start: Date) => countWeekStart(new Date(start.getTime() + 8 * DAY_MS))
const prevWeek = (start: Date) => countWeekStart(new Date(start.getTime() - DAY_MS))

type Loaded = {
  now: Date
  /** Week starts, oldest first: `WEEKS_BACK` + 1 before this week, this week, and next Monday. */
  starts: Date[]
  /** Named as inside a sentence: "Glendale". */
  stores: Array<{ id: string; name: string }>
  items: ItemInfo[]
  counts: CountMark[]
  bills: BillLine[]
  hasRecipe: ReadonlySet<string>
  unconverted: ReadonlySet<string>
  recipeWhy: Map<string, string>
  /** Boundaries of the order stretches, as wall-clock ms, ascending. */
  bounds: number[]
  useBySeg: Map<string, Use>
  soldItems: SoldItemRow[]
  soldAddOns: SoldAddOnRow[]
  itemRecipe: (storeId: string, name: string) => string | undefined
  addOnRecipe: (storeId: string, skuId: string) => string | undefined
  book: ReturnType<typeof buildUseBook>
  firstOrder: Map<string, Date>
}

type Packs = Map<string, { caseUnit: string | null; recipeUnitsPerCase: number | null; innerPackUnit: string | null; innerPacksPerCase: number | null }>

/** The inventory list and what turns an order into use of it. */
export type UseInputs = {
  /** One per ingredient on the count list with a recipe unit, in list order. */
  items: ItemInfo[]
  /** Each item's box sizes, for turning a bill's unit into the item's. */
  packs: Packs
  /** Items bought ready-filled whose bills count toward a listed item (`ready-cups.ts`). */
  boughtAs: ReadonlyMap<string, BoughtAs>
  book: UseBook
  itemRecipe: (storeId: string, name: string) => string | undefined
  addOnRecipe: (storeId: string, skuId: string) => string | undefined
}

/**
 * The count list, the recipes and the two kinds of link from a sale to a
 * recipe: four reads, together, once per request (`cache()`): Bought vs sold
 * and every store's item flow read the same account-wide inputs.
 */
export const loadUseInputs = cache(async (accountId: string): Promise<UseInputs> => {
  const [countItems, recipes, itemLinks, addOnLinks] = await Promise.all([
    prisma.countItem.findMany({
      // Items taken off the list are read too: filled sauce cups were one, and their bills still count (`boughtAs`).
      where: { accountId, canonicalIngredient: { accountId } },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        active: true,
        layers: true,
        canonicalIngredient: {
          select: {
            id: true, name: true, recipeUnit: true, costPerRecipeUnit: true,
            caseUnit: true, recipeUnitsPerCase: true, innerPackUnit: true, innerPacksPerCase: true,
            photoBlobPathname: true,
          },
        },
      },
    }),
    prisma.recipe.findMany({
      where: { accountId },
      select: {
        id: true,
        itemName: true,
        servingSize: true,
        yieldUnit: true,
        ingredients: { select: { quantity: true, unit: true, canonicalIngredientId: true, componentRecipeId: true } },
      },
    }),
    prisma.otterItemMapping.findMany({
      where: { store: { accountId } },
      select: { storeId: true, otterItemName: true, recipeId: true },
    }),
    prisma.otterSubItemMapping.findMany({
      where: { store: { accountId } },
      select: { storeId: true, skuId: true, recipeId: true },
    }),
  ])

  // One row per ingredient: an item counted at two stops is still one item.
  const seen = new Set<string>()
  const packs: Packs = new Map()
  const items: ItemInfo[] = []
  for (const ci of countItems) {
    const ing = ci.canonicalIngredient
    if (ci.active === false || !ing.recipeUnit || seen.has(ing.id)) continue
    seen.add(ing.id)
    packs.set(ing.id, ing)
    items.push({
      ingredientId: ing.id,
      rawName: ing.name,
      name: plainName(ing.name),
      hasPhoto: ing.photoBlobPathname != null,
      unit: ing.recipeUnit,
      cost: ing.costPerRecipeUnit,
      layers: layersFor(ci.layers, ing.recipeUnit),
    })
  }

  const book: RecipeBook = new Map(
    recipes.map((r) => [r.id, { name: r.itemName, lines: r.ingredients, servingSize: r.servingSize, yieldUnit: r.yieldUnit }]),
  )
  const byItemLink = new Map(itemLinks.map((m) => [`${m.storeId}|${m.otterItemName}`, m.recipeId]))
  // A sold name with no link falls back to the recipe of that exact name, when only one has it.
  const byRecipeName = new Map<string, string | null>()
  for (const r of recipes) {
    const k = r.itemName.trim().toLowerCase()
    byRecipeName.set(k, byRecipeName.has(k) ? null : r.id)
  }
  const byAddOnLink = new Map(addOnLinks.map((m) => [`${m.storeId}|${m.skuId}`, m.recipeId]))
  return {
    items,
    packs,
    boughtAs: boughtAsOf(items, countItems.map((ci) => ci.canonicalIngredient)),
    book: buildUseBook(book, items),
    itemRecipe: (storeId, name) => byItemLink.get(`${storeId}|${name}`) ?? byRecipeName.get(name.trim().toLowerCase()) ?? undefined,
    addOnRecipe: (storeId, skuId) => byAddOnLink.get(`${storeId}|${skuId}`),
  }
})

/**
 * Order lines and their add-ons for the account's `storeIds`, summed per
 * store and stretch of time. `marks` are instants, ascending: stretch `seg`
 * runs from `marks[seg]` (in) to `marks[seg + 1]` (out), read on the
 * restaurant's clock as order times are stored. Cancelled orders are marked,
 * not dropped: `expectedUse` counts them apart. Two reads, together.
 *
 * Every call made in the same few milliseconds of one render shares the two
 * reads (`readSold`): Inventory's home asks for each store's order draft
 * flow, each store's Not accounted for flow and Bought vs sold's whole
 * account, seven pairs of reads on `/m/count` with three stores.
 */
export async function loadSoldRows(opts: { accountId: string; storeIds: string[]; marks: Date[] }): Promise<{
  /** The marks as the restaurant's clock reads them, ms. */
  bounds: number[]
  items: SoldItemRow[]
  addOns: SoldAddOnRow[]
}> {
  const bounds = opts.marks.map((m) => businessWallClock(m).getTime())
  const { items, addOns } = await readSold({ accountId: opts.accountId, storeIds: opts.storeIds, bounds: bounds.map((ms) => new Date(ms)) })
  return { bounds, items, addOns }
}

type SoldAsk = { accountId: string; storeIds: string[]; bounds: Date[] }
type SoldRows = { items: SoldItemRow[]; addOns: SoldAddOnRow[] }

// The column goes in as an identifier: a template with it written out reads,
// to the inventory-words test, as a sentence with "count" in it.
const accountColumn = Prisma.raw('"accountId"')
const canceled = Prisma.sql`(o."orderStatus" IS NOT DISTINCT FROM ${CANCELED_STATUS})`

const itemsOf = (rows: SoldItemRow[]): SoldItemRow[] =>
  rows.map((r) => ({ storeId: r.storeId, seg: Number(r.seg), canceled: r.canceled, name: r.name, qty: Number(r.qty) }))
const addOnsOf = (rows: SoldAddOnRow[]): SoldAddOnRow[] =>
  rows.map((r) => ({
    storeId: r.storeId,
    seg: Number(r.seg),
    canceled: r.canceled,
    parentName: r.parentName,
    skuId: r.skuId,
    name: r.name,
    subHeader: r.subHeader,
    uses: Number(r.uses),
  }))

const askSql = ({ accountId, storeIds, bounds }: SoldAsk) => ({
  seg: Prisma.sql`width_bucket(o."referenceTimeLocal", ARRAY[${Prisma.join(bounds)}]::timestamp[]) - 1`,
  inSpan: Prisma.sql`o."storeId" = ANY(${storeIds})
      AND o."referenceTimeLocal" >= ${bounds[0]}::timestamp
      AND o."referenceTimeLocal" < ${bounds[bounds.length - 1]}::timestamp`,
  ownStore: Prisma.sql`JOIN "Store" st ON st."id" = o."storeId" AND st.${accountColumn} = ${accountId}`,
})

function readAddOns(ask: SoldAsk): Promise<SoldAddOnRow[]> {
  const { seg, inSpan, ownStore } = askSql(ask)
  return prisma.$queryRaw<SoldAddOnRow[]>`
      SELECT o."storeId" AS "storeId", ${seg} AS seg, ${canceled} AS canceled, i."name" AS "parentName",
             s."skuId" AS "skuId", s."name" AS name, s."subHeader" AS "subHeader",
             SUM(s."quantity" * i."quantity")::float AS uses
      FROM "OtterOrder" o
      ${ownStore}
      JOIN "OtterOrderItem" i ON i."orderId" = o."id"
      JOIN "OtterOrderSubItem" s ON s."orderItemId" = i."id"
      WHERE ${inSpan}
      GROUP BY 1, 2, 3, 4, 5, 6, 7`.then(addOnsOf)
}

/** One call's two reads, as `loadSoldRows` always made them. Exported for the test. */
export async function readSoldAlone(ask: SoldAsk): Promise<SoldRows> {
  const { seg, inSpan, ownStore } = askSql(ask)
  const [items, addOns] = await Promise.all([
    prisma.$queryRaw<SoldItemRow[]>`
      SELECT o."storeId" AS "storeId", ${seg} AS seg, ${canceled} AS canceled, i."name" AS name, SUM(i."quantity")::float AS qty
      FROM "OtterOrder" o
      ${ownStore}
      JOIN "OtterOrderItem" i ON i."orderId" = o."id"
      WHERE ${inSpan}
      GROUP BY 1, 2, 3, 4`,
    readAddOns(ask),
  ])
  return { items: itemsOf(items), addOns }
}

/**
 * Only the add-ons of `loadSoldRows`, over one stretch from `from` (in) to
 * `to` (out): for Product usage, which has the items from the daily costs.
 */
export function loadAddOnRows(opts: { accountId: string; storeIds: string[]; from: Date; to: Date }): Promise<SoldAddOnRow[]> {
  return readAddOns({ accountId: opts.accountId, storeIds: opts.storeIds, bounds: [businessWallClock(opts.from), businessWallClock(opts.to)] })
}

/**
 * Several calls' reads as one pair: each call is a row `k` of a `VALUES`
 * list (its stores and its marks), and its orders are read for it alone
 * (`LATERAL`, by the same store and time index as its own query), bucketed by
 * its own marks and grouped with `k` first. Each call gets back exactly the
 * groups its own query made: two calls over the same orders each count them,
 * as two queries did. Exported for the test.
 */
export async function readSoldTogether(accountId: string, asks: SoldAsk[]): Promise<SoldRows[]> {
  const values = Prisma.join(
    asks.map((a, k) => Prisma.sql`(${k}::int, ${a.storeIds}::text[], ARRAY[${Prisma.join(a.bounds)}]::timestamp[])`),
  )
  const orders = Prisma.sql`(VALUES ${values}) AS a(k, stores, b)
      CROSS JOIN LATERAL (
        SELECT o."id", o."storeId", o."referenceTimeLocal", o."orderStatus"
        FROM "OtterOrder" o
        WHERE o."storeId" = ANY(a.stores)
          AND o."referenceTimeLocal" >= a.b[1]
          AND o."referenceTimeLocal" < a.b[array_upper(a.b, 1)]
      ) o
      JOIN "Store" st ON st."id" = o."storeId" AND st.${accountColumn} = ${accountId}`
  const seg = Prisma.sql`width_bucket(o."referenceTimeLocal", a.b) - 1`
  const [items, addOns] = await Promise.all([
    prisma.$queryRaw<Array<SoldItemRow & { k: number }>>`
      SELECT a.k AS k, o."storeId" AS "storeId", ${seg} AS seg, ${canceled} AS canceled, i."name" AS name, SUM(i."quantity")::float AS qty
      FROM ${orders}
      JOIN "OtterOrderItem" i ON i."orderId" = o."id"
      GROUP BY 1, 2, 3, 4, 5`,
    prisma.$queryRaw<Array<SoldAddOnRow & { k: number }>>`
      SELECT a.k AS k, o."storeId" AS "storeId", ${seg} AS seg, ${canceled} AS canceled, i."name" AS "parentName",
             s."skuId" AS "skuId", s."name" AS name, s."subHeader" AS "subHeader",
             SUM(s."quantity" * i."quantity")::float AS uses
      FROM ${orders}
      JOIN "OtterOrderItem" i ON i."orderId" = o."id"
      JOIN "OtterOrderSubItem" s ON s."orderItemId" = i."id"
      GROUP BY 1, 2, 3, 4, 5, 6, 7, 8`,
  ])
  return asks.map((_, k) => ({
    items: itemsOf(items.filter((r) => Number(r.k) === k)),
    addOns: addOnsOf(addOns.filter((r) => Number(r.k) === k)),
  }))
}

interface SoldWaiter {
  ask: SoldAsk
  resolve: (rows: SoldRows) => void
  reject: (err: unknown) => void
}

const soldQueuesThisRequest = cache((): Map<string, SoldWaiter[]> => new Map())

/**
 * The calls of one render that arrive within `WINDOW_MS` of each other, per
 * account, read together; a call alone, and any call outside a render (where
 * `cache` keeps nothing), reads as it always did.
 */
function readSold(ask: SoldAsk): Promise<SoldRows> {
  const queues = soldQueuesThisRequest()
  if (queues !== soldQueuesThisRequest()) return readSoldAlone(ask)
  let waiters = queues.get(ask.accountId)
  if (!waiters) {
    const fresh: SoldWaiter[] = []
    waiters = fresh
    queues.set(ask.accountId, fresh)
    setTimeout(() => {
      if (queues.get(ask.accountId) === fresh) queues.delete(ask.accountId)
      flushSold(ask.accountId, fresh)
    }, WINDOW_MS)
  }
  const q = waiters
  return new Promise<SoldRows>((resolve, reject) => q.push({ ask, resolve, reject }))
}

function flushSold(accountId: string, waiters: SoldWaiter[]): void {
  const read: Promise<SoldRows[]> =
    waiters.length === 1
      ? Promise.resolve().then(() => readSoldAlone(waiters[0]!.ask)).then((r) => [r])
      : Promise.resolve().then(() => readSoldTogether(accountId, waiters.map((w) => w.ask)))
  read.then(
    (all) => waiters.forEach((w, i) => w.resolve(all[i]!)),
    (err) => waiters.forEach((w) => w.reject(err)),
  )
}

const BILL_SELECT = {
  canonicalIngredientId: true,
  quantity: true,
  unit: true,
  extendedPrice: true,
  unitPrice: true,
  invoice: { select: { id: true, storeId: true, invoiceDate: true, status: true, vendorName: true } },
} satisfies Prisma.InvoiceLineItemSelect

type BillRow = Prisma.InvoiceLineItemGetPayload<{ select: typeof BILL_SELECT }>

/** A range's open end: no `to`. */
const NO_END = "9999-12-31"

/**
 * The invoice lines `loadBills` reads, shared by every call of one render
 * for the same account and items (`batchedDayRows`): Inventory's home asks
 * from each flow's start (each store's draft, each Not accounted for pair)
 * and from Bought vs sold's, all with no end, and each read the same lines
 * from its own day on. One read from the earliest day, cut back to each
 * call's days, returns the lines each call's own read did.
 *
 * `invoiceDate` is a `@db.Date`, which Postgres compares against a bound's
 * UTC date (see `daysFromTo` in ./decisions-forecast-reads), so a call's
 * `gte: from, lt: to` is the UTC days `[utcDay(from), utcDay(to) - 1]`.
 */
function readBillRows(accountId: string, ingredientIds: string[], from: Date, to: Date | null): Promise<BillRow[]> {
  const range = { first: utcDay(from), last: to ? utcDay(new Date(dayStart(utcDay(to)).getTime() - DAY_MS)) : NO_END }
  return batchedDayRows({
    group: `bills|${accountId}|${ingredientIds.join(",")}`,
    range,
    dayOf: (l: BillRow) => (l.invoice.invoiceDate ? utcDay(l.invoice.invoiceDate) : ""),
    load: (r) =>
      prisma.invoiceLineItem.findMany({
        where: {
          canonicalIngredientId: { in: ingredientIds },
          invoice: {
            accountId,
            invoiceDate: r.last === NO_END ? { gte: dayStart(r.first) } : { gte: dayStart(r.first), lte: dayStart(r.last) },
          },
        },
        select: BILL_SELECT,
      }),
  })
}

/**
 * The account's invoice lines for `items`, dated from `from` and before `to`
 * (`to` null: no end), each in the item's recipe unit. Every status is read:
 * which bills are bought is `boughtIn`'s rule: a rejected one is said by name,
 * a waiting one is bought and makes the figure rough. One read.
 *
 * `boughtAs`: lines of these ingredients are read too, and count as the item
 * they fill (a case of filled sauce cups is house sauce that came in).
 */
export async function loadBills(opts: { accountId: string; items: ReadonlyArray<Pick<ItemInfo, "ingredientId" | "unit">>; packs: Packs; boughtAs?: ReadonlyMap<string, BoughtAs>; from: Date; to: Date | null }): Promise<BillLine[]> {
  const { accountId, items, packs, boughtAs } = opts
  if (items.length === 0) return []
  const units = new Map(items.map((i) => [i.ingredientId, i.unit]))
  const billRows = await readBillRows(accountId, [...items.map((i) => i.ingredientId), ...(boughtAs?.keys() ?? [])], opts.from, opts.to)

  const bills: BillLine[] = []
  for (const l of billRows) {
    const id = l.canonicalIngredientId
    if (!id || !l.invoice.invoiceDate) continue
    // A quantity of nothing was ordered and not shipped: not a delivery.
    if (l.quantity === 0) continue
    // A quantity at $0 is kept, never dropped. Free goods are stock, so they
    // count where the unit converts, and the row says so. One that reads as a
    // mistake (the quantity is the line's own unit price: the price per pound
    // taken as a quantity) is not believed: bought is unknown and the invoice
    // is named, as for a line whose unit will not convert. So is a quantity
    // the bill's own arithmetic disproves (`deliveryMisread`).
    const free = l.extendedPrice === 0
    const misread = (free && l.unitPrice > 0 && l.quantity === l.unitPrice) || deliveryMisread(l, l.invoice.status)
    const as = boughtAs?.get(id)
    const unit = as?.unit ?? units.get(id)!
    const qty = misread ? null : convertDelivered(l.quantity, l.unit ?? unit, unit, as?.pack ?? packs.get(id))
    bills.push({
      invoiceId: l.invoice.id,
      status: billStatus(l.invoice.status),
      label: `${normalizeVendorName(l.invoice.vendorName)}, ${shortDay(l.invoice.invoiceDate.toISOString())}`,
      storeId: l.invoice.storeId,
      ingredientId: as?.ingredientId ?? id,
      day: l.invoice.invoiceDate.toISOString().slice(0, 10),
      qty: qty === null || !as ? qty : qty * as.per,
      free,
      spend: l.extendedPrice,
    })
  }
  return bills
}

/** Everything the Summary reads, once per request. */
export const loadBoughtVsSold = cache(async (accountId: string, nowMs?: number): Promise<Loaded | null> => {
  const now = nowMs === undefined ? new Date() : new Date(nowMs)
  const thisWeek = countWeekStart(now)
  const starts = [thisWeek, nextWeek(thisWeek)]
  for (let i = 0; i <= WEEKS_BACK; i++) starts.unshift(prevWeek(starts[0]))
  // starts[0] is the week before the oldest one shown: only its count is read.
  const oldest = starts[0]

  const countsRead = prisma.stockCount.findMany({
    where: { store: { accountId }, status: "COMPLETED", countedAt: { gte: oldest, lte: now } },
    orderBy: { countedAt: "asc" },
    select: {
      id: true,
      storeId: true,
      countedAt: true,
      completedAt: true,
      countedByCrewMember: { select: { firstName: true, lastName: true } },
      countedByUser: { select: { name: true } },
      lines: { select: { canonicalIngredientId: true, qtyInRecipeUnit: true, nativeUnit: true, updatedAt: true } },
    },
  })

  const [stores, use, countRows] = await Promise.all([getAccountStores(accountId), loadUseInputs(accountId), countsRead])
  if (stores.length === 0) return null
  const { items, packs, boughtAs, book: useBook, itemRecipe, addOnRecipe } = use
  const storeIds = stores.map((s) => s.id)

  // Where each count's stretch is cut (`flowMarks`), store by store, from its lines already read here.
  const flowAt = new Map<string, Date>()
  for (const storeId of new Set(countRows.map((c) => c.storeId))) {
    const mine = countRows.filter((c) => c.storeId === storeId)
    const lastLine = (c: (typeof mine)[number]) => {
      const times = c.lines.flatMap((l) => (l.updatedAt instanceof Date ? [l.updatedAt.getTime()] : []))
      return times.length ? new Date(Math.max(...times)) : null
    }
    flowMarks(mine.map((c) => ({ countedAt: c.countedAt, doneAt: doneAtOf({ countedAt: c.countedAt, completedAt: c.completedAt ?? null, lastLineAt: lastLine(c) }) })))
      .forEach((at, i) => flowAt.set(mine[i].id, at))
  }
  const counts: CountMark[] = countRows.map((c) => {
    const crew = c.countedByCrewMember
    return {
      id: c.id,
      storeId: c.storeId,
      at: c.countedAt,
      flowAt: flowAt.get(c.id) ?? c.countedAt,
      by: crew ? [crew.firstName, crew.lastName].filter(Boolean).join(" ") : (c.countedByUser?.name ?? null),
      lines: new Map(c.lines.map((l) => [l.canonicalIngredientId, { qty: l.qtyInRecipeUnit, whole: l.nativeUnit !== UNCONVERTED_UNIT }])),
    }
  })

  // Orders are read from the oldest week shown, or from the count before it
  // when there is one (that store's first week is cut there).
  const firstShown = starts[1]
  const early = counts.filter((c) => c.at < firstShown).map((c) => (c.flowAt ?? c.at).getTime())
  const lo = Math.min(firstShown.getTime(), ...early)
  const marks = new Set<number>([lo, now.getTime()])
  for (const s of starts) if (s.getTime() > lo && s < now) marks.add(s.getTime())
  for (const c of counts) if ((c.flowAt ?? c.at).getTime() > lo) marks.add((c.flowAt ?? c.at).getTime())
  const markDates = [...marks].sort((a, b) => a - b).map((ms) => new Date(ms))
  const firstBound = businessWallClock(markDates[0])

  const [sold, bills, firstOrders] = await Promise.all([
    loadSoldRows({ accountId, storeIds, marks: markDates }),
    loadBills({ accountId, items, packs, boughtAs, from: new Date(starts[1].getTime() - (BILLS_BEFORE_DAYS + 1) * DAY_MS), to: null }),
    // Each store's first order near the span, to say when its orders start
    // inside it. Bounded: a store with older orders has one in the week before.
    prisma.otterOrder.groupBy({
      by: ["storeId"],
      where: { storeId: { in: storeIds }, referenceTimeLocal: { gte: new Date(firstBound.getTime() - 7 * DAY_MS) } },
      _min: { referenceTimeLocal: true },
    }),
  ])
  const { bounds, items: items2, addOns: addOns2 } = sold

  const expected = expectedUse({ items: items2, addOns: addOns2, book: useBook, itemRecipe, addOnRecipe })
  // Halal beef is in no recipe and its add-ons move nothing yet: say that, not "no recipe".
  const recipeWhy = new Map<string, string>()
  for (const i of items) {
    if (/halal/i.test(i.rawName) && !useBook.reached.has(i.ingredientId)) {
      recipeWhy.set(i.ingredientId, "We can't tell how much was sold yet: the halal add-ons aren't linked to a recipe.")
    }
  }

  return {
    now,
    starts,
    stores: stores.map(({ id, name }) => ({ id, name: shortStoreName(name) })),
    items,
    counts,
    bills,
    hasRecipe: useBook.reached,
    unconverted: useBook.unconverted,
    recipeWhy,
    bounds,
    useBySeg: expected.use,
    soldItems: items2,
    soldAddOns: addOns2,
    itemRecipe,
    addOnRecipe,
    book: useBook,
    firstOrder: new Map(firstOrders.flatMap((f) => (f._min.referenceTimeLocal ? [[f.storeId, f._min.referenceTimeLocal] as const] : []))),
  }
})

/** The picked span out of what was loaded. Exported for the tests. */
export function viewOf(d: Loaded, picked: string | undefined): BvsView {
  const { starts, now } = d
  // starts: [before-oldest, w-4, w-3, w-2, w-1, this week, next Monday]
  const thisIdx = starts.length - 2
  const weeks: BvsWeekOption[] = []
  for (let i = thisIdx; i >= 1; i--) {
    weeks.push({ key: businessDay(starts[i]), label: i === thisIdx ? "This week" : weekLabel(starts[i], starts[i + 1]), inProgress: i === thisIdx })
  }
  weeks.push({ key: LAST_4_WEEKS, label: "Last 4 weeks", inProgress: false })
  // The four finished weeks together by default: over one week, bought
  // against sold is mostly which side of Monday a delivery was billed.
  const found = weeks.find((w) => w.key === picked) ?? weeks[weeks.length - 1]
  const four = found.key === LAST_4_WEEKS
  const idx = four ? 1 : starts.findIndex((s) => businessDay(s) === found.key)
  const from = starts[idx]
  const to = four ? starts[thisIdx] : starts[idx + 1]
  const last = four ? starts[thisIdx - 1] : from

  const wall = (t: Date) => businessWallClock(t).getTime()
  const segsIn = (a: Date, b: Date): number[] => {
    const lo = wall(a)
    const hi = wall(b)
    const out: number[] = []
    for (let i = 0; i + 1 < d.bounds.length; i++) if (d.bounds[i] >= lo && d.bounds[i + 1] <= hi) out.push(i)
    return out
  }
  const use = (storeId: string, a: Date, b: Date): Use => {
    const total: Use = new Map()
    for (const i of segsIn(a, b)) {
      for (const [id, q] of d.useBySeg.get(bucketKey(storeId, i)) ?? []) total.set(id, (total.get(id) ?? 0) + q)
    }
    return total
  }

  const spanOf = (a: Date, b: Date, before: Date, lastWeek: Date, n: number) =>
    buildSpan({
      items: d.items, stores: d.stores, from: a, to: b, before, last: lastWeek, weeks: n, now,
      weekStarts: n > 1 ? starts.slice(starts.indexOf(a), starts.indexOf(b) + 1) : undefined,
      counts: d.counts, bills: d.bills, hasRecipe: d.hasRecipe, unconverted: d.unconverted, recipeWhy: d.recipeWhy, use,
    })
  const span = spanOf(from, to, starts[idx - 1], last, four ? FLOW_WEEKS : 1)
  // The week before, where its orders were loaded too (not behind the oldest week shown).
  const prior = !four && idx >= 2 ? spanOf(starts[idx - 1], starts[idx], starts[idx - 2], starts[idx - 1], 1) : null

  // What had no recipe or was cancelled, over the same stretches the stores were read on.
  const inScope = new Set<string>()
  for (const s of span.stores) for (const i of segsIn(new Date(s.from), new Date(s.to))) inScope.add(bucketKey(s.id, i))
  const part = expectedUse({
    items: d.soldItems.filter((r) => inScope.has(bucketKey(r.storeId, r.seg))),
    addOns: d.soldAddOns.filter((r) => inScope.has(bucketKey(r.storeId, r.seg))),
    book: d.book, itemRecipe: d.itemRecipe, addOnRecipe: d.addOnRecipe,
  })

  const gaps: BvsView["gaps"] = []
  for (const s of span.stores) {
    const short = s.name
    const none = s.rows.filter((r) => r.state === "no_bills").map((r) => r.name)
    if (none.length) {
      gaps.push({ storeId: s.id, kind: "bills", store: short, items: none, text: `${short} is missing invoices for ${none.length} ${none.length === 1 ? "item" : "items"}.` })
    }
    const first = d.firstOrder.get(s.id)
    if (first && first.getTime() > wall(new Date(s.from))) {
      gaps.push({ storeId: s.id, kind: "orders", store: short, items: [], text: `${short}'s orders start on ${wallDayFmt.format(first)}, so its sold figure is short before then.` })
    }
    const unsized = s.rows.filter((r) => r.unsized).map((r) => r.name)
    if (unsized.length) {
      gaps.push({ storeId: s.id, kind: "sizes", store: short, items: unsized, text: `${short}: some boxes have no size yet on ${unsized.length} ${unsized.length === 1 ? "item" : "items"}.` })
    }
  }

  const weekStart = countWeekStart(now)
  return {
    weeks,
    week: found.key,
    label: four ? weekLabel(from, to) : found.inProgress ? `${weekLabel(from, to)}, so far` : weekLabel(from, to),
    inProgress: found.inProgress,
    company: span.company,
    stores: span.stores,
    thisWeek: d.stores.map((s) => {
      const c = [...d.counts].reverse().find((x) => x.storeId === s.id && x.at >= weekStart)
      return { id: s.id, name: s.name, count: c ? { id: c.id, at: c.at.toISOString(), by: c.by } : null }
    }),
    before: prior
      ? {
          label: weekLabel(starts[idx - 1], starts[idx]),
          basisDollars: Object.fromEntries([prior.company, ...prior.stores].map((s) => [s.id, s.totals.basisDollars])),
        }
      : null,
    halalUses: d.stores.flatMap((s) => {
      const uses = part.halalUses.get(s.id) ?? 0
      return uses > 0 ? [{ storeId: s.id, name: s.name, uses }] : []
    }),
    unlinkedItems: part.unlinkedItems,
    unlinkedAddOns: part.unlinkedAddOns,
    canceledItems: part.canceledItems,
    gaps,
  }
}

export function getBoughtVsSoldSectionPromises(opts: { accountId: string; week?: string; now?: Date }): StreamedSections<BoughtVsSoldSections> {
  return {
    summary: guardSection(
      classify(async (): Promise<BvsView | null> => {
        const loaded = await loadBoughtVsSold(opts.accountId, opts.now?.getTime())
        return loaded ? viewOf(loaded, opts.week) : null
      }, { retryAction: "count.summary", isEmpty: (d) => d === null, emptyReason: "no_stores" }),
      "count.summary",
    ),
  }
}
