"use server"

import { revalidatePath } from "next/cache"
import {
  clearInvoiceStore,
  setInvoiceIsReturn,
  setInvoiceReviewDecision,
  setInvoiceStore,
  setNoChargeAnswer,
  setPastDueHandled,
} from "@/app/actions/invoice-actions"

/**
 * Invoices, the invoice pages and the review counts on them, desk and phone.
 * The underlying actions bust only the Redis tags, which re-render nothing, so
 * each write here revalidates the section itself and the clients need no
 * router.refresh() on top.
 */
function revalidateInvoices() {
  revalidatePath("/dashboard/invoices", "layout")
  revalidatePath("/m/invoices", "layout")
  // A decided bill re-prices the items on it, and the plates made from them.
  for (const path of ["/dashboard/ingredients", "/dashboard/recipes", "/dashboard/menu/catalog"]) revalidatePath(path)
}

/**
 * The Counter layer's write path for one invoice — same shape as
 * `./store.ts`, `./recipe.ts`, `./stock-count.ts` and `./settings.ts`: a
 * `"use server"` module that the page client may import, wrapping the
 * `@/app/actions/*` module that it may not.
 *
 * Two decisions live here because they are the two things an owner can say
 * about an invoice they are looking at:
 *
 *   - **Is this document good?** — `resolveInvoiceReview`, which drains the
 *     REVIEW queue. See `setInvoiceReviewDecision` for what APPROVED and
 *     REJECTED mean and, more importantly, for what they deliberately do NOT
 *     do to the figures.
 *   - **Is this a credit rather than a bill?** — `markInvoiceReturn`, which
 *     flips the sign of the whole document. This one DOES rewrite the line
 *     items, and it is idempotent by construction.
 *
 * Both return the plain `{ ok }` union the Counter clients already branch on,
 * so neither leaks a Prisma type or a server-action import into the bundle.
 */
export async function resolveInvoiceReview(
  invoiceId: string,
  decision: "APPROVED" | "REJECTED" | "REVIEW",
): Promise<{ ok: true; status: string } | { ok: false; error: string }> {
  const result = await setInvoiceReviewDecision(invoiceId, decision)
  if (!result.ok) return { ok: false, error: result.reason }
  revalidateInvoices()
  return { ok: true, status: result.status }
}

export async function markInvoiceReturn(
  invoiceId: string,
  isReturn: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await setInvoiceIsReturn(invoiceId, isReturn)
  if (!result.ok) return { ok: false, error: result.reason }
  revalidateInvoices()
  return { ok: true }
}

/**
 * "Yes, Glendale" / "Different store" on Needs you: puts a held invoice in
 * the store the owner names and approves it. See `setInvoiceStore`.
 */
export async function confirmInvoiceStore(
  invoiceId: string,
  storeId: string,
): Promise<{ ok: true; settled: boolean } | { ok: false; error: string }> {
  const result = await setInvoiceStore(invoiceId, storeId)
  if (!result.ok) return { ok: false, error: result.reason }
  revalidateInvoices()
  return { ok: true, settled: result.settled }
}

/** Undo of a store picked for a bill that had none. See `clearInvoiceStore`. */
export async function undoInvoiceStore(invoiceId: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await clearInvoiceStore(invoiceId)
  if (!result.ok) return { ok: false, error: result.reason }
  revalidateInvoices()
  return { ok: true }
}

/** "Yes, free" / "No, not delivered" on goods at no charge; null is Undo. See `setNoChargeAnswer`. */
export async function answerNoCharge(
  invoiceId: string,
  lineId: string,
  arrived: boolean | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await setNoChargeAnswer(invoiceId, lineId, arrived)
  if (!result.ok) return { ok: false, error: result.reason }
  revalidateInvoices()
  return { ok: true }
}

/** "It's handled" on a vendor's past due notice; null is Undo. See `setPastDueHandled`. */
export async function handlePastDue(
  invoiceId: string,
  noticeAt: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const result = await setPastDueHandled(invoiceId, noticeAt)
  if (!result.ok) return { ok: false, error: result.reason }
  revalidateInvoices()
  return { ok: true }
}
