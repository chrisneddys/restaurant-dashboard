// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import "server-only"
import { getSession } from "@/lib/auth-scope"
import { hasOwnerAccess } from "@/lib/auth"
import type { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { businessQueryDate } from "@/lib/counter/business-date"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import { heldReasons, isFreeLine, noChargeAnswers, NO_CHARGE } from "@/lib/counter/no-charge"
import { PAST_DUE_HANDLED } from "@/lib/counter/past-due"
import { bustTags, cached, stableKey } from "@/lib/cache/cached"
import { matchNewLineItems } from "@/lib/ingredient-matching"
import { recostInvoiceItems } from "@/lib/withdraw-auto-link"
import { approvedBillDate } from "@/lib/invoice-approve-date"
import type { InvoiceKpis } from "@/types/invoice"
import { logger } from "@/lib/logger"
import { tieOut } from "@/lib/invoice-charges"
import type { ReviewReason } from "@/lib/invoice-sanity"
import { asksWhichCopy, copiesOf, storedReasons } from "@/lib/bill-copies"
import { correctedOriginal, invoiceIdentityKey, loadBillsByNumber } from "@/lib/invoice-identity"
import { refreshBriefsAfterSync } from "@/lib/chat/brief/after-sync"

function isoToStartOfDay(iso: string): Date {
  return new Date(`${iso}T00:00:00`)
}

function isoToEndOfDay(iso: string): Date {
  return new Date(`${iso}T23:59:59.999`)
}

export async function getInvoiceSummary(options?: {
  storeId?: string
  days?: number
  startDate?: string
  endDate?: string
}): Promise<InvoiceKpis> {
  const session = await getSession()
  if (!session?.user) {
    return {
      totalSpend: 0, invoiceCount: 0, avgInvoiceTotal: 0,
      pendingReviewCount: 0, pendingReviewTotal: 0, vendorCount: 0,
      spendByVendor: [], spendByCategory: [],
    }
  }
  const accountId = session.user.accountId

  return cached(
    `inv:account:${accountId}:${stableKey(options ?? {})}`,
    300,
    ["invoices", `account:${accountId}`],
    async () => {
  const { storeId, days, startDate, endDate } = options ?? {}

  // Refused and duplicate copies are not bills.
  const where: any = { accountId, status: { not: "REJECTED" } }
  if (storeId) where.storeId = storeId
  if (startDate && endDate) {
    where.invoiceDate = {
      gte: isoToStartOfDay(startDate),
      lte: isoToEndOfDay(endDate),
    }
  } else if (days) {
    // Calendar-aligned window: N full days ending today at 23:59:59.999,
    // so the "days: 30" home KPI matches the invoices page's "month" preset
    // which spans the last 29 days + today (also 30 calendar days inclusive).
    // Also bounds-above now() so future-dated rows don't silently inflate the total.
    // "Today" is the stores' day, not the server's.
    const today = businessQueryDate(new Date())
    where.invoiceDate = {
      gte: new Date(today.getTime() - (days - 1) * 86_400_000),
      lte: new Date(today.getTime() + 86_400_000 - 1),
    }
  }

  // One groupBy across vendors avoids pulling every matching invoice row
  // out of Postgres just to sum + bucket them in JS. For owners with
  // hundreds of vendors and thousands of invoices, this is the difference
  // between a multi-MB result and a few KB.
  const [vendorGroups, pendingReview, lineItems] = await Promise.all([
    prisma.invoice.groupBy({
      by: ["vendorName"],
      where,
      _sum: { totalAmount: true },
      _count: { _all: true },
    }),
    prisma.invoice.aggregate({
      where: { ...where, status: "REVIEW" },
      _count: { _all: true },
      // The dollar value of what is held. It is not missing from COGS — COGS
      // is recipe cost × sales — but none of its lines price an ingredient
      // until it is verified (`isLinePriceable`), and the overview says so.
      _sum: { totalAmount: true },
    }),
    prisma.invoiceLineItem.findMany({
      where: { invoice: where },
      select: { category: true, extendedPrice: true },
    }),
  ])

  const totalSpend = vendorGroups.reduce(
    (sum, g) => sum + (g._sum.totalAmount ?? 0),
    0,
  )
  const invoiceCount = vendorGroups.reduce((sum, g) => sum + g._count._all, 0)
  const avgInvoiceTotal = invoiceCount > 0 ? totalSpend / invoiceCount : 0

  // groupBy runs on the raw vendorName, so the same supplier arriving under two
  // invoice templates ("Vitco Foodservice" / "VITCO FOOD SERVICE") produced two
  // bars on the chart and inflated the unique-vendor count. Merge on the
  // canonical name — the same normaliser the ingredient matcher already uses.
  const byCanonicalVendor = new Map<string, number>()
  for (const g of vendorGroups) {
    const key = normalizeVendorName(g.vendorName)
    byCanonicalVendor.set(
      key,
      (byCanonicalVendor.get(key) ?? 0) + (g._sum.totalAmount ?? 0),
    )
  }
  const vendorCount = byCanonicalVendor.size

  const spendByVendor = [...byCanonicalVendor.entries()]
    .map(([vendor, total]) => ({ vendor, total }))
    .sort((a, b) => b.total - a.total)
    .slice(0, 10)

  // Spend by category
  const categoryMap: Record<string, number> = {}
  for (const li of lineItems) {
    const cat = li.category ?? "Other"
    categoryMap[cat] = (categoryMap[cat] ?? 0) + li.extendedPrice
  }
  const spendByCategory = Object.entries(categoryMap)
    .map(([category, total]) => ({ category, total }))
    .sort((a, b) => b.total - a.total)

  return {
    totalSpend,
    invoiceCount,
    avgInvoiceTotal,
    pendingReviewCount: pendingReview._count._all,
    pendingReviewTotal: pendingReview._sum.totalAmount ?? 0,
    vendorCount,
    spendByVendor,
    spendByCategory,
  }
    },
  )
}

/**
 * Toggle an invoice between regular-purchase and return/credit-memo.
 *
 * When `isReturn` flips, the header's amounts are rewritten with
 * `Math.abs(...) * (isReturn ? -1 : 1)` and the lines turn over together when
 * they add up to the other sign. Toggling twice comes back to where it
 * started, credit lines inside a bill included, and an accidental
 * double-click changes nothing. Canonical ingredient costs are re-derived for any
 * affected ingredient so unit-price history stays consistent.
 *
 * Owner-only. Returns `{ ok: true }` on success, `{ ok: false, reason }` for
 * permission/lookup failures.
 */
export async function setInvoiceIsReturn(
  invoiceId: string,
  isReturn: boolean,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const session = await getSession()
  if (!session?.user) return { ok: false, reason: "unauthenticated" }
  if (!hasOwnerAccess(session.user.role)) return { ok: false, reason: "forbidden" }
  const accountId = session.user.accountId

  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, accountId },
    select: {
      id: true,
      isReturn: true,
      totalAmount: true,
      subtotal: true,
      taxAmount: true,
    },
  })
  if (!invoice) return { ok: false, reason: "not-found" }
  if (invoice.isReturn === isReturn) return { ok: true }

  const sign = isReturn ? -1 : 1

  await prisma.$transaction([
    prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        isReturn,
        totalAmount: Math.abs(invoice.totalAmount) * sign,
        subtotal: invoice.subtotal === null ? null : Math.abs(invoice.subtotal) * sign,
        taxAmount: invoice.taxAmount === null ? null : Math.abs(invoice.taxAmount) * sign,
      },
    }),
    // Every line in one statement (it was one UPDATE per line). unitPrice
    // stays positive — only quantity and extendedPrice flip. All of them turn
    // over together, and only when they add up to the wrong side: a bill can
    // carry its own credit line, which has to stay opposite the rest (#485),
    // and a paper can be marked a return while its goods still read positive.
    prisma.$executeRaw`
      UPDATE "InvoiceLineItem" SET
        "quantity" = -"quantity",
        "extendedPrice" = -"extendedPrice"
      WHERE "invoiceId" = ${invoice.id}
        AND (
          SELECT COALESCE(SUM("extendedPrice"), 0) FROM "InvoiceLineItem" WHERE "invoiceId" = ${invoice.id}
        ) * ${sign}::float8 < 0`,
  ])

  // Re-derive canonical cost for any matched ingredient touched by this
  // invoice — toggling the sign can change which line is "most recent" or
  // make a previously-skipped line eligible.
  await recostInvoiceItems(accountId, invoice.id)

  await bustTags(["invoices", `account:${accountId}`])
  // The chat answers "latest invoice" from its brief: rebuild it now.
  refreshBriefsAfterSync({ accountId })
  return { ok: true }
}

