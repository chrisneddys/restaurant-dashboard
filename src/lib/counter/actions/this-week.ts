"use server"

import { hasOwnerAccess } from "@/lib/auth"
import { getSession, requireOwnerStore } from "@/lib/auth-scope"
import type { Loaded } from "@/lib/counter/actions/inventory-plain"
import { loadLive, loadWeekStores } from "@/lib/counter/adapters/this-week"
import type { LiveView, WeekStores } from "@/lib/counter/this-week"
import { isWeekStartDay } from "@/lib/inventory/count-week"

/**
 * What This week reads after it is on screen: another week, at every store,
 * and an inventory while it is being entered. Owners only, by the session's
 * own account. Reads only: nothing here writes.
 */

const SIGNED_OUT = "You are signed out. Sign in again to see this."
const FAILED = "This did not load. Try again."

async function run<T>(what: string, load: (accountId: string) => Promise<T | null>): Promise<Loaded<T>> {
  try {
    const session = await getSession()
    if (!session?.user || !hasOwnerAccess(session.user.role)) return { ok: false, error: SIGNED_OUT }
    const data = await load(session.user.accountId)
    return data === null ? { ok: false, error: FAILED } : { ok: true, data }
  } catch (err) {
    console.error(`[inventory this week] ${what} failed`, err)
    return { ok: false, error: FAILED }
  }
}

/** The week starting on `week` (its Monday), at every store with an inventory to judge. */
export async function openWeek(input: { week: string }): Promise<Loaded<WeekStores>> {
  return run("a week", async (accountId) => (isWeekStartDay(input.week) ? loadWeekStores(accountId, input.week) : null))
}

/** A store's inventory for one week as it stands right now. */
export async function openLive(input: { storeId: string; week: string }): Promise<Loaded<LiveView>> {
  return run("an open inventory", async (accountId) => {
    if (!isWeekStartDay(input.week)) return null
    await requireOwnerStore(input.storeId)
    return loadLive(accountId, input.storeId, input.week)
  })
}
