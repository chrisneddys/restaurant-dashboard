import { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { batchedStoreRows } from "@/lib/counter/store-batch"
import { normalizeVendorName } from "@/lib/vendor-normalize"

/**
 * Each ingredient's vendor on the newest invoice that carried it, for one
 * store: one row per ingredient.
 *
 * Run-out and draft orders both need it. Draft orders used to read every
 * invoice line the store was ever billed for (2,645 rows on 2026-12-09) and
 * keep the first per ingredient (135); run-out had already moved to this
 * query. One function now, so the two cannot pick different vendors.
 *
 * A bill that was set aside is not a delivery, so it never decides the vendor,
 * and a bill with no date is used only when the item has no dated one.
 *
 * Scoped by the invoice's account AND its store's account. Run-out filtered on
 * the first and draft orders on the second; they agree on every invoice today,
 * but nothing in the schema makes them, so the read takes both.
 *
 * Stores asked for in the same render share one read (`batchedStoreRows`);
 * each caller gets its own store's rows, in the one-store order.
 */
export function loadLatestVendors(
  accountId: string,
  storeId: string,
): Promise<Array<{ canonicalIngredientId: string; vendorName: string }>> {
  return batchedStoreRows({
    group: `latest-vendors|${accountId}`,
    storeIds: [storeId],
    storeOf: (r) => r.storeId,
    load: (ids: string[]) => (ids.length === 1 ? readOne(accountId, ids[0]!) : readMany(accountId, ids)),
  }).then((rows) => rows.map((r) => ({ canonicalIngredientId: r.canonicalIngredientId, vendorName: normalizeVendorName(r.vendorName) })))
}

type VendorRow = { storeId: string; canonicalIngredientId: string; vendorName: string }

/** One store: the query this function always ran (with the store's id carried back). */
function readOne(accountId: string, storeId: string): Promise<VendorRow[]> {
  return prisma.$queryRaw<VendorRow[]>`
    SELECT DISTINCT ON (l."canonicalIngredientId") i."storeId", l."canonicalIngredientId", i."vendorName"
    FROM "InvoiceLineItem" l
    JOIN "Invoice" i ON i."id" = l."invoiceId"
    JOIN "Store" s ON s."id" = i."storeId"
    WHERE i."storeId" = ${storeId}
      AND i."accountId" = ${accountId}
      AND s."accountId" = ${accountId}
      AND i."status" <> 'REJECTED'
      AND l."canonicalIngredientId" IS NOT NULL
    ORDER BY l."canonicalIngredientId", i."invoiceDate" DESC NULLS LAST`
}

/**
 * Several stores asked for in the same render (run-out and draft orders ask
 * store by store): the same newest-invoice pick per (store, ingredient), in
 * one read. Within a store the rows come back in the one-store order.
 */
function readMany(accountId: string, storeIds: string[]): Promise<VendorRow[]> {
  return prisma.$queryRaw<VendorRow[]>(Prisma.sql`
    SELECT DISTINCT ON (i."storeId", l."canonicalIngredientId") i."storeId", l."canonicalIngredientId", i."vendorName"
    FROM "InvoiceLineItem" l
    JOIN "Invoice" i ON i."id" = l."invoiceId"
    JOIN "Store" s ON s."id" = i."storeId"
    WHERE i."storeId" IN (${Prisma.join(storeIds)})
      AND i."accountId" = ${accountId}
      AND s."accountId" = ${accountId}
      AND i."status" <> 'REJECTED'
      AND l."canonicalIngredientId" IS NOT NULL
    ORDER BY i."storeId", l."canonicalIngredientId", i."invoiceDate" DESC NULLS LAST`)
}