/**
 * Resolve an invoice sitting in REVIEW.
 *
 * ## Why this action exists
 *
 * `Invoice.status` has carried APPROVED and REJECTED since the enum was
 * written, and `PATCH /api/invoices/[id]` has been able to set them for just
 * as long. No screen has ever called it. The sync routes an invoice to REVIEW
 * whenever `src/lib/invoice-sanity.ts` finds something it cannot vouch for,
 * writes the `reviewReasons` explaining why, and the owner's only recourse
 * was to read the explanation and close the tab. **A queue nothing can drain
 * is not a queue, it is a list of complaints**, and this account has been
 * accumulating one.
 *
 * ## What a decision means
 *
 * APPROVED is the owner overriding the sanity check: the numbers are right,
 * count them. REJECTED is the owner agreeing the document is bad: the totals
 * are wrong, or it is a duplicate, or it never should have been ingested.
 *
 * Neither writes to the line items. That is deliberate and it is the
 * difference between this and `setInvoiceIsReturn`, which flips signs on the
 * whole document: a review decision is a judgement ABOUT the record, not an
 * edit OF it, so the extracted figures stay exactly as the model read them
 * and the decision is recoverable by setting the status back.
 *
 * `matchedAt` is stamped on APPROVED to match what the REST route already
 * does, so the two paths cannot leave the column in different states.
 *
 * ## What still counts
 *
 * REJECTED invoices are left out of spend: Vendors, a vendor's own page,
 * Operations and the AI's invoice look-ups all read `status: { not:
 * "REJECTED" }` (2026-12-23), and `src/lib/counter/purchases.ts` leaves them
 * out of what was bought. A rejected copy is usually a duplicate, so counting
 * it reported the same delivery twice. A new spend query needs the same filter.
 *
 * ## Copies of one bill (#555)
 *
 * A corrected copy and the bill it corrects are linked (`bill-copies.ts`).
 * Counting one of a group sets the counted one aside in the same save, so two
 * are never both counted. Setting aside a copy that already is means "not this
 * one", and it stops asking; with none of them counted it means "count
 * neither".
 */
