import { z } from "zod"
import type { Prisma } from "@/generated/prisma/client"
import { embed, toVectorLiteral } from "@/lib/chat/embeddings"
import { normalizeVendorName } from "@/lib/vendor-normalize"
import {
  dateRangeSchema,
  parseDateRange,
  resolveStoreIds,
  storeIdsSchema,
  ymd,
  isStoreScoped,
} from "./_shared"
import { laDateOf } from "@/lib/dashboard-utils"
import { shortStoreName } from "@/lib/checks/names"
import { unitWord } from "@/lib/counter/bill-units"
import { plainName } from "@/lib/counter/plain-names"
import { idsCalled, itemNames } from "./item-words"
import type { ChatTool, ChatToolContext } from "./types"

/**
 * REJECTED rows are duplicate or refused copies of a bill. Counting one is
 * counting the same money twice, so no total and no list here includes them.
 */
const COUNTED = { not: "REJECTED" as const }

const searchParams = z
  .object({
    query: z
      .string()
      .min(1)
      .describe("Natural-language description of what was bought (e.g. 'ground beef', 'american cheese', 'frozen french fries')."),
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema.optional().describe("Optional invoice-date filter."),
    limit: z.number().int().min(1).max(50).optional().default(10),
  })
  .strict()

type InvoiceSearchRow = {
  invoiceId: string
  lineId: string
  vendor: string
  item: string
  unit: string | null
  amount: number
  /** Invoice date in `YYYY-MM-DD`. Null if the invoice has no parsed date. */
  date: string | null
  storeId: string | null
  /** Cosine similarity 0..1 — higher is more relevant. */
  score: number
}

export const searchInvoices: ChatTool<typeof searchParams, InvoiceSearchRow[]> = {
  name: "searchInvoices",
  description:
    "Vector search over the owner's invoice line items. Use this when the user asks about a vendor purchase or ingredient by description (e.g. 'which invoices had ground beef?'). Returns the top-k matches; NOT for a total: it returns the closest few lines, not all of them. For 'how much did we spend on X' use getItemSpend.",
  parameters: searchParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const vec = await embed(args.query, { feature: "chat-search", userId: ctx.ownerId })
    const lit = toVectorLiteral(vec)
    const limit = args.limit ?? 10

    const range = args.dateRange ? parseDateRange(args.dateRange) : null

    const rows = await ctx.prisma.$queryRawUnsafe<
      Array<{
        invoiceId: string
        invoiceLineId: string | null
        vendorName: string
        productName: string
        unit: string | null
        extendedPrice: number
        invoiceDate: Date | null
        storeId: string | null
        score: number
      }>
    >(
      `SELECT e."invoiceId",
              e."invoiceLineId",
              i."vendorName",
              l."productName",
              l."unit",
              l."extendedPrice"::float8 AS "extendedPrice",
              i."invoiceDate",
              i."storeId",
              (1 - (e.embedding <=> $1::vector))::float8 AS score
         FROM "InvoiceLineEmbedding" e
         JOIN "InvoiceLineItem" l ON l.id = e."invoiceLineId"
         JOIN "Invoice"         i ON i.id = e."invoiceId"
        WHERE e."accountId" = $2
          AND i."status" <> 'REJECTED'
          AND (($7::boolean = false AND i."storeId" IS NULL) OR i."storeId" = ANY($3::text[]))
          AND ($4::date IS NULL OR i."invoiceDate" >= $4::date)
          AND ($5::date IS NULL OR i."invoiceDate" <= $5::date)
        ORDER BY e.embedding <=> $1::vector
        LIMIT $6`,
      lit,
      ctx.accountId,
      storeIds,
      range ? range.from.toISOString().slice(0, 10) : null,
      range ? range.to.toISOString().slice(0, 10) : null,
      limit,
      // A store-scoped question excludes invoices with no store; the
      // every-store question keeps them.
      isStoreScoped(args.storeIds),
    )

    return rows.map((r) => ({
      invoiceId: r.invoiceId,
      lineId: r.invoiceLineId ?? "",
      vendor: r.vendorName,
      item: r.productName,
      unit: unitWord(r.unit) || null,
      amount: Number(r.extendedPrice),
      date: r.invoiceDate ? ymd(r.invoiceDate) : null,
      storeId: r.storeId,
      score: Number(r.score),
    }))
  },
}

