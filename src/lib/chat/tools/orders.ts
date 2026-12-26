// Phase 1 — Coverage gap: order-level drilldown.
//
// Daily/hourly summaries are already exposed via sales.ts; these tools let
// the chat answer order-grain questions ("show me the biggest order last
// Friday", "what was on order #1234?") without dumping the full Otter API.

import { z } from "zod"
import { Prisma } from "@/generated/prisma/client"
import { orderFee, type OrderFee, type StoreCommissionRates } from "@/lib/counter/commission-core"
import { ticketOf } from "@/lib/counter/order-signs"
import {
  dateRangeSchema,
  parseDateRange,
  resolveStoreIds,
  storeIdsSchema,
} from "./_shared"
import type { ChatTool } from "./types"

/*
 * An app's fee arrives weeks after the order, so a stored 0 means "not in
 * yet", never "free". The fee, and how it is known, come from `orderFee`, the
 * rule the order pages print: recorded, estimated at the store's own rate, or
 * not known at all, in which case neither the fee nor what is left has a figure.
 */
interface OrderFeeForChat {
  /** What the marketplace took, as a positive amount. 0 on an in-house order; null when not known. */
  marketplaceFee: number | null
  /** "recorded" by the app, "estimated" at the store's own rate (say so), "unknown", or "none" (no app fee). */
  marketplaceFeeStatus: OrderFee["kind"]
  /** `ticket − marketplaceFee`: what the order left before food cost. Null when the fee is not known. */
  netToRestaurant: number | null
}

function feeForChat(
  order: Parameters<typeof orderFee>[0],
  store: StoreCommissionRates | null | undefined,
): OrderFeeForChat {
  const fee = orderFee(order, store)
  return {
    marketplaceFee: fee.amount,
    marketplaceFeeStatus: fee.kind,
    netToRestaurant: fee.amount === null ? null : ticketOf(order) - fee.amount,
  }
}

const STORE_RATES_SELECT = {
  uberCommissionRate: true,
  doordashCommissionRate: true,
  uberPickupCommissionRate: true,
  doordashPickupCommissionRate: true,
  grubhubCommissionRate: true,
} as const

// ---------------------------------------------------------------------------
// getOrderById
// ---------------------------------------------------------------------------

const orderByIdParams = z
  .object({
    orderId: z
      .string()
      .min(1)
      .describe(
        "Either the externalDisplayId (the customer-facing order number, e.g. '1234') or the internal otterOrderId. Internal ids are exact match; externalDisplayId is matched within the owner's stores.",
      ),
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema
      .optional()
      .describe("Only when the question says which day. Short order numbers repeat, so it picks the right one."),
  })
  .strict()

type OrderItemChatRow = {
  name: string
  quantity: number
  price: number
  modifiers: { name: string; quantity: number; price: number; group: string | null }[]
}

/*
 * ## Why this result carries no raw money column
 *
 * `OtterOrder.discount` and `OtterOrder.commission` are stored as SIGNED
 * DEDUCTIONS — negative numbers ADDED to reach a net (0 of 40,055 discount
 * rows positive, 0 of 25,648 commission rows positive; see
 * `src/lib/counter/order-signs.ts`). This tool returned both at their raw
 * stored sign, and NOTHING in the model's reachable context said so:
 * `describe-schema.ts` does not mention `OtterOrder`, and the system prompt's
 * only sign paragraph is scoped to `getPnlSummary`'s row matrix.
 *
 * On the real row `3926DEFE` (subtotal 74.94, discount −37.47, commission
 * −9.37) the model's natural derivations gave a $112.41 ticket and $121.78
 * kept, where the order page says $37.47 and $28.10, and described the fee as
 * "a commission of −$9.37", which reads as a credit. The chat was a fifth
 * surface answering the question the Orders pages answer, and the only one
 * answering it wrong.
 *
 * So the columns do not leave the tool. Every figure below is the one the
 * pages print, through `ticketOf` / `orderFee`, and every deduction
 * is a POSITIVE amount named as a deduction. A sign contract the model has to
 * apply correctly is weaker than a number that is already right.
 */
