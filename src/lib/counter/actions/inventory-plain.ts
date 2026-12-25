"use server"

import { hasOwnerAccess } from "@/lib/auth"
import { getSession, requireOwnerStore } from "@/lib/auth-scope"
import { loadStoreOrderBoard, saved } from "@/lib/counter/adapters/inventory-home"
import {
  loadItemDetail, loadOverOrdered, loadPastWeeks, loadSheet,
  type ItemDetail, type PastWeek, type Sheet,
} from "@/lib/counter/adapters/inventory-plain"
import { loadOffList, loadSentOrders } from "@/lib/counter/adapters/sent-orders"
import { loadCrewSupplies } from "@/lib/counter/adapters/crew-supplies"
import type { SupplyRow } from "@/lib/checks/supply-words"
import { onTheWay, type SentView } from "@/lib/counter/sent-orders"
import { runningLow, type OrderBoard } from "@/lib/counter/inventory-home"

/**
 * What Inventory made plain loads only when it is opened (docs/query-rules.md
 * 6, the owner's "it must be fast"): an item's week by week and the other
 * stores, Past weeks, one inventory's sheet as typed, and To order. None of it
 * is read with the page. Each checks the session, owner access and that the
 * store is on the account, then reads by the account (`accountId`, the
 * tenancy boundary). Reads only: nothing here writes.
 */

export type Loaded<T> = { ok: true; data: T } | { ok: false; error: string }

const SIGNED_OUT = "You are signed out. Sign in again to see this."
const NOT_HERE = "That store is not on this account."
const FAILED = "This did not load. Try again."

async function owner(storeId: string): Promise<{ accountId: string } | string> {
  const session = await getSession()
  if (!session?.user) return SIGNED_OUT
  if (!hasOwnerAccess(session.user.role)) return SIGNED_OUT
  try {
    await requireOwnerStore(storeId)
  } catch {
    return NOT_HERE
  }
  return { accountId: session.user.accountId }
}

async function run<T>(storeId: string, load: (accountId: string) => Promise<T | null>): Promise<Loaded<T>> {
  try {
    const who = await owner(storeId)
    if (typeof who === "string") return { ok: false, error: who }
    const data = await load(who.accountId)
    return data === null ? { ok: false, error: FAILED } : { ok: true, data }
  } catch (err) {
    console.error("[inventory plain]", err)
    return { ok: false, error: FAILED }
  }
}

/** An item opened in place: its weeks, the same item at the other stores, and what was left as typed. */
export async function openItem(input: { storeId: string; ingredientId: string; week: string | null }): Promise<Loaded<ItemDetail>> {
  return run(input.storeId, (accountId) => loadItemDetail(accountId, input.storeId, input.ingredientId, input.week))
}

/** Past weeks: every inventory week of the store, newest first. */
export async function openPastWeeks(input: { storeId: string }): Promise<Loaded<PastWeek[]>> {
  return run(input.storeId, (accountId) => loadPastWeeks(accountId, input.storeId))
}

/** One finished inventory exactly as typed, beside the one before it. */
export async function openSheet(input: { storeId: string; countId: string }): Promise<Loaded<Sheet>> {
  return run(input.storeId, (accountId) => loadSheet(accountId, input.storeId, input.countId))
}

export type OrderLoad = {
  board: OrderBoard
  /** Every item left off the draft: over-ordered, or on an order already sent. */
  offIds: string[]
  overNames: string[]
  sent: SentView[]
  /** Items recipes use that are not on the inventory list. */
  offList: string[]
  supplies: SupplyRow[]
}

/** To order: the store's draft, what is left off it and why, the orders sent, and what crew wrote they need. */
export async function openOrder(input: { storeId: string }): Promise<Loaded<OrderLoad>> {
  return run(input.storeId, async (accountId) => {
    const [board, overBy, supplies, allSent, offList] = await Promise.all([
      saved(`order:${input.storeId}`, accountId, () => loadStoreOrderBoard(accountId, input.storeId)),
      loadOverOrdered(accountId),
      loadCrewSupplies(accountId, input.storeId),
      loadSentOrders(accountId),
      loadOffList(accountId, input.storeId),
    ])
    if (!board) return null
    const low = new Set(board.stores.flatMap((s) => (s.id === input.storeId ? s.vendors.flatMap((v) => v.rows.filter(runningLow).map((r) => r.id)) : [])))
    const over = (overBy.get(input.storeId) ?? []).filter((r) => !low.has(r.id))
    const sent = allSent.filter((s) => s.storeId === input.storeId)
    const way = onTheWay(sent).get(input.storeId) ?? new Map<string, unknown>()
    return {
      board, sent, offList, supplies,
      offIds: [...new Set([...over.map((r) => r.id), ...way.keys()])],
      overNames: over.filter((r) => !way.has(r.id)).map((r) => r.name),
    }
  })
}