const listInvoicesParams = z
  .object({
    storeIds: storeIdsSchema,
    vendor: z
      .string()
      .min(1)
      .optional()
      .describe("Part of the vendor's name, e.g. 'sysco'. Omit for every vendor."),
    invoiceNumber: z.string().min(1).optional().describe("Part of the printed invoice number."),
    dateRange: dateRangeSchema
      .optional()
      .describe(
        "Invoice dates. Pass it ONLY when the question itself names a period. Omit it for latest / newest / last / most recent, whatever dates the page shows.",
      ),
    withItems: z
      .boolean()
      .optional()
      .describe("True to also return what was on each invoice (the first 5 invoices only)."),
    limit: z.number().int().min(1).max(50).optional().describe("How many invoices, default 5."),
  })
  .strict()

export type ListedInvoice = {
  invoiceId: string
  invoiceNumber: string
  vendor: string
  store: string | null
  storeId: string | null
  /** The date printed on the invoice, `YYYY-MM-DD`; null when none was read. */
  date: string | null
  /** The day the invoice reached us (Los Angeles). */
  receivedOn: string
  totalAmount: number
  isCredit: boolean
  needsReview: boolean
  lineCount: number
  items?: Array<{ product: string; quantity: number; unit: string | null; total: number }>
}

type ListInvoicesResult = {
  invoices: ListedInvoice[]
  /** True when more invoices match than were returned. */
  more: boolean
  /** Set when a named vendor matched nothing: the vendors on record, to pick the nearest from. */
  vendorsOnRecord?: string[]
}

const LIST_ITEM_INVOICES = 5
/** An invoice dated further ahead than this was misread, and would be "the latest" for months. */
const FUTURE_DAYS = 7

/**
 * Newest invoices first. The one read behind "what's the latest invoice in
 * Glendale": the tool and the business brief both call it, so the two lanes
 * cannot name different invoices.
 *
 * REJECTED rows are left out: they are duplicate or refused copies, and one
 * dated today would otherwise be named as the newest invoice.
 */