type OrderDetailChatResult = Partial<OrderFeeForChat> & {
  found: boolean
  /** The internal id, for the order's own page. */
  id?: string
  /** Older orders that carry the same number: say there are others when this is not empty. */
  otherMatches?: Array<{ id: string; storeId: string; referenceTimeLocal: string; ticket: number }>
  storeId?: string
  platform?: string
  externalDisplayId?: string | null
  referenceTimeLocal?: string
  fulfillmentMode?: string | null
  orderStatus?: string | null
  customerName?: string | null
  /** Menu price of the lines, BEFORE any discount. Not what the customer paid. */
  subtotal?: number
  /** The discount given, as a positive amount. Already taken off `ticket`. */
  discountGiven?: number
  /** What the customer was charged: `subtotal − discountGiven`. THE ticket. */
  ticket?: number
  /** `marketplaceFee / ticket`, 0..1. Null when the fee is not known. */
  marketplaceFeeRate?: number | null
  /** Collected and remitted by the platform. Never the restaurant's money. */
  tax?: number
  tip?: number
  /** The platform's own grand total column: net + tax + tip. */
  total?: number
  items?: OrderItemChatRow[]
}

export const getOrderById: ChatTool<typeof orderByIdParams, OrderDetailChatResult> = {
  name: "getOrderById",
  description:
    "Returns full detail for one order: line items, modifiers, totals, fees. Accepts the public order number (externalDisplayId, like '1234') or the internal otterOrderId. Owner-scoped — orders from another account return found=false. Use for 'what was on order 1234?', 'why was order X so expensive?', 'show me the items in last night's biggest ticket'. Money is pre-derived and every deduction is a POSITIVE amount: ticket = what the customer was charged (subtotal less discountGiven), marketplaceFee = what the platform took, netToRestaurant = ticket - marketplaceFee. Use those directly; do NOT re-derive a ticket or a net from subtotal, and do not add or subtract tax or tip to reach them.",
  parameters: orderByIdParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const asked = args.orderId.trim().replace(/^#\s*/, "")
    const range = args.dateRange ? parseDateRange(args.dateRange) : null
    // Newest first: the public number is short and comes round again.
    const matches = await ctx.prisma.otterOrder.findMany({
      where: {
        OR: [
          { id: asked },
          { otterOrderId: asked },
          { externalDisplayId: { equals: asked, mode: "insensitive" } },
        ],
        storeId: { in: storeIds },
        ...(range
          ? { referenceTimeLocal: { gte: range.from, lt: new Date(range.to.getTime() + 86_400_000) } }
          : {}),
      },
      orderBy: { referenceTimeLocal: "desc" },
      take: 5,
      include: {
        items: { include: { subItems: true } },
        store: { select: STORE_RATES_SELECT },
      },
    })
    const order = matches[0]
    if (!order) return { found: false }
    const ticket = ticketOf(order)
    const fee = feeForChat(order, order.store)
    return {
      found: true,
      id: order.id,
      ...(matches.length > 1
        ? {
            otherMatches: matches.slice(1).map((o) => ({
              id: o.id,
              storeId: o.storeId,
              referenceTimeLocal: o.referenceTimeLocal.toISOString(),
              ticket: ticketOf(o),
            })),
          }
        : {}),
      storeId: order.storeId,
      platform: order.platform,
      externalDisplayId: order.externalDisplayId,
      referenceTimeLocal: order.referenceTimeLocal.toISOString(),
      fulfillmentMode: order.fulfillmentMode,
      orderStatus: order.orderStatus,
      customerName: order.customerName,
      subtotal: order.subtotal,
      // Positive, and named as what it is. The column is negative.
      discountGiven: -order.discount,
      ticket,
      ...fee,
      marketplaceFeeRate: fee.marketplaceFee === null ? null : ticket > 0 ? fee.marketplaceFee / ticket : 0,
      tax: order.tax,
      tip: order.tip,
      total: order.total,
      items: order.items.map((it) => ({
        name: it.name,
        quantity: it.quantity,
        price: it.price,
        modifiers: it.subItems.map((s) => ({
          name: s.name,
          quantity: s.quantity,
          price: s.price,
          group: s.subHeader,
        })),
      })),
    }
  },
}

