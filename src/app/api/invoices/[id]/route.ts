import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { approvedBillDate } from "@/lib/invoice-approve-date"
import { recostInvoiceItems } from "@/lib/withdraw-auto-link"
import { prisma } from "@/lib/prisma"
import type { InvoiceStatus } from "@/generated/prisma/client"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"
import { bustTags } from "@/lib/cache/cached"
import { refreshBriefsAfterSync } from "@/lib/chat/brief/after-sync"

const invoiceStatusValues = ["PENDING", "MATCHED", "REVIEW", "APPROVED", "REJECTED"] as const

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const limited = await rateLimit(request, RATE_LIMIT_TIERS.moderate)
  if (limited) return limited

  const session = await getServerSession(authOptions)
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params

  const invoice = await prisma.invoice.findFirst({
    where: { id, accountId: session.user.accountId },
    include: {
      store: { select: { name: true } },
      lineItems: { orderBy: { lineNumber: "asc" } },
    },
  })

  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 })
  }

  return NextResponse.json({
    id: invoice.id,
    vendorName: invoice.vendorName,
    invoiceNumber: invoice.invoiceNumber,
    invoiceDate: invoice.invoiceDate?.toISOString().slice(0, 10) ?? null,
    dueDate: invoice.dueDate?.toISOString().slice(0, 10) ?? null,
    deliveryAddress: invoice.deliveryAddress,
    totalAmount: invoice.totalAmount,
    subtotal: invoice.subtotal,
    taxAmount: invoice.taxAmount,
    status: invoice.status,
    isReturn: invoice.isReturn,
    storeName: invoice.store?.name ?? null,
    storeId: invoice.storeId,
    matchConfidence: invoice.matchConfidence,
    emailSubject: invoice.emailSubject,
    emailReceivedAt: invoice.emailReceivedAt?.toISOString() ?? null,
    attachmentName: invoice.attachmentName,
    lineItemCount: invoice.lineItems.length,
    createdAt: invoice.createdAt.toISOString(),
    lineItems: invoice.lineItems.map((li) => ({
      id: li.id,
      lineNumber: li.lineNumber,
      sku: li.sku,
      productName: li.productName,
      description: li.description,
      category: li.category,
      quantity: li.quantity,
      unit: li.unit,
      packSize: li.packSize,
      unitSize: li.unitSize,
      unitSizeUom: li.unitSizeUom,
      unitPrice: li.unitPrice,
      extendedPrice: li.extendedPrice,
    })),
  })
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const limited = await rateLimit(request, RATE_LIMIT_TIERS.moderate)
  if (limited) return limited

  const session = await getServerSession(authOptions)
  if (!session?.user || !hasOwnerAccess(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const { id } = await params
  const body = await request.json()
  const { status, storeId } = body as { status?: InvoiceStatus; storeId?: string | null }

  if (status && !invoiceStatusValues.includes(status)) {
    return NextResponse.json({ error: "Invalid invoice status" }, { status: 400 })
  }

  const invoice = await prisma.invoice.findFirst({
    where: { id, accountId: session.user.accountId },
  })

  if (!invoice) {
    return NextResponse.json({ error: "Invoice not found" }, { status: 404 })
  }

  if (storeId) {
    const store = await prisma.store.findFirst({
      where: { id: storeId, accountId: session.user.accountId },
      select: { id: true },
    })
    if (!store) {
      return NextResponse.json({ error: "Store not found" }, { status: 404 })
    }
  }

  const updated = await prisma.invoice.update({
    where: { id },
    data: {
      ...(status ? { status } : {}),
      ...(storeId !== undefined ? { storeId } : {}),
      ...(status === "MATCHED" || status === "APPROVED" ? { matchedAt: new Date(), ...approvedBillDate(invoice) } : {}),
    },
  })
  if (status && status !== invoice.status) await recostInvoiceItems(session.user.accountId, id)

  await bustTags(["invoices", `account:${session.user.accountId}`])
  // The chat answers "latest invoice" from its brief: rebuild it now.
  refreshBriefsAfterSync({ accountId: session.user.accountId })
  return NextResponse.json({ id: updated.id, status: updated.status, storeId: updated.storeId })
}