export async function setInvoiceReviewDecision(
  invoiceId: string,
  decision: "APPROVED" | "REJECTED" | "REVIEW",
): Promise<{ ok: true; status: string } | { ok: false; reason: string }> {
  const session = await getSession()
  if (!session?.user) return { ok: false, reason: "unauthenticated" }
  if (!hasOwnerAccess(session.user.role)) return { ok: false, reason: "forbidden" }
  const accountId = session.user.accountId

  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, accountId },
    select: {
      id: true,
      status: true,
      storeId: true,
      invoiceDate: true,
      emailReceivedAt: true,
      reviewReasons: true,
      invoiceNumber: true,
      vendorName: true,
      totalAmount: true,
      isReturn: true,
      lineItems: { select: { extendedPrice: true } },
    },
  })
  if (!invoice) return { ok: false, reason: "not-found" }
  // A bill set aside may be one of several copies: only one of them counts.
  const copies = invoice.status === "REJECTED" ? await otherCopies(accountId, invoice) : []
  const counted = copies.filter((c) => c.status !== "REJECTED")
  if (invoice.status === "REJECTED" && decision === "REJECTED") {
    // With another copy counted this answers for this one. With none, it says count neither.
    const own = { id: invoice.id, reasons: storedReasons(invoice.reviewReasons) }
    const answered = (counted.length > 0 ? [own] : [own, ...copies]).filter((c) => c.reasons.some(asksWhichCopy))
    if (answered.length > 0) {
      await prisma.$transaction(
        answered.map((c) =>
          prisma.invoice.update({
            where: { id: c.id },
            data: { reviewReasons: c.reasons.map((r) => (asksWhichCopy(r) ? { ...r, settled: true } : r)) as unknown as Prisma.InputJsonValue },
          }),
        ),
      )
      await bustTags(["invoices", `account:${accountId}`])
    }
    return { ok: true, status: invoice.status }
  }
  if (invoice.status === decision) return { ok: true, status: invoice.status }
  // Approving counts the bill, and a bill with no store counts nowhere.
  if (decision === "APPROVED" && invoice.storeId === null) return { ok: false, reason: "no-store" }
  // Moved out of junk, a message comes in again as a new one and is counted then.
  // The same bill may also have come from the vendor while a new sender's copy was held.
  // Picking one of two linked copies swaps them below, so that is not counting twice.
  if (decision !== "REJECTED" && counted.length === 0 && (await alreadyCounted(accountId, invoice))) return { ok: false, reason: "already-counted" }

  const save = prisma.invoice.update({
    where: { id: invoice.id },
    data: {
      status: decision,
      ...(decision === "APPROVED" ? { matchedAt: new Date(), ...approvedBillDate(invoice) } : {}),
    },
    select: { status: true },
  })
  let updated: { status: string }
  if (counted.length > 0) {
    const replaced: ReviewReason = {
      kind: "replaced_bill",
      message: "Another copy of this bill is counted instead.",
      otherBillId: invoice.id,
    }
    ;[updated] = await prisma.$transaction([
      save,
      ...counted.map((c) =>
        prisma.invoice.update({
          where: { id: c.id },
          data: {
            status: "REJECTED",
            reviewReasons: [replaced, ...c.reasons.filter((r) => r.otherBillId !== invoice.id)] as unknown as Prisma.InputJsonValue,
          },
        }),
      ),
    ])
  } else {
    updated = await save
  }
  if (invoice.status === "REJECTED") {
    // A bill set aside by the sync was never matched to ingredients, so it is
    // matched now, before the other copy's prices are taken away. A failure is
    // retried by the next sync.
    try {
      await matchNewLineItems(accountId, [invoice.id])
    } catch (err) {
      logger.error("[invoice-review] matching a bill's lines failed", err)
    }
  }
  for (const c of counted) await recostInvoiceItems(accountId, c.id)
  await recostInvoiceItems(accountId, invoice.id)

  await bustTags(["invoices", `account:${accountId}`])
  // The chat answers "latest invoice" from its brief: rebuild it now.
  refreshBriefsAfterSync({ accountId })
  return { ok: true, status: updated.status }
}

