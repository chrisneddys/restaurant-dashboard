"use server"

import { hasOwnerAccess } from "@/lib/auth"
import { getSession, requireOwnerStore } from "@/lib/auth-scope"
import {
  loadItemDetail, loadSheet,
  type ItemDetail, type Sheet,
} from "@/lib/counter/adapters/inventory-plain"

/**
 * What Inventory made plain loads only when it is opened (docs/query-rules.md
 * 6, the owner's "it must be fast"): an item's week by week and the other
 * stores, Past weeks and one inventory's sheet as typed. None of it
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

/** One finished inventory exactly as typed, beside the one before it. */
export async function openSheet(input: { storeId: string; countId: string }): Promise<Loaded<Sheet>> {
  return run(input.storeId, (accountId) => loadSheet(accountId, input.storeId, input.countId))
}