export async function loadNewestInvoices(
  db: ChatToolContext["prisma"],
  accountId: string,
  q: {
    /** Null for every store, unassigned invoices included. */
    storeIds: string[] | null
    vendor?: string
    invoiceNumber?: string
    range?: { from: Date; to: Date } | null
    withItems?: boolean
    limit: number
    now?: Date
  },
): Promise<ListInvoicesResult> {
  const latest = new Date((q.now ?? new Date()).getTime() + FUTURE_DAYS * 86_400_000)
  const rows = await db.invoice.findMany({
    where: {
      accountId,
      status: COUNTED,
      ...(q.storeIds ? { storeId: { in: q.storeIds } } : {}),
      ...(q.vendor ? { vendorName: { contains: q.vendor.trim(), mode: "insensitive" as const } } : {}),
      ...(q.invoiceNumber
        ? { invoiceNumber: { contains: q.invoiceNumber.trim(), mode: "insensitive" as const } }
        : {}),
      ...(q.range
        ? { invoiceDate: { gte: q.range.from, lte: q.range.to } }
        : { OR: [{ invoiceDate: null }, { invoiceDate: { lte: latest } }] }),
    },
    select: {
      id: true,
      invoiceNumber: true,
      vendorName: true,
      invoiceDate: true,
      emailReceivedAt: true,
      createdAt: true,
      totalAmount: true,
      isReturn: true,
      status: true,
      storeId: true,
      store: { select: { name: true } },
      _count: { select: { lineItems: true } },
      ...(q.withItems
        ? {
            lineItems: {
              orderBy: { lineNumber: "asc" as const },
              take: 40,
              select: { productName: true, quantity: true, unit: true, extendedPrice: true },
            },
          }
        : {}),
    },
    orderBy: [{ invoiceDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take: q.limit + 1,
  })
  return {
    more: rows.length > q.limit,
    invoices: rows.slice(0, q.limit).map((r, i) => {
      const lines = (r as { lineItems?: Array<{ productName: string; quantity: number; unit: string | null; extendedPrice: number }> }).lineItems
      return {
        invoiceId: r.id,
        invoiceNumber: r.invoiceNumber,
        vendor: r.vendorName,
        store: r.store ? shortStoreName(r.store.name) : null,
        storeId: r.storeId,
        date: r.invoiceDate ? ymd(r.invoiceDate) : null,
        receivedOn: laDateOf(r.emailReceivedAt ?? r.createdAt),
        totalAmount: r.totalAmount,
        isCredit: r.isReturn,
        needsReview: r.status === "REVIEW",
        lineCount: r._count.lineItems,
        ...(lines && i < LIST_ITEM_INVOICES
          ? {
              items: lines.map((l) => ({
                product: l.productName,
                quantity: l.quantity,
                unit: unitWord(l.unit) || null,
                total: l.extendedPrice,
              })),
            }
          : {}),
      }
    }),
  }
}

export const listInvoices: ChatTool<typeof listInvoicesParams, ListInvoicesResult> = {
  name: "listInvoices",
  description:
    "Lists supplier invoices, newest first, with store, vendor, invoice number, date and total. FIRST CHOICE for 'latest / most recent / last invoice' (at a store or from a vendor), 'what invoices came in this week', and 'what was on the last Sysco invoice' (withItems: true). With no dateRange it reads every invoice on record, so the newest one is really the newest. When a named vendor matches nothing, vendorsOnRecord lists the names there are; if one sounds like it, call again with that. Not for biggest (getTopInvoices) or total spend (getInvoiceSpend).",
  parameters: listInvoicesParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const found = await loadNewestInvoices(ctx.prisma, ctx.accountId, {
      storeIds: isStoreScoped(args.storeIds) ? storeIds : null,
      vendor: args.vendor,
      invoiceNumber: args.invoiceNumber,
      range: args.dateRange ? parseDateRange(args.dateRange) : null,
      withItems: args.withItems,
      limit: args.limit ?? 5,
    })
    if (found.invoices.length > 0 || !args.vendor) return found
    // "Cisco" for Sysco, usually by voice: hand back the names there are.
    const names = await ctx.prisma.invoice.findMany({
      where: { accountId: ctx.accountId, status: COUNTED },
      select: { vendorName: true },
      distinct: ["vendorName"],
      take: 200,
    })
    return { ...found, vendorsOnRecord: [...new Set(names.map((n) => normalizeVendorName(n.vendorName)))].sort() }
  },
}

const topInvoicesParams = z
  .object({
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema,
    topN: z.number().int().min(1).max(50).optional().default(10),
  })
  .strict()

type TopInvoiceRow = {
  invoiceId: string
  vendor: string
  totalAmount: number
  date: string | null
  storeId: string | null
  lineCount: number
}

export const getTopInvoices: ChatTool<typeof topInvoicesParams, TopInvoiceRow[]> = {
  name: "getTopInvoices",
  description:
    "Returns the largest invoices for an owner-scoped slice of stores in a date range, ordered by totalAmount desc. Use this for 'biggest expense', 'top vendors by spend', 'largest invoices' style questions. This is the structured tool — do NOT use searchInvoices for amount-ranked questions; vector search ranks by text similarity, not money.",
  parameters: topInvoicesParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const { from, to } = parseDateRange(args.dateRange)

    const rows = await ctx.prisma.invoice.findMany({
      where: {
        accountId: ctx.accountId,
        status: COUNTED,
        // Unassigned invoices only in the every-store question.
        OR: isStoreScoped(args.storeIds)
          ? [{ storeId: { in: storeIds } }]
          : [{ storeId: null }, { storeId: { in: storeIds } }],
        invoiceDate: { gte: from, lte: to },
      },
      select: {
        id: true,
        vendorName: true,
        totalAmount: true,
        invoiceDate: true,
        storeId: true,
        _count: { select: { lineItems: true } },
      },
      orderBy: { totalAmount: "desc" },
      take: args.topN ?? 10,
    })

    return rows.map((r) => ({
      invoiceId: r.id,
      vendor: r.vendorName,
      totalAmount: r.totalAmount,
      date: r.invoiceDate ? ymd(r.invoiceDate) : null,
      storeId: r.storeId,
      lineCount: r._count.lineItems,
    }))
  },
}