/** The other copies of a bill, by the links between them. */
async function otherCopies(accountId: string, invoice: { id: string; invoiceNumber: string | null; reviewReasons: unknown }) {
  const own = storedReasons(invoice.reviewReasons)
  const named = own.flatMap((r) => (r.otherBillId ? [r.otherBillId] : []))
  const number = invoice.invoiceNumber?.trim() ? [{ invoiceNumber: invoice.invoiceNumber }] : []
  if (named.length === 0 && number.length === 0) return []
  const rows = await prisma.invoice.findMany({
    where: { accountId, id: { not: invoice.id }, OR: [{ id: { in: named } }, ...number] },
    select: { id: true, status: true, reviewReasons: true },
  })
  const all = rows.map((r) => ({ id: r.id, status: r.status as string, reasons: storedReasons(r.reviewReasons) }))
  return copiesOf(invoice.id, [{ id: invoice.id, status: "REJECTED", reasons: own }, ...all])
}

/** Whether a bill set aside as junk is counted already, from the same bill sent another way. */
async function alreadyCounted(
  accountId: string,
  invoice: Parameters<typeof correctedOriginal>[0] & { id: string; reviewReasons: unknown },
): Promise<boolean> {
  if (!storedReasons(invoice.reviewReasons).some((r) => r.kind === "junk_mail" || r.kind === "new_sender")) return false
  const key = invoiceIdentityKey({ ...invoice, invoiceDate: null })
  if (!key) return false
  const bills = (await loadBillsByNumber(accountId, [invoice.invoiceNumber])).filter((b) => b.id !== invoice.id)
  return bills.some((b) => invoiceIdentityKey({ ...b, invoiceDate: null }) === key) || correctedOriginal(invoice, bills) !== null
}

