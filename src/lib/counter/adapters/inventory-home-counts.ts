import { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { batchedStoreRows } from "@/lib/counter/store-batch"

/** A finished count: which one, and when. */
export type FinishedCount = { id: string; countedAt: Date }

type Row = FinishedCount & { storeId: string }

/**
 * A store's newest finished inventories, newest first: up to two.
 *
 * Inventory's home asks this of every store twice: Not accounted for compares
 * each store's last two inventories (`latestTwoCounts`), and To order starts
 * each store's draft from its last one (`loadDraftInputs`). That was a query
 * per store per caller, six on `/m/count` with three stores. Stores asked for
 * in the same render share one read (`batchedStoreRows`): one windowed query,
 * the newest two per store. A store read alone, and any call outside a
 * render, is the one-store query `latestTwoCounts` always ran.
 *
 * Filtered by the account (`store: { accountId }`) as well as the store.
 * Ties on `countedAt` are broken by the database, as the one-store query's
 * `orderBy` + `take` always left them.
 */
export function newestFinishedCounts(accountId: string, storeId: string): Promise<FinishedCount[]> {
  return batchedStoreRows({
    group: `newest-finished-counts|${accountId}`,
    storeIds: [storeId],
    storeOf: (r: Row) => r.storeId,
    load: (ids: string[]) => (ids.length === 1 ? readOne(accountId, ids[0]!) : readMany(accountId, ids)),
  }).then((rows) => rows.map((r) => ({ id: r.id, countedAt: r.countedAt })))
}

/** One store: the query `latestTwoCounts` always ran, the store's id carried back. */
export function readOne(accountId: string, storeId: string): Promise<Row[]> {
  return prisma.stockCount
    .findMany({
      where: { storeId, store: { accountId }, status: "COMPLETED" },
      orderBy: { countedAt: "desc" },
      take: 2,
      select: { id: true, countedAt: true },
    })
    .then((rows) => rows.map((r) => ({ ...r, storeId })))
}

/** Several stores: the same newest two of each, in one read, newest first within a store. */
export function readMany(accountId: string, storeIds: string[]): Promise<Row[]> {
  return prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT "id", "storeId", "countedAt"
    FROM (
      SELECT c."id", c."storeId", c."countedAt",
             ROW_NUMBER() OVER (PARTITION BY c."storeId" ORDER BY c."countedAt" DESC) AS rn
      FROM "StockCount" c
      JOIN "Store" s ON s."id" = c."storeId"
      WHERE c."storeId" IN (${Prisma.join(storeIds)})
        AND s."accountId" = ${accountId}
        AND c."status" = 'COMPLETED'
    ) t
    WHERE t.rn <= 2
    ORDER BY "storeId", "countedAt" DESC`)
}
