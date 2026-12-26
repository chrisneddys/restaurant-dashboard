import { cache } from "react"
import { DEFAULT_FALLBACK_LEAD_DAYS } from "@/lib/inventory/vendor-lead-time"
import { saved } from "@/lib/counter/adapters/inventory-home"
import { loadBills } from "@/lib/counter/adapters/bought-vs-sold"
import { plainName } from "@/lib/counter/plain-names"
import { onTheWay, oneLineEach, sentViews, type SentBill, type SentLine, type SentOrder, type SentView } from "@/lib/counter/sent-orders"
import { prisma } from "@/lib/prisma"
import { normalizeVendorName, vendorMatchKey } from "@/lib/vendor-normalize"

const DAY_MS = 86_400_000
/** Orders older than this are done with: billed, or never going to be. */
const BACK_DAYS = 21
const laDay = (d: Date) => d.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })

/**
 * The account's sent orders of the last three weeks, each with the bill that
 * came. One read when there are none; otherwise the bills since the oldest
 * one, once for all stores. Every read is filtered by the account.
 */
async function load(accountId: string): Promise<SentView[]> {
  const now = new Date()
  const rows = await prisma.sentOrder.findMany({
    where: { accountId, store: { accountId }, undoneAt: null, sentAt: { gte: new Date(now.getTime() - BACK_DAYS * DAY_MS) } },
    orderBy: { sentAt: "asc" },
    select: { id: true, storeId: true, vendorName: true, sentAt: true, lines: true },
  })
  if (rows.length === 0) return []
  const from = new Date(`${laDay(rows[0]!.sentAt)}T00:00:00Z`)
  const linesOf = (r: (typeof rows)[number]) => oneLineEach(r.lines as unknown as SentLine[])
  const [invoices, leads] = await Promise.all([
    prisma.invoice.findMany({
      where: { accountId, storeId: { in: [...new Set(rows.map((r) => r.storeId))] }, invoiceDate: { gte: from }, status: { not: "REJECTED" }, isReturn: false },
      select: {
        id: true, emailReceivedAt: true, createdAt: true, storeId: true, vendorName: true, invoiceDate: true,
        lineItems: { select: { canonicalIngredientId: true, canonicalIngredient: { select: { id: true, name: true, recipeUnit: true, caseUnit: true, recipeUnitsPerCase: true, innerPackUnit: true, innerPacksPerCase: true } } } },
      },
    }),
    prisma.vendorLeadTime.findMany({ where: { accountId }, select: { vendorNameNormalized: true, medianLeadDays: true } }),
  ])
  const vendors = new Set(rows.map((r) => vendorMatchKey(r.vendorName)))
  const theirs = invoices.filter((i) => vendors.has(vendorMatchKey(i.vendorName)))
  const items = new Map(theirs.flatMap((i) => i.lineItems.flatMap((l) => (l.canonicalIngredient ? [[l.canonicalIngredient.id, l.canonicalIngredient] as const] : []))))
  const amounts = await loadBills({
    accountId,
    items: [...items.values()].map((i) => ({ ingredientId: i.id, unit: i.recipeUnit ?? "" })),
    packs: new Map([...items].map(([id, i]) => [id, i])),
    from,
    to: null,
  })
  const bills: SentBill[] = theirs.map((i) => {
    const got: SentBill["got"] = new Map()
    for (const a of amounts) {
      if (a.invoiceId !== i.id) continue
      const before = got.get(a.ingredientId)
      const qty = before === undefined ? a.qty : before.qty === null || a.qty === null ? null : before.qty + a.qty
      got.set(a.ingredientId, { name: plainName(items.get(a.ingredientId)!.name), qty })
    }
    return { id: i.id, storeId: i.storeId!, vendor: i.vendorName, day: i.invoiceDate!.toISOString().slice(0, 10), at: (i.emailReceivedAt ?? i.createdAt).getTime(), got, unlinked: i.lineItems.filter((l) => !l.canonicalIngredientId).length }
  })
  const leadOf = new Map(leads.map((l) => [vendorMatchKey(l.vendorNameNormalized), l.medianLeadDays]))
  const orders: SentOrder[] = rows.map((r) => {
    const lead = leadOf.get(vendorMatchKey(r.vendorName))
    return {
      id: r.id, storeId: r.storeId, vendor: normalizeVendorName(r.vendorName), day: laDay(r.sentAt), at: r.sentAt.getTime(),
      leadDays: lead ?? DEFAULT_FALLBACK_LEAD_DAYS, leadSet: lead !== undefined, lines: linesOf(r),
    }
  })
  return sentViews(orders, bills, laDay(now))
}

/** Saved under the inventory version, which a sent order, a bill and a delivery time all move. */
export const loadSentOrders = cache(async (accountId: string): Promise<SentView[]> => (await saved("sent-orders", accountId, () => load(accountId))) ?? [])

/**
 * THE rule for items left off an order because one is on the way. Per store
 * id. To order, the shelf, the one-item page, Ask and Week ahead read this.
 */
export const loadOnTheWay = async (accountId: string) => onTheWay(await loadSentOrders(accountId))

/** Still bought in the last this many days: an item nobody buys any more is not missing from the list. */
const STILL_BOUGHT_DAYS = 60

/**
 * Items a recipe uses, still bought for a store, that are not on the
 * inventory list: nothing counts them, so To order cannot say when they run
 * low. By store id, one read for every store.
 */
async function offLists(accountId: string): Promise<Record<string, string[]>> {
  const invoice = { accountId, status: { not: "REJECTED" as const }, invoiceDate: { gte: new Date(Date.now() - STILL_BOUGHT_DAYS * DAY_MS) } }
  const rows = await prisma.canonicalIngredient.findMany({
    where: {
      accountId,
      recipeIngredients: { some: { recipe: { accountId } } },
      countItems: { none: { accountId, active: true } },
      invoiceLineItems: { some: { invoice } },
    },
    select: { name: true, invoiceLineItems: { where: { invoice }, select: { invoice: { select: { storeId: true } } } } },
  })
  const by: Record<string, string[]> = {}
  for (const r of rows) for (const id of new Set(r.invoiceLineItems.map((l) => l.invoice.storeId))) if (id) (by[id] ??= []).push(plainName(r.name))
  for (const names of Object.values(by)) names.sort((a, b) => a.localeCompare(b))
  return by
}

export const loadOffLists = async (accountId: string): Promise<Record<string, string[]>> => (await saved("off-list", accountId, () => offLists(accountId))) ?? {}