// ---------------------------------------------------------------------------
// listOrdersByDay
// ---------------------------------------------------------------------------

const ordersByDayParams = z
  .object({
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema,
    platform: z
      .string()
      .optional()
      .describe(
        "Filter by platform string (e.g. 'doordash', 'ubereats', 'css-pos', 'd2c-eater-website' for own-website orders). Omit for all platforms.",
      ),
    minTotal: z
      .number()
      .optional()
      .describe("Only return orders >= this total dollar value."),
    limit: z.number().int().min(1).max(100).optional().default(25),
    sortBy: z
      .enum(["timeDesc", "totalDesc"])
      .optional()
      .default("totalDesc")
      .describe(
        "timeDesc = most recent first; totalDesc = biggest tickets first within the window.",
      ),
  })
  .strict()

type OrderListChatRow = OrderFeeForChat & {
  id: string
  externalDisplayId: string | null
  storeId: string
  platform: string
  referenceTimeLocal: string
  fulfillmentMode: string | null
  /** The platform's own grand total column: net + tax + tip. */
  total: number
  /** Menu price of the lines, BEFORE any discount. Not what the customer paid. */
  subtotal: number
  /** What the customer was charged. This, not `subtotal`, is the ticket. */
  ticket: number
  itemCount: number
}

export const listOrdersByDay: ChatTool<typeof ordersByDayParams, OrderListChatRow[]> = {
  name: "listOrdersByDay",
  description:
    "Returns individual orders for an owner-scoped slice of stores and a date range. Use for order-grain questions: 'biggest tickets last Friday', 'all orders over $200 this week', 'what came through DoorDash yesterday'. Default sort is totalDesc (biggest first). Use sortBy='timeDesc' for chronological. Cap is 100; for trend questions, use getDailySales / getHourlyTrend instead. `ticket` is what the customer was charged and `subtotal` is the PRE-discount menu price — quote `ticket` when asked what an order was worth. `marketplaceFee` and `netToRestaurant` are pre-derived positives; do not re-derive them.",
  parameters: ordersByDayParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const { from, to } = parseDateRange(args.dateRange)
    // dateRange.to is inclusive on YYYY-MM-DD — extend to end-of-day for the
    // referenceTimeLocal comparison (those are timestamps, not dates).
    const toEnd = new Date(to)
    toEnd.setUTCHours(23, 59, 59, 999)

    const orders = await ctx.prisma.otterOrder.findMany({
      where: {
        storeId: { in: storeIds },
        referenceTimeLocal: { gte: from, lte: toEnd },
        ...(args.platform ? { platform: args.platform } : {}),
        ...(args.minTotal !== undefined ? { total: { gte: args.minTotal } } : {}),
      },
      orderBy:
        args.sortBy === "timeDesc"
          ? { referenceTimeLocal: "desc" }
          : { total: "desc" },
      take: args.limit ?? 25,
      select: {
        id: true,
        externalDisplayId: true,
        storeId: true,
        platform: true,
        referenceTimeLocal: true,
        fulfillmentMode: true,
        total: true,
        subtotal: true,
        // Selected so the row can carry a ticket. Returning `subtotal` under a
        // description that invites the model to call it the ticket is the same
        // defect as handing over the raw columns, one step quieter.
        discount: true,
        commission: true,
        orderStatus: true,
        store: { select: STORE_RATES_SELECT },
        _count: { select: { items: true } },
      },
    })

    return orders.map((o) => ({
      id: o.id,
      externalDisplayId: o.externalDisplayId,
      storeId: o.storeId,
      platform: o.platform,
      referenceTimeLocal: o.referenceTimeLocal.toISOString(),
      fulfillmentMode: o.fulfillmentMode,
      total: o.total,
      subtotal: o.subtotal,
      ticket: ticketOf(o),
      ...feeForChat(o, o.store),
      itemCount: o._count.items,
    }))
  },
}

