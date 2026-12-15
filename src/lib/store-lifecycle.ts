import type { LifecycleStage } from "@/generated/prisma/client"

/**
 * Shared reading of `Store.lifecycleStage`.
 *
 * Today and P&L already treat pre-open stores correctly ("PRE-OPEN · NO SERVICE
 * YET", "1 operational · 2 pre-open"), but Inventory defaulted its store picker
 * to whichever store sorted first — a store under construction — and rendered
 * 76 ingredients of `NO SIGNAL`, while COGS and the Stores directory showed the
 * same stores as "clean" and "ACTIVE". These helpers give every surface one
 * definition so a store that has never served a customer never reads as healthy.
 */

/** Anything carrying a lifecycle stage — Store rows, COGS overview rows, etc. */
interface StoreLifecycleLike {
  lifecycleStage: LifecycleStage
}

/** A store that is trading, or at least expected to have data. */
export function isOperational(store: StoreLifecycleLike): boolean {
  return store.lifecycleStage !== "pre_open"
}

/** A store row as the sync jobs see it: active flag plus lifecycle stage. */
interface StoreSyncCandidate extends StoreLifecycleLike {
  isActive: boolean
}

/**
 * Should a scheduled sync spend a request — or a whole GitHub Actions matrix
 * job — on this store?
 *
 * `isActive` alone was the rule everywhere, and it is not enough: Glendale and
 * Van Nuys are `isActive` but `pre_open`, so between them they consumed two of
 * the three Otter Daily Sync matrix jobs every four hours, plus a share of
 * every orders/hourly/drain run, to fetch zero rows. Thirty days of history
 * confirms it — every OtterDailySummary and OtterOrder row in that window
 * belongs to Hollywood.
 *
 * A pre-open store has never served a customer, so upstream has nothing to
 * give us. When one opens, the documented ops flip (`pre_open` →
 * `warming_up`, see Store.lifecycleStage) turns its syncs back on with no code
 * change.
 *
 * Every Otter job resolves its store set through this one predicate so the
 * rule cannot drift between them.
 */
export function shouldSyncStore(store: StoreSyncCandidate): boolean {
  return store.isActive && isOperational(store)
}
