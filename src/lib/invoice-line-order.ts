import type { Prisma } from "@/generated/prisma/client"

/**
 * The orders every costing read sorts by, shared with `batchCanonicalCosts`
 * so the detail page and the lists pick the same row. Each ends on a unique
 * column, so a choice between rows never depends on the order Postgres
 * happens to return them in (until 2026-12 none of these reads said).
 *
 * Invoice lines: newest invoice date first. Lines dated the same day (the
 * column is a date) come from the invoice that reached us last first
 * (`createdAt`), then by invoice id, then in line order on the invoice.
 */
export const INVOICE_LINE_ORDER = [
  { invoice: { invoiceDate: "desc" } },
  { invoice: { createdAt: "desc" } },
  { invoice: { id: "desc" } },
  { lineNumber: "asc" },
  { id: "asc" },
] satisfies Prisma.InvoiceLineItemOrderByWithRelationInput[]