const spendParams = z
  .object({
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema,
  })
  .strict()

type InvoiceSpendResult = {
  totalAmount: number
  invoiceCount: number
  averageInvoice: number | null
  byVendor: Array<{ vendor: string; amount: number; invoiceCount: number; share: number }>
  byMonth: Array<{ month: string; amount: number; invoiceCount: number }>
}

export const getInvoiceSpend: ChatTool<typeof spendParams, InvoiceSpendResult> = {
  name: "getInvoiceSpend",
  description:
    "Total invoice spend for the owner across a date range, plus breakdowns by vendor (top vendors share of spend) and by month. Use this for 'how much did we spend on supplies last month?', 'who's our biggest vendor?', 'how does spend trend month-over-month?'. Includes every invoice in range; does not require a search query.",
  parameters: spendParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const { from, to } = parseDateRange(args.dateRange)

    const rows = await ctx.prisma.invoice.findMany({
      where: {
        accountId: ctx.accountId,
        status: COUNTED,
        // Unassigned invoices only in the every-store question.
        OR: isStoreScoped(args.storeIds)
          ? [{ storeId: { in: storeIds } }]
          : [{ storeId: null }, { storeId: { in: storeIds } }],
        invoiceDate: { gte: from, lte: to },
      },
      select: {
        totalAmount: true,
        invoiceDate: true,
        vendorName: true,
      },
    })

    let total = 0
    // Folded the way the Vendors page folds them. Raw `vendorName` is whatever
    // the invoice was printed with, so "SYSCO LOS ANGELES", "Sysco Los
    // Angeles" and "SYSCO CORP" are three suppliers here and one everywhere
    // else in the product. Asked who the biggest vendor is, an unfolded
    // rollup splits the real answer across its own spellings and names the
    // runner-up — and every `share` is computed off those split amounts.
    const vendorMap = new Map<string, { amount: number; invoiceCount: number }>()
    const monthMap = new Map<string, { amount: number; invoiceCount: number }>()
    for (const r of rows) {
      total += r.totalAmount
      const vendorName = normalizeVendorName(r.vendorName)
      const v = vendorMap.get(vendorName) ?? { amount: 0, invoiceCount: 0 }
      v.amount += r.totalAmount
      v.invoiceCount += 1
      vendorMap.set(vendorName, v)
      const month = r.invoiceDate
        ? r.invoiceDate.toISOString().slice(0, 7)
        : "unknown"
      const m = monthMap.get(month) ?? { amount: 0, invoiceCount: 0 }
      m.amount += r.totalAmount
      m.invoiceCount += 1
      monthMap.set(month, m)
    }

    return {
      totalAmount: total,
      invoiceCount: rows.length,
      averageInvoice: rows.length > 0 ? total / rows.length : null,
      byVendor: Array.from(vendorMap.entries())
        .map(([vendor, v]) => ({
          vendor,
          amount: v.amount,
          invoiceCount: v.invoiceCount,
          share: total > 0 ? v.amount / total : 0,
        }))
        .sort((a, b) => b.amount - a.amount),
      byMonth: Array.from(monthMap.entries())
        .map(([month, v]) => ({ month, ...v }))
        .sort((a, b) => a.month.localeCompare(b.month)),
    }
  },
}

const invoiceByIdParams = z
  .object({
    id: z.string().min(1).describe("The Invoice id (cuid) to fetch."),
  })
  .strict()

type InvoiceByIdLine = {
  lineId: string
  lineNumber: number
  productName: string
  description: string | null
  category: string | null
  unit: string | null
  quantity: number
  unitPrice: number
  extendedPrice: number
  canonicalIngredient: string | null
}

type InvoiceByIdResult = {
  invoiceId: string
  vendor: string
  invoiceNumber: string
  date: string | null
  storeId: string | null
  storeName: string | null
  status: string
  subtotal: number | null
  taxAmount: number | null
  totalAmount: number
  lineCount: number
  lines: InvoiceByIdLine[]
  /** Other invoices printed with the same number, when it was looked up by number. */
  sameNumber?: Array<{ invoiceId: string; vendor: string; date: string | null }>
}