/** Reasons that naming the store answers. An owner who names one for a new sender's bill vouches for the sender. */
const STORE_QUESTIONS = new Set(["low_match_confidence", "no_store_match", "not_a_supplier"])

/**
 * Takes back the store an owner just gave a bill that had none (#450): back in
 * review with no store, so it can be picked again. Putting only the status
 * back would leave it in the wrong store's spend with nowhere to change it.
 */
export async function clearInvoiceStore(invoiceId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const session = await getSession()
  if (!session?.user) return { ok: false, reason: "unauthenticated" }
  if (!hasOwnerAccess(session.user.role)) return { ok: false, reason: "forbidden" }
  const accountId = session.user.accountId
  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, accountId, status: { not: "REJECTED" } },
    select: { id: true, reviewReasons: true },
  })
  if (!invoice) return { ok: false, reason: "not-found" }
  const reasons = Array.isArray(invoice.reviewReasons) ? invoice.reviewReasons : []
  await prisma.invoice.updateMany({
    where: { id: invoice.id, accountId, status: { not: "REJECTED" } },
    data: {
      storeId: null,
      status: "REVIEW",
      matchedAt: null,
      reviewReasons: [
        { kind: "no_store_match", message: "No store is set on this bill." },
        ...reasons,
      ] as Prisma.InputJsonValue,
    },
  })
  await recostInvoiceItems(accountId, invoice.id)
  await bustTags(["invoices", `account:${accountId}`])
  refreshBriefsAfterSync({ accountId })
  return { ok: true }
}

/**
 * Answers "which store is this?" for an invoice the sync held because the
 * delivery address only partly matched (`low_match_confidence`).
 *
 * The store must be one of the reader's own account's stores, and the invoice
 * must be the account's too: `accountId` is the tenancy boundary, the same
 * check `PATCH /api/invoices/[id]` makes. Confirming IS the review decision, so
 * the invoice is APPROVED in the same write (and `matchedAt` stamped, as
 * `setInvoiceReviewDecision` does). Only REVIEW invoices are moved this way:
 * a settled invoice changing store is a different question, asked on its page.
 *
 * A bill with NO store (#450) takes the store whatever else is wrong with it,
 * because no page of a single store shows it until it has one. It is approved
 * only when the store was the whole question; with a line the sync could not
 * price it is MATCHED, so that line still sets no price; held for anything
 * else, it stays in review (`settled: false`).
 */
