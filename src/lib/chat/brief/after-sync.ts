import { after } from "next/server"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

/**
 * REBUILD THE ASK BRIEF WHEN A SYNC LANDS — so the next question is answered
 * from the new numbers in about a second instead of from the old ones while
 * a rebuild runs behind it.
 *
 * Called by the sync routes at the point their data changed, and it does its
 * work in `after()`, once the sync's response is on its way: a sync never
 * waits on, or fails because of, a brief.
 *
 * WHICH ACCOUNTS. `accountId` is the tenancy boundary, and the brief is per
 * account, so the set is decided the way each sync decided what it touched:
 *   - an owner's manual sync names its own account — that one;
 *   - a per-store sync (Harri) names its store — that store's account;
 *   - an unscoped cron (Otter, every store) — every account with an Otter
 *     store, read off the same `OtterStore` table the sync iterated.
 *
 * The brief chain is loaded only inside the task (a dynamic import), so the
 * sync routes do not carry the brief builder and every chat tool in their
 * own bundle and their tests do not load it.
 */
export function refreshBriefsAfterSync(scope: { accountId: string | null; storeId?: string }): void {
  const task = async () => {
    try {
      const ids = await accountsFor(scope)
      if (ids.length === 0) return
      const { refreshBusinessBriefs } = await import("./cache")
      await refreshBusinessBriefs(ids)
    } catch (err) {
      logger.warn("[chat-brief] refresh after sync failed", err)
    }
  }
  try {
    after(task)
  } catch {
    // Outside a request (a script calling the sync directly): nothing to
    // outlive, and nobody asking — the next question rebuilds it.
  }
}

async function accountsFor(scope: { accountId: string | null; storeId?: string }): Promise<string[]> {
  if (scope.accountId) return [scope.accountId]
  if (scope.storeId) {
    const store = await prisma.store.findUnique({ where: { id: scope.storeId }, select: { accountId: true } })
    return store ? [store.accountId] : []
  }
  const rows = await prisma.otterStore.findMany({ select: { store: { select: { accountId: true } } } })
  return [...new Set(rows.map((r) => r.store.accountId))]
}