/** Enough to tell invoices with one number apart; more than this is not a real clash. */
const SAME_NUMBER_MAX = 5

/**
 * Invoices carrying this printed number, the one to show first: a rejected copy
 * comes last, then newest. The model is told to pass an id, but a person only
 * ever sees the number, so the number is what arrives when they ask by it.
 */
async function invoicesNumbered(ctx: ChatToolContext, number: string) {
  const bare = number.trim().replace(/^#\s*/, "")
  if (!bare) return []
  const rows = await ctx.prisma.invoice.findMany({
    where: { accountId: ctx.accountId, invoiceNumber: { equals: bare, mode: "insensitive" as const } },
    orderBy: { invoiceDate: { sort: "desc", nulls: "last" } },
    take: SAME_NUMBER_MAX,
    select: { id: true, vendorName: true, invoiceDate: true, status: true },
  })
  const counted = rows.filter((r) => r.status !== "REJECTED")
  return counted.length > 0 ? counted : rows.slice(0, 1)
}

export const getInvoiceById: ChatTool<typeof invoiceByIdParams, InvoiceByIdResult | null> = {
  name: "getInvoiceById",
  description:
    "Fetches one invoice header plus all line items for the owner. Use this when the user asks to see / open / look at a specific invoice (typically after searchInvoices or getTopInvoices returned an id). Returns null when the invoice doesn't exist or isn't owned by the caller.",
  parameters: invoiceByIdParams,
  async execute(args, ctx) {
    const read = (id: string) => ctx.prisma.invoice.findFirst({
      where: { id, accountId: ctx.accountId },
      select: {
        id: true,
        vendorName: true,
        invoiceNumber: true,
        invoiceDate: true,
        storeId: true,
        status: true,
        subtotal: true,
        taxAmount: true,
        totalAmount: true,
        store: { select: { name: true } },
        lineItems: {
          orderBy: { lineNumber: "asc" },
          select: {
            id: true,
            lineNumber: true,
            productName: true,
            description: true,
            category: true,
            unit: true,
            quantity: true,
            unitPrice: true,
            extendedPrice: true,
            canonicalIngredient: { select: { name: true } },
          },
        },
      },
    })
    let inv = await read(args.id)
    let others: Awaited<ReturnType<typeof invoicesNumbered>> = []
    if (!inv) {
      const [first, ...rest] = await invoicesNumbered(ctx, args.id)
      if (!first) return null
      inv = await read(first.id)
      others = rest
    }
    if (!inv) return null

    return {
      invoiceId: inv.id,
      vendor: inv.vendorName,
      invoiceNumber: inv.invoiceNumber,
      date: inv.invoiceDate ? ymd(inv.invoiceDate) : null,
      storeId: inv.storeId,
      storeName: inv.store ? shortStoreName(inv.store.name) : null,
      status: inv.status,
      subtotal: inv.subtotal,
      taxAmount: inv.taxAmount,
      totalAmount: inv.totalAmount,
      lineCount: inv.lineItems.length,
      lines: inv.lineItems.map((l) => ({
        lineId: l.id,
        lineNumber: l.lineNumber,
        productName: l.productName,
        description: l.description,
        category: l.category,
        unit: unitWord(l.unit) || null,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        extendedPrice: l.extendedPrice,
        canonicalIngredient: l.canonicalIngredient ? plainName(l.canonicalIngredient.name) : null,
      })),
      ...(others.length > 0
        ? {
            sameNumber: others.map((o) => ({
              invoiceId: o.id,
              vendor: o.vendorName,
              date: o.invoiceDate ? ymd(o.invoiceDate) : null,
            })),
          }
        : {}),
    }
  },
}

const itemSpendParams = z
  .object({
    item: z
      .string()
      .min(2)
      .describe("What was bought, in one to three plain words: 'ground beef', 'lettuce', 'buns'. Every word must appear in the item's name."),
    storeIds: storeIdsSchema,
    vendor: z.string().min(1).optional().describe("Part of the vendor's name. Omit for every vendor."),
    dateRange: dateRangeSchema,
  })
  .strict()

type ItemSpendResult = {
  item: string
  from: string
  to: string
  /** Every matching line added up, credits taken off. */
  totalAmount: number
  lineCount: number
  invoiceCount: number
  /** What matched, so a wrong match can be seen and said. Biggest first. */
  products: Array<{ name: string; invoiceName?: string; itemId: string | null; amount: number; lineCount: number }>
  byVendor: Array<{ vendor: string; amount: number }>
  byMonth: Array<{ month: string; amount: number }>
  byStore: Array<{ store: string; amount: number }>
  note?: string
}

const ITEM_SPEND_PRODUCTS = 12

/**
 * The words an item's name has to hold, each with the spellings that count as
 * it: "beef patties" is ["beef"] and ["patties", "patty"]. A plain plural is
 * cut to its stem, which the longer word contains.
 */
export function itemWords(item: string): string[][] {
  return item
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !["the", "and", "of", "for", "our", "all"].includes(w))
    .map((w) => {
      if (w.length > 4 && w.endsWith("ies")) return [w, `${w.slice(0, -3)}y`]
      if (w.length > 4 && w.endsWith("oes")) return [w.slice(0, -2)]
      if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return [w.slice(0, -1)]
      return [w]
    })
}