export async function setInvoiceStore(
  invoiceId: string,
  storeId: string,
): Promise<{ ok: true; storeId: string; settled: boolean } | { ok: false; reason: string }> {
  const session = await getSession()
  if (!session?.user) return { ok: false, reason: "unauthenticated" }
  if (!hasOwnerAccess(session.user.role)) return { ok: false, reason: "forbidden" }
  const accountId = session.user.accountId

  const [invoice, store] = await Promise.all([
    prisma.invoice.findFirst({
      where: { id: invoiceId, accountId },
      select: {
        id: true,
        status: true,
        storeId: true,
        reviewReasons: true,
        invoiceDate: true,
        emailReceivedAt: true,
        subtotal: true,
        taxAmount: true,
        totalAmount: true,
        lineItems: { select: { productName: true, sku: true, extendedPrice: true } },
      },
    }),
    prisma.store.findFirst({ where: { id: storeId, accountId }, select: { id: true } }),
  ])
  if (!invoice) return { ok: false, reason: "not-found" }
  if (!store) return { ok: false, reason: "store-not-found" }
  if (invoice.status !== "REVIEW") return { ok: false, reason: "not-in-review" }
  // Only the store question is answered here. An invoice held for anything
  // else, or whose lines do not tie out, is approved on its own page, where
  // the Approve gate can say why it is locked.
  const reasons = heldReasons(invoice.reviewReasons)
  const answers = (Array.isArray(invoice.reviewReasons) ? invoice.reviewReasons : []).filter((r) => !reasons.includes(r))
  let next: { status: "APPROVED" | "MATCHED" | "REVIEW"; reviewReasons?: Prisma.InputJsonValue } = { status: "APPROVED" }
  if (invoice.storeId === null) {
    const kindOf = (r: unknown) => (r && typeof r === "object" && "kind" in r ? String(r.kind) : "unknown")
    const left = reasons.filter((r) => !STORE_QUESTIONS.has(kindOf(r)))
    const notes = left.every((r) => ["line_math", "pack_shape"].includes(kindOf(r)))
    const status =
      reasons.length === 0 || !notes || !tieOut(invoice.lineItems, invoice).reconciles
        ? "REVIEW"
        : left.length > 0
          ? "MATCHED"
          : "APPROVED"
    next = { status, reviewReasons: [...left, ...answers] as Prisma.InputJsonValue }
  } else {
    const storeOnly =
      reasons.length > 0 &&
      reasons.every((r) => !!r && typeof r === "object" && "kind" in r && r.kind === "low_match_confidence")
    if (!storeOnly) return { ok: false, reason: "not-store-only" }
    if (!tieOut(invoice.lineItems, invoice).reconciles) return { ok: false, reason: "does-not-tie-out" }
  }

  // Conditional on REVIEW in the write itself, so a reject from another tab
  // between the read and this write is not silently turned into an approval.
  const moved = await prisma.invoice.updateMany({
    where: { id: invoice.id, accountId, status: "REVIEW" },
    data: {
      storeId: store.id,
      ...next,
      matchedAt: new Date(),
      ...(next.status === "REVIEW" ? {} : approvedBillDate(invoice)),
    },
  })
  if (moved.count === 0) return { ok: false, reason: "not-in-review" }
  await recostInvoiceItems(accountId, invoice.id)

  await bustTags(["invoices", `account:${accountId}`])
  // The chat answers "latest invoice" from its brief: rebuild it now.
  refreshBriefsAfterSync({ accountId })
  return { ok: true, storeId: store.id, settled: next.status !== "REVIEW" }
}

/**
 * Whether goods a bill lists at no charge came (#572). `null` takes the answer
 * back. "No" sets the line's quantity to 0, so stock does not count it, and
 * every other answer puts back the quantity the bill prints. The line stays at
 * $0 throughout, so no spend or price moves.
 */
