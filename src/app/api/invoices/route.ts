import { NextRequest, NextResponse } from "next/server"
import { getServerSession } from "next-auth"
import { authOptions, hasOwnerAccess } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import type { InvoiceStatus } from "@/generated/prisma/client"
import { rateLimit, RATE_LIMIT_TIERS } from "@/lib/rate-limit"
import { bustTags } from "@/lib/cache/cached"
import { refreshBriefsAfterSync } from "@/lib/chat/brief/after-sync"

const invoiceStatusValues = ["PENDING", "MATCHED", "REVIEW", "APPROVED", "REJECTED"] as const

export async function GET(request: NextRequest) {
  const limited = await rateLimit(request, RATE_LIMIT_TIERS.moderate)
  if (limited) return limited

  const session = await getServerSession(authOptions)
  if (!session?.user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const url = new URL(request.url)
  const storeId = url.searchParams.get("storeId")
  const status = url.searchParams.get("status")
  const vendorName = url.searchParams.get("vendor")
  const startDate = url.searchParams.get("startDate")
  const endDate = url.searchParams.get("endDate")
  const page = parseInt(url.searchParams.get("page") ?? "1", 10)
  // Clamped: an uncapped `limit` let one request read the whole table.
  const rawLimit = parseInt(url.searchParams.get("limit") ?? "25", 10)
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, rawLimit)) : 25

  const where: {
    accountId: string
    storeId?: string
    status?: InvoiceStatus
    vendorName?: { contains: string; mode: "insensitive" }
    invoiceDate?: { gte?: Date; lte?: Date }
  } = { accountId: session.user.accountId }

  if (storeId) where.storeId = storeId
  if (status && invoiceStatusValues.includes(status as InvoiceStatus)) {
    where.status = status as InvoiceStatus
  }
  if (vendorName) where.vendorName = { contains: vendorName, mode: "insensitive" }
  if (startDate) where.invoiceDate = { ...where.invoiceDate, gte: new Date(startDate) }
  if (endDate) where.invoiceDate = { ...where.invoiceDate, lte: new Date(endDate) }

  const [invoices, total] = await Promise.all([
    prisma.invoice.findMany({
      where,
      include: {
        store: { select: { name: true } },
        _count: { select: { lineItems: true } },
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
    prisma.invoice.count({ where }),
  ])

  return NextResponse.json({
    invoices: invoices.map((inv) => ({
      id: inv.id,
      vendorName: inv.vendorName,
      invoiceNumber: inv.invoiceNumber,
      invoiceDate: inv.invoiceDate?.toISOString().slice(0, 10) ?? null,
      totalAmount: inv.totalAmount,
      status: inv.status,
      storeName: inv.store?.name ?? null,
      storeId: inv.storeId,
      matchConfidence: inv.matchConfidence,
      lineItemCount: inv._count.lineItems,
      createdAt: inv.createdAt.toISOString(),
    })),
    total,
    page,
    totalPages: Math.ceil(total / limit),
  })
}

export async function PATCH(request: NextRequest) {
  const limited = await rateLimit(request, RATE_LIMIT_TIERS.moderate)
  if (limited) return limited

  const session = await getServerSession(authOptions)
  if (!session?.user || !hasOwnerAccess(session.user.role)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const body = await request.json()
  const { invoiceIds, status, storeId } = body as {
    invoiceIds: string[]
    status: InvoiceStatus
    storeId?: string
  }

  if (!invoiceIds?.length || !status) {
    return NextResponse.json({ error: "invoiceIds and status are required" }, { status: 400 })
  }

  if (!invoiceStatusValues.includes(status)) {
    return NextResponse.json({ error: "Invalid invoice status" }, { status: 400 })
  }

  if (storeId !== undefined) {
    const store = await prisma.store.findFirst({
      where: { id: storeId, accountId: session.user.accountId },
      select: { id: true },
    })
    if (!store) {
      return NextResponse.json({ error: "Store not found" }, { status: 404 })
    }
  }

  const updated = await prisma.invoice.updateMany({
    where: {
      id: { in: invoiceIds },
      accountId: session.user.accountId,
    },
    data: {
      status,
      ...(storeId !== undefined ? { storeId } : {}),
      ...(status === "MATCHED" || status === "APPROVED" ? { matchedAt: new Date() } : {}),
    },
  })

  await bustTags(["invoices", `account:${session.user.accountId}`])
  // The chat answers "latest invoice" from its brief: rebuild it now.
  refreshBriefsAfterSync({ accountId: session.user.accountId })
  return NextResponse.json({ updated: updated.count })
}