export const getItemSpend: ChatTool<typeof itemSpendParams, ItemSpendResult> = {
  name: "getItemSpend",
  description:
    "How much was spent on ONE thing over a date range: every invoice line whose item or printed product name holds the words, added up in the database, with credits taken off. FIRST CHOICE for 'how much did we spend on ground beef in March?', 'what are we paying for lettuce this month?'. Returns the total, the products that matched (check them), and splits by vendor, month and store.",
  parameters: itemSpendParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const { from, to } = parseDateRange(args.dateRange)
    const words = itemWords(args.item)
    const out: ItemSpendResult = {
      item: args.item,
      from: args.dateRange.from,
      to: args.dateRange.to,
      totalAmount: 0,
      lineCount: 0,
      invoiceCount: 0,
      products: [],
      byVendor: [],
      byMonth: [],
      byStore: [],
    }
    if (words.length === 0) return { ...out, note: "No usable word to search for." }

    const read = (called: Prisma.InvoiceLineItemWhereInput[]) => ctx.prisma.invoiceLineItem.findMany({
      where: {
        invoice: {
          accountId: ctx.accountId,
          status: COUNTED,
          invoiceDate: { gte: from, lte: to },
          ...(args.vendor ? { vendorName: { contains: args.vendor.trim(), mode: "insensitive" as const } } : {}),
          OR: isStoreScoped(args.storeIds)
            ? [{ storeId: { in: storeIds } }]
            : [{ storeId: null }, { storeId: { in: storeIds } }],
        },
        OR: called,
      },
      select: {
        extendedPrice: true,
        productName: true,
        invoiceId: true,
        canonicalIngredient: { select: { id: true, name: true } },
        invoice: { select: { vendorName: true, invoiceDate: true, store: { select: { name: true } } } },
      },
    })
    let lines = await read([
      { AND: words.map((w) => ({ OR: w.map((v) => ({ productName: { contains: v, mode: "insensitive" as const } })) })) },
      { canonicalIngredient: { AND: words.map((w) => ({ OR: w.map((v) => ({ name: { contains: v, mode: "insensitive" as const } })) })) } },
    ])
    if (lines.length === 0) {
      // "Foam boxes" is what the app calls it; the bill calls it "container foam".
      const called = await idsCalled(ctx, (n) => words.every((w) => w.some((v) => n.includes(v))))
      if (called.length > 0) lines = await read([{ canonicalIngredientId: { in: called } }])
    }
    if (lines.length === 0) {
      return { ...out, note: `No invoice line in this period names "${args.item}". Try one simpler word, or searchCanonicalIngredients for the name it is filed under.` }
    }

    const products = new Map<string, ItemSpendResult["products"][number]>()
    const add = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) ?? 0) + v)
    const vendors = new Map<string, number>()
    const months = new Map<string, number>()
    const stores = new Map<string, number>()
    for (const l of lines) {
      out.totalAmount += l.extendedPrice
      const name = l.canonicalIngredient?.name ?? l.productName
      const p = products.get(name) ?? { ...itemNames(name), itemId: l.canonicalIngredient?.id ?? null, amount: 0, lineCount: 0 }
      p.amount += l.extendedPrice
      p.lineCount += 1
      products.set(name, p)
      add(vendors, normalizeVendorName(l.invoice.vendorName), l.extendedPrice)
      add(months, l.invoice.invoiceDate ? l.invoice.invoiceDate.toISOString().slice(0, 7) : "unknown", l.extendedPrice)
      add(stores, l.invoice.store ? shortStoreName(l.invoice.store.name) : "No store", l.extendedPrice)
    }
    const all = [...products.values()].sort((a, b) => b.amount - a.amount)
    const desc = (m: Map<string, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])
    return {
      ...out,
      lineCount: lines.length,
      invoiceCount: new Set(lines.map((l) => l.invoiceId)).size,
      products: all.slice(0, ITEM_SPEND_PRODUCTS),
      byVendor: desc(vendors).map(([vendor, amount]) => ({ vendor, amount })),
      byMonth: [...months.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([month, amount]) => ({ month, amount })),
      byStore: desc(stores).map(([store, amount]) => ({ store, amount })),
      ...(all.length > ITEM_SPEND_PRODUCTS ? { note: `${all.length} products matched; the biggest ${ITEM_SPEND_PRODUCTS} are listed, the total covers all.` } : {}),
    }
  },
}

