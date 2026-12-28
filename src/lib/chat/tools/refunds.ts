import { z } from "zod"
import { refundsOf } from "@/lib/pnl"
import {
  dateRangeSchema,
  parseDateRange,
  resolveStoreIds,
  storeIdsSchema,
  ymd,
} from "./_shared"
import type { ChatTool } from "./types"

const params = z
  .object({
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema,
    groupBy: z
      .enum(["day", "platform"])
      .optional()
      .default("platform")
      .describe(
        "How to bucket the refunds. 'platform' rolls into Otter's pos_summary_ofo. 'day' returns one row per date.",
      ),
  })
  .strict()

type RefundRow = {
  /** Present when groupBy === 'day'. */
  date?: string
  /** Present when groupBy === 'platform'. */
  platform?: string
  /** Sum of `refundsOf` across the bucket, signed as Otter sends
   *  it: refunds and adjustments arrive negative. Rows are ordered by size
   *  (largest refund first); the sign is not flipped here. */
  refunds: number
}

/**
 * Refunds tool. Reads the same two summary fields as the P&L's refund line
 * (`refundsOf`): delivery-app refunds and adjustments, and in-house lost
 * revenue, so the chat's total and the statement's agree.
 */
export const getRefunds: ChatTool<typeof params, RefundRow[]> = {
  name: "getRefunds",
  description:
    "Returns refunds + adjustments from the Otter daily summary across an owner-scoped slice of stores. Covers every channel: delivery apps (DoorDash / UberEats / Grubhub etc.) and in-house orders at the register or website. The total matches the refunds line on the P&L. groupBy 'platform' is the default; use 'day' for trend questions.",
  parameters: params,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const { from, to } = parseDateRange(args.dateRange)
    const groupKey = args.groupBy ?? "platform"

    if (groupKey === "platform") {
      const grouped = await ctx.prisma.otterDailySummary.groupBy({
        by: ["platform"],
        where: {
          storeId: { in: storeIds },
          date: { gte: from, lte: to },
        },
        _sum: { tpRefundsAdjustments: true, fpLostRevenue: true },
      })
      return grouped
        .map((r) => ({
          platform: r.platform,
          refunds: refundsOf(r._sum),
        }))
        .filter((r) => r.refunds !== 0)
        // Refunds arrive NEGATIVE (see `rowSales` in `@/lib/pnl`), so a plain
        // descending sort put the smallest refund first. Largest by size first.
        .sort((a, b) => Math.abs(b.refunds) - Math.abs(a.refunds))
    }

    const grouped = await ctx.prisma.otterDailySummary.groupBy({
      by: ["date"],
      where: {
        storeId: { in: storeIds },
        date: { gte: from, lte: to },
      },
      _sum: { tpRefundsAdjustments: true, fpLostRevenue: true },
      orderBy: { date: "asc" },
    })
    return grouped
      .map((r) => ({
        date: ymd(r.date as Date),
        refunds: refundsOf(r._sum),
      }))
      .filter((r) => r.refunds !== 0)
  },
}