// ---------------------------------------------------------------------------
// getOrderItemFrequency — "what gets ordered together?"
// ---------------------------------------------------------------------------

const itemFrequencyParams = z
  .object({
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema,
    minOrders: z.number().int().min(1).optional().default(5),
    limit: z.number().int().min(1).max(50).optional().default(20),
  })
  .strict()

type OrderItemFrequencyChatRow = {
  itemName: string
  orderCount: number
  totalQty: number
  totalRevenue: number
  avgPrice: number
}

export const getOrderItemFrequency: ChatTool<
  typeof itemFrequencyParams,
  OrderItemFrequencyChatRow[]
> = {
  name: "getOrderItemFrequency",
  description:
    "Per-item order frequency from order-level data (OtterOrderItem) over a window — distinct from getTopMenuItems (which uses summary tables). Returns how many orders contained each item, total qty, total revenue, and avg price. Use when the user wants order-level signal ('how many orders had a side of fries?') vs daily revenue rollup. Sorted by orderCount desc.",
  parameters: itemFrequencyParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const { from, to } = parseDateRange(args.dateRange)
    if (storeIds.length === 0) return []

    // Grouped in SQL: one row per item name instead of every order line of
    // the window crossing the wire to be counted here. The day bounds are the
    // old `gte from, lte 23:59:59.999` as a half-open range, and the revenue
    // is still SUM(quantity * price), so avgPrice stays revenue / quantity.
    const minOrders = args.minOrders ?? 5
    const grouped = await ctx.prisma.$queryRaw<
      Array<{ itemName: string; orderCount: number; totalQty: number; totalRevenue: number }>
    >(Prisma.sql`
      SELECT i."name" AS "itemName",
             count(DISTINCT i."orderId")::int AS "orderCount",
             sum(i."quantity")::float8 AS "totalQty",
             sum(i."quantity" * i."price")::float8 AS "totalRevenue"
        FROM "OtterOrder" o
        -- Lines reached through the orders in range (index on orderId), not
        -- a hash join over every order line ever; OFFSET 0 keeps the planner
        -- from flattening it back. Same shape as item-discounts.ts.
        CROSS JOIN LATERAL (
          SELECT x."name", x."quantity", x."price", x."orderId"
            FROM "OtterOrderItem" x
           WHERE x."orderId" = o."id"
          OFFSET 0
        ) i
       WHERE o."storeId" IN (${Prisma.join(storeIds)})
         AND o."referenceTimeLocal" >= ${from.toISOString().slice(0, 10)}::date
         AND o."referenceTimeLocal" < (${to.toISOString().slice(0, 10)}::date + 1)
       GROUP BY i."name"
      HAVING count(DISTINCT i."orderId") >= ${minOrders}
       ORDER BY "orderCount" DESC, i."name" ASC
       LIMIT ${args.limit ?? 20}`)

    return grouped.map((g) => ({
      itemName: g.itemName,
      orderCount: Number(g.orderCount),
      totalQty: Number(g.totalQty),
      totalRevenue: Number(g.totalRevenue),
      // Revenue over quantity, the same two numbers printed beside it. The
      // unweighted mean of each line's listed price counted a line of one
      // as much as a line of six, so `avgPrice` and `totalRevenue /
      // totalQty` could disagree about the same item in the same answer —
      // and a model asked to check its own arithmetic will do that division.
      avgPrice: Number(g.totalQty) > 0 ? Number(g.totalRevenue) / Number(g.totalQty) : 0,
    }))
  },
}
