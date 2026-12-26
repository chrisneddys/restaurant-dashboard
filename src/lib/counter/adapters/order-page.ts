import { loadCrewSupplies } from "@/lib/counter/adapters/crew-supplies"
import { loadOrderBoard, saved } from "@/lib/counter/adapters/inventory-home"
import { loadSavedLatest, overOrderedOf, type LatestBoard } from "@/lib/counter/adapters/inventory-plain"
import { loadOffLists, loadSentOrders } from "@/lib/counter/adapters/sent-orders"
import { NO_VENDOR } from "@/lib/counter/draft-orders"
import { orderDoubtSay, orderUnsizedSay, runningLow, type OrderBoard } from "@/lib/counter/inventory-home"
import { qtyWords, storeAccent } from "@/lib/counter/inventory-plain"
import { orderMoney, startQty, type AskedRow, type OrderLine, type OrderPage, type Pictured, type StoreOrder } from "@/lib/counter/order-page"
import type { SectionData } from "@/lib/counter/section-data"
import { onTheWay, type SentView } from "@/lib/counter/sent-orders"
import type { SupplyRow } from "@/lib/checks/supply-words"
import { weekdayDay } from "@/lib/counter/when"
import { classify, guardSection, type StreamedSections } from "./types"

/**
 * To order, every store in one page (owner-approved wireframe, 2026-12-26).
 * One load for all of them, each part saved under the inventory version
 * (`saved`) except what crew asked for, which shows the moment it is written.
 * No figure is worked out here: the amounts are the draft's
 * (`loadOrderBoard`), what is left off is To order's own rules
 * (`overOrderedOf`, `runningLow`, `onTheWay`), and a store picked in the
 * switch is a filter over this.
 *
 * Tenancy: every loader takes `accountId` and filters by it.
 */
export type OrderPageSections = { page: SectionData<OrderPage | null> }

export function getOrderPageSectionPromises({ accountId }: { accountId: string }): StreamedSections<OrderPageSections> {
  return {
    page: guardSection(
      classify(() => loadOrderPage(accountId), { retryAction: "inventory.order", isEmpty: (d) => d === null, emptyReason: "no_stores" }),
      "inventory.order",
    ),
  }
}

export async function loadOrderPage(accountId: string): Promise<OrderPage | null> {
  const [board, latest, sent, offLists, supplies] = await Promise.all([
    saved("order", accountId, () => loadOrderBoard(accountId)),
    loadSavedLatest(accountId),
    loadSentOrders(accountId),
    loadOffLists(accountId),
    loadCrewSupplies(accountId),
  ])
  return board && orderPageOf({ board, latest, sent, offLists, supplies })
}

/** The page from its reads. Pure. */
export function orderPageOf({ board, latest, sent, offLists, supplies }: {
  board: OrderBoard
  latest: LatestBoard | null
  sent: ReadonlyArray<SentView>
  offLists: Record<string, string[]>
  supplies: ReadonlyArray<SupplyRow>
}): OrderPage {
  const overBy = overOrderedOf(latest)
  const wayBy = onTheWay(sent)
  const pictures = new Map<string, Pictured>()
  for (const s of latest?.stores ?? []) for (const r of s.week?.rows ?? []) pictures.set(r.id, { rawName: r.rawName, hasPhoto: r.hasPhoto })
  for (const s of board.stores) for (const v of s.vendors) for (const r of v.rows) pictures.set(r.id, { rawName: r.rawName, hasPhoto: r.hasPhoto })

  const orders: StoreOrder[] = []
  const stores = board.stores.map((s, i) => {
    const low = new Set(s.vendors.flatMap((v) => v.rows.filter(runningLow).map((r) => r.id)))
    const way = wayBy.get(s.id) ?? new Map<string, unknown>()
    const over = (overBy.get(s.id) ?? []).filter((r) => !low.has(r.id))
    const off = new Set([...over.map((r) => r.id), ...way.keys()])
    for (const v of s.vendors) {
      const lines = v.rows.filter((r) => !off.has(r.id)).map(lineOf)
      if (lines.length === 0) continue
      const vendor = v.vendor === NO_VENDOR ? null : v.vendor
      orders.push({ key: `${s.id}:${vendor ?? ""}`, storeId: s.id, vendor, leadDays: v.leadDays, leadSet: v.leadSet, sendIn: Math.min(...lines.map((l) => l.sendIn)), lines })
    }
    return {
      store: { id: s.id, name: s.name, accent: storeAccent(i) },
      doubt: orderDoubtSay(board, s),
      open: s.open,
      unsized: orderUnsizedSay(s),
      over: over.filter((r) => !way.has(r.id)).map((r) => r.name),
      onWay: [...new Set(s.vendors.flatMap((v) => v.rows.filter((r) => way.has(r.id)).map((r) => r.name)))],
      offList: offLists[s.id] ?? [],
    }
  })
  const worth = new Map(orders.map((o) => [o.key, orderMoney(o.lines, startQty).dollars ?? 0]))
  orders.sort((a, b) => Math.min(a.sendIn, 2) - Math.min(b.sendIn, 2) || worth.get(b.key)! - worth.get(a.key)! || a.key.localeCompare(b.key))

  return {
    today: board.today,
    stores,
    orders,
    sent: sent.map((s) => ({ ...s, items: s.items.map((i) => ({ ...i, ...(pictures.get(i.id) ?? { rawName: i.name, hasPhoto: false }) })) })),
    asked: supplies.map((r): AskedRow => ({ ...r, last: lastLeft(latest, r) })),
  }
}

/** Only what the page prints goes to the browser. */
function lineOf(r: OrderBoard["stores"][number]["vendors"][number]["rows"][number]): OrderLine {
  return {
    id: r.id, name: r.name, rawName: r.rawName, hasPhoto: r.hasPhoto, onHand: r.onHand, perDay: r.perDay, order: r.order, counted: r.counted, partial: r.partial,
    cases: r.cases, orderQty: r.orderQty, buy: r.buy, eachDollars: r.eachDollars, daysLeft: r.daysLeft, startDay: r.startDay, spare: r.spare, urgent: r.urgent, sendIn: r.sendIn,
    ...(r.out ? { out: true as const } : {}),
  }
}

/** What the store's latest inventory found of it, from the board already read. */
function lastLeft(latest: LatestBoard | null, r: SupplyRow): AskedRow["last"] {
  const at = r.ingredientId ? latest?.stores.find((s) => s.store.id === r.storeId) : undefined
  const row = at?.week?.rows.find((x) => x.id === r.ingredientId)
  if (!at?.last || !row?.unit || row.figs.left === null) return null
  return { left: qtyWords(row.figs.left, row.unit), day: weekdayDay(new Date(at.last.doneAt)) }
}