export async function setNoChargeAnswer(
  invoiceId: string,
  lineId: string,
  arrived: boolean | null,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const session = await getSession()
  if (!session?.user) return { ok: false, reason: "unauthenticated" }
  if (!hasOwnerAccess(session.user.role)) return { ok: false, reason: "forbidden" }
  if (arrived !== null && typeof arrived !== "boolean") return { ok: false, reason: "bad-answer" }
  const accountId = session.user.accountId

  const refused = await prisma.$transaction(async (tx) => {
    // Held for the read and the write: two people answering two lines of one bill must not lose an answer.
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${invoiceId} AND "accountId" = ${accountId} FOR UPDATE`
    const invoice = await tx.invoice.findFirst({
      where: { id: invoiceId, accountId, isReturn: false, status: { not: "REJECTED" } },
      select: {
        id: true,
        reviewReasons: true,
        lineItems: {
          where: { id: lineId },
          select: { id: true, lineNumber: true, productName: true, sku: true, quantity: true, unitPrice: true, extendedPrice: true },
        },
      },
    })
    const line = invoice?.lineItems[0]
    if (!invoice || !line) return "not-found"
    const before = noChargeAnswers(invoice.reviewReasons).get(line.id)
    const printed = before?.quantity ?? line.quantity
    if (!isFreeLine({ ...line, quantity: printed })) return "not-free"

    const others = storedReasons(invoice.reviewReasons).filter((r) => r.kind !== NO_CHARGE || r.lineId !== line.id)
    const answer: ReviewReason[] =
      arrived === null
        ? []
        : [
            {
              kind: NO_CHARGE,
              message: `Line ${line.lineNumber} at no charge: the owner said it ${arrived ? "arrived" : "did not arrive"}.`,
              lineId: line.id,
              arrived,
              quantity: printed,
            },
          ]
    await tx.invoice.update({ where: { id: invoice.id }, data: { reviewReasons: [...others, ...answer] as unknown as Prisma.InputJsonValue } })
    await tx.invoiceLineItem.update({ where: { id: line.id }, data: { quantity: arrived === false ? 0 : printed } })
    return null
  })
  if (refused) return { ok: false, reason: refused }
  await bustTags(["invoices", `account:${accountId}`])
  refreshBriefsAfterSync({ accountId })
  return { ok: true }
}

/**
 * The owner has dealt with a vendor's past due email (#586). `noticeAt` is the
 * notice they were looking at, so one that arrives later still asks; `null`
 * takes it back. No figure reads this.
 */
export async function setPastDueHandled(
  invoiceId: string,
  noticeAt: string | null,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const session = await getSession()
  if (!session?.user) return { ok: false, reason: "unauthenticated" }
  if (!hasOwnerAccess(session.user.role)) return { ok: false, reason: "forbidden" }
  const at = noticeAt === null ? null : typeof noticeAt === "string" ? new Date(noticeAt) : new Date(NaN)
  if (at && Number.isNaN(at.getTime())) return { ok: false, reason: "bad-answer" }
  const accountId = session.user.accountId

  const found = await prisma.$transaction(async (tx) => {
    // Held for the read and the write, as in `setNoChargeAnswer`: both keep their answer in one column.
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${invoiceId} AND "accountId" = ${accountId} FOR UPDATE`
    const invoice = await tx.invoice.findFirst({
      where: { id: invoiceId, accountId, isReturn: false, status: { not: "REJECTED" } },
      select: { id: true, reviewReasons: true },
    })
    if (!invoice) return false
    const others = storedReasons(invoice.reviewReasons).filter((r) => r.kind !== PAST_DUE_HANDLED)
    const handled: ReviewReason[] = at
      ? [{ kind: PAST_DUE_HANDLED, message: "The owner handled the vendor's past due notice.", noticeAt: at.toISOString() }]
      : []
    await tx.invoice.update({ where: { id: invoice.id }, data: { reviewReasons: [...others, ...handled] as unknown as Prisma.InputJsonValue } })
    return true
  })
  if (!found) return { ok: false, reason: "not-found" }
  await bustTags(["invoices", `account:${accountId}`])
  return { ok: true }
}
