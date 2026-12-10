import { prisma } from "@/lib/prisma"

/**
 * Each ingredient's vendor on the newest invoice that carried it, for one
 * store: one row per ingredient.
 *
 * Run-out and draft orders both need it. Draft orders used to read every
 * invoice line the store was ever billed for (2,645 rows on 2026-12-09) and
 * keep the first per ingredient (135); run-out had already moved to this
 * query. One function now, so the two cannot pick different vendors.
 *
 * `DESC NULLS FIRST` is the order the old Prisma read used
 * (`orderBy: { invoice: { invoiceDate: "desc" } }`, Postgres's default for a
 * descending sort), so the row kept per ingredient is the same row.
 *
 * Scoped by the invoice's account AND its store's account. Run-out filtered on
 * the first and draft orders on the second; they agree on every invoice today,
 * but nothing in the schema makes them, so the read takes both.
 */
export function loadLatestVendors(
  accountId: string,
  storeId: string,
): Promise<Array<{ canonicalIngredientId: string; vendorName: string }>> {
  return prisma.$queryRaw<Array<{ canonicalIngredientId: string; vendorName: string }>>`
    SELECT DISTINCT ON (l."canonicalIngredientId") l."canonicalIngredientId", i."vendorName"
    FROM "InvoiceLineItem" l
    JOIN "Invoice" i ON i."id" = l."invoiceId"
    JOIN "Store" s ON s."id" = i."storeId"
    WHERE i."storeId" = ${storeId}
      AND i."accountId" = ${accountId}
      AND s."accountId" = ${accountId}
      AND l."canonicalIngredientId" IS NOT NULL
    ORDER BY l."canonicalIngredientId", i."invoiceDate" DESC NULLS FIRST`
}
