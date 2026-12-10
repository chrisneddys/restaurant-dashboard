import { prisma } from "@/lib/prisma"
import { anchorLineWhere } from "@/lib/inventory/anchor-line"
import {
  billsOnFile, boughtIn, bucketKey, countDay, daysBetweenCounts, expectedUse, knownBought, knownSold, recipeState,
} from "@/lib/counter/bought-vs-sold"
import { itemFlow, type ItemFlow, type LoggedEntry, type TrimInfo } from "@/lib/counter/item-flow"
import { loadBills, loadSoldRows, loadUseInputs } from "./bought-vs-sold"

/**
 * Inventory: each item's flow between two finished inventories of one store —
 * on hand at the first, came in, on hand at the second, sold, trim, logged,
 * and what is left over as short. The arithmetic is `counter/item-flow.ts`;
 * this file loads its rows.
 *
 * Came in and sold are Bought vs sold's own figures for the same two counts,
 * read by its own loaders (`adapters/bought-vs-sold.ts`) and its own bill
 * rules (`boughtIn`): only checked bills are came in, a waiting or rejected
 * bill is not, free goods are stock, and a line that will not convert makes
 * came in unknown, never a smaller number. Sold is every order line and
 * add-on in the window through the recipes (`expectedUse`), so an "Add
 * Tomato" and a halal swap reach it.
 *
 * The window: orders from the first count's minute to the second's, on the
 * restaurant's clock (Bought vs sold's stretch, in at the start, out at the
 * end: `[from.at, to.at)`, kept so sold equals Bought vs sold's); bills dated after the first count's day up to the second's (the 4 am
 * turnover, `countDay`); logged adjustments after the first count, up to and
 * including the second.
 *
 * Ten reads, none per item, all started together; the bills wait only for the
 * item list, which says which ingredients to read them for (docs/query-rules.md).
 *
 * Tenancy: every read carries `accountId` — the count list, recipes and bills
 * directly or through the invoice, links, count lines and adjustments through
 * `store: { accountId }`, orders joined to the account's own `"Store"`.
 */

export type LoadedItemFlow = ItemFlow & {
  /** On hand at the first count, the whole line, in the recipe unit. Null when it was not counted whole. */
  start: number | null
  /** Checked bills in the window. Null when it is not known. */
  cameIn: number | null
  /** On hand at the second count. */
  end: number | null
}

type Mark = { countId: string; at: Date }

const DAY_MS = 86_400_000
/** Bills are read this far before the first count: an older bill says bills for the item reach us (`billsOnFile`). */
const BILLS_BEFORE_DAYS = 56

/** An item whose trim was never read: the default factor, not measured. */
const NO_TRIM: TrimInfo = { factor: 1, measuredAt: null, spread: null, note: null }

/** Each item on the count list's flow from `from` to `to`, keyed by ingredient id. */
export async function loadItemFlows(opts: {
  accountId: string
  storeId: string
  from: Mark
  to: Mark
}): Promise<Map<string, LoadedItemFlow>> {
  const { accountId, storeId, from, to } = opts
  // The bill days: after the first count's day, up to the second's.
  const inDay = daysBetweenCounts(from.at, to.at)
  const lastDay = countDay(to.at)

  const useRead = loadUseInputs(accountId)
  const billsRead = useRead.then(({ items, packs }) =>
    loadBills({
      accountId,
      items,
      packs,
      from: new Date(from.at.getTime() - (BILLS_BEFORE_DAYS + 1) * DAY_MS),
      to: new Date(Date.parse(`${lastDay}T00:00:00Z`) + DAY_MS),
    }),
  )
  const [use, bills, sold, lines, adjustments, trims] = await Promise.all([
    useRead,
    billsRead,
    loadSoldRows({ accountId, storeIds: [storeId], marks: [from.at, to.at] }),
    prisma.stockCountLine.findMany({
      where: {
        stockCountId: { in: [from.countId, to.countId] },
        stockCount: { storeId, status: "COMPLETED", store: { accountId } },
        ...anchorLineWhere,
      },
      select: { stockCountId: true, canonicalIngredientId: true, qtyInRecipeUnit: true },
    }),
    prisma.inventoryAdjustment.findMany({
      where: { storeId, store: { accountId }, occurredAt: { gt: from.at, lte: to.at } },
      select: { canonicalIngredientId: true, reason: true, qty: true },
    }),
    prisma.canonicalIngredient.findMany({
      where: { accountId, countItems: { some: { accountId, active: true } } },
      select: { id: true, yieldFactor: true, yieldMeasuredAt: true, yieldSpread: true, yieldNote: true },
    }),
  ])

  const { items, book } = use
  const expected = expectedUse({ items: sold.items, addOns: sold.addOns, book, itemRecipe: use.itemRecipe, addOnRecipe: use.addOnRecipe })
  // One stretch: the first count to the second.
  const soldUse = expected.use.get(bucketKey(storeId, 0))
  const onFile = billsOnFile(bills, from.at, lastDay)

  const start = new Map<string, number>()
  const end = new Map<string, number>()
  for (const l of lines) {
    if (l.stockCountId === from.countId) start.set(l.canonicalIngredientId, l.qtyInRecipeUnit)
    if (l.stockCountId === to.countId) end.set(l.canonicalIngredientId, l.qtyInRecipeUnit)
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
    out.set(id, {
      ...itemFlow({
        ...flow,
        sold: knownSold(soldUse?.get(id) ?? 0, recipeState(id, book.reached, book.unconverted)),
        trim: trimOf.get(id) ?? NO_TRIM,
        logged: logged.get(id) ?? [],
        cost: item.cost,
      }),
      ...flow,
    })
  }
  return out
}