const sumParams = z
  .object({
    lineIds: z.array(z.string().min(1)).min(1).max(500),
  })
  .strict()

type SumInvoiceLinesResult = {
  totalAmount: number
  byVendor: Array<{ vendor: string; amount: number; lineCount: number }>
  byMonth: Array<{ month: string; amount: number; lineCount: number }>
  /** Number of input lineIds that didn't resolve to a row owned by this user. */
  unresolved: number
}

export const sumInvoiceLines: ChatTool<typeof sumParams, SumInvoiceLinesResult> = {
  name: "sumInvoiceLines",
  description:
    "Totals a set of invoice line ids — typically the lineIds returned by searchInvoices — and rolls them up by vendor and by month. Owner-scoped: line items not owned by the caller are silently dropped and counted as 'unresolved'.",
  parameters: sumParams,
  async execute(args, ctx) {
    const lines = await ctx.prisma.invoiceLineItem.findMany({
      where: {
        id: { in: args.lineIds },
        invoice: { accountId: ctx.accountId, status: COUNTED },
      },
      select: {
        id: true,
        extendedPrice: true,
        invoice: {
          select: { vendorName: true, invoiceDate: true },
        },
      },
    })

    const unresolved = args.lineIds.length - lines.length

    // Folded, for the same reason the spend summary folds: one supplier, one
    // row, whatever its invoices were printed with.
    const vendorMap = new Map<string, { amount: number; lineCount: number }>()
    const monthMap = new Map<string, { amount: number; lineCount: number }>()
    let total = 0

    for (const l of lines) {
      total += l.extendedPrice
      const vendorName = normalizeVendorName(l.invoice.vendorName)
      const v = vendorMap.get(vendorName) ?? {
        amount: 0,
        lineCount: 0,
      }
      v.amount += l.extendedPrice
      v.lineCount += 1
      vendorMap.set(vendorName, v)

      const month = l.invoice.invoiceDate
        ? l.invoice.invoiceDate.toISOString().slice(0, 7)
        : "unknown"
      const m = monthMap.get(month) ?? { amount: 0, lineCount: 0 }
      m.amount += l.extendedPrice
      m.lineCount += 1
      monthMap.set(month, m)
    }

    return {
      totalAmount: total,
      byVendor: Array.from(vendorMap.entries())
        .map(([vendor, v]) => ({ vendor, ...v }))
        .sort((a, b) => b.amount - a.amount),
      byMonth: Array.from(monthMap.entries())
        .map(([month, v]) => ({ month, ...v }))
        .sort((a, b) => a.month.localeCompare(b.month)),
      unresolved,
    }
  },
}
