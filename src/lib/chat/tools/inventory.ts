// Phase 1 — Coverage gap: expose the inventory surface to the chat.
//
// All four tools are read-only and owner-scoped. The dashboard / coverage
// wrappers reuse server actions that do their own session lookup; the
// stock-count and adjustment tools query Prisma directly through the
// owner-scoped store list.

import { z } from "zod"
import { resolveStoreIds, storeIdsSchema, ymd } from "./_shared"
import type { ChatTool } from "./types"
import { loadStoresLines } from "@/lib/counter/adapters/inventory-shelf"
import { DEFAULT_COVER_DAYS } from "@/lib/counter/draft-orders"
import { needsOrderNow, type ShelfState } from "@/lib/counter/shelf-state"
import { itemWords } from "./invoices"
import { getInventoryCoverageHealth } from "@/app/actions/inventory/coverage-health-actions"
import { pageSize } from "@/lib/paging"
import { loadShownUnits } from "@/lib/counter/adapters/shown-units"
import { shortStoreName } from "@/lib/checks/names"
import { itemNames, loggedAmount } from "./item-words"

// ---------------------------------------------------------------------------
// getInventoryStatus
// ---------------------------------------------------------------------------

const inventoryStatusParams = z
  .object({
    storeIds: storeIdsSchema,
    item: z
      .string()
      .min(2)
      .optional()
      .describe("Part of an item's name for a question about one thing: 'lettuce', 'buns'."),
    only: z
      .enum(["all", "order_now", "order_soon"])
      .optional()
      .default("all")
      .describe("'order_now' = out, or has to be ordered today. 'order_soon' = has an order-by day coming. 'all' = every item."),
    limit: z.number().int().min(1).max(200).optional().default(40).describe("Items per store."),
  })
  .strict()

type InventoryItemRow = {
  itemId: string
  item: string
  /** What was on the shelf at the last count, as people know it: "2 cases + 3 bags". Null when not counted. */
  counted: string | null
  /** The same in one unit: "70 lb". */
  amount: string | null
  /** The Inventory page's own words: "Out", "Order today", "Order by Thu, Nov 12", "Fine". */
  state: string
  orderNow: boolean
  orderSoon: boolean
  /** The draft order's amount: "3 cases". */
  order: string | null
  runsOut: string | null
  daysLeft: number | null
  vendor: string | null
  /** The day of the count these numbers are from, when older than the store's last one. */
  countedOn: string | null
  note: string | null
}

export type StoreInventoryStatus = {
  storeId: string
  storeName: string
  /** Null: this store has no finished count, so nothing about its stock is known. */
  lastCount: { day: string; ago: string } | null
  /** Null when not counted yet. Never read a null as zero. */
  toOrderNow: number | null
  toOrderSoon: number | null
  items: InventoryItemRow[]
  moreItems: number
}

const STATE_ORDER: Record<ShelfState, number> = {
  out: 0,
  order_now: 1,
  order_soon: 2,
  cant_tell: 3,
  ok: 4,
  in_stock: 5,
  not_counted: 6,
}

export const getInventoryStatus: ChatTool<typeof inventoryStatusParams, { stores: StoreInventoryStatus[] }> = {
  name: "getInventoryStatus",
  description:
    "What is on the shelf and what to order, per store, exactly as the Inventory page says it: the last count's amount, the state in words, the amount to order, the day it runs out and the vendor. Use for 'what do I need to order?', 'how much X do we have left?', 'when does Y run out?' (pass item for one thing). toOrderNow null means that store has not been counted yet: say so, never 'nothing to order'.",
  parameters: inventoryStatusParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const stores = await ctx.prisma.store.findMany({
      where: { id: { in: storeIds }, accountId: ctx.accountId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    })
    return { stores: await loadInventoryStatus(ctx.accountId, stores, args) }
  },
}

/**
 * The Inventory page's own lines, for the chat and for the Ask brief (which is
 * rebuilt after a sync with no signed-in session, so it holds an account and
 * not a login). One read of each kind for all the stores asked.
 *
 * It used to read the older reorder dashboard, whose names, statuses and
 * reorder counts were its own: the chat could say 12 to reorder beside a page
 * that said 4.
 */
export async function loadInventoryStatus(
  accountId: string,
  stores: ReadonlyArray<{ id: string; name: string }>,
  q: { item?: string; only?: "all" | "order_now" | "order_soon"; limit?: number } = {},
): Promise<StoreInventoryStatus[]> {
  const loaded = await loadStoresLines(accountId, stores.map((s) => s.id), DEFAULT_COVER_DAYS)
  const words = q.item ? itemWords(q.item) : []
  const limit = q.limit ?? 40
  return stores.map((store, i) => {
    const { lines, lastCount, toOrder } = loaded[i]
    // An item counted at two stops is one item to order: its worst line speaks.
    const byItem = new Map<string, (typeof lines)[number]>()
    for (const l of lines) {
      const have = byItem.get(l.ingredientId)
      if (!have || STATE_ORDER[l.state] < STATE_ORDER[have.state]) byItem.set(l.ingredientId, l)
    }
    const items = [...byItem.values()]
    const picked = items
      .filter((l) => words.every((w) => w.some((v) => l.name.toLowerCase().includes(v))))
      .filter((l) =>
        q.only === "order_now" ? needsOrderNow(l.state) && !l.onTheWay : q.only === "order_soon" ? l.state === "order_soon" : true,
      )
      .sort(
        (a, b) =>
          STATE_ORDER[a.state] - STATE_ORDER[b.state] ||
          (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) ||
          a.name.localeCompare(b.name),
      )
    return {
      storeId: store.id,
      storeName: shortStoreName(store.name),
      lastCount: lastCount ? { day: lastCount.day, ago: lastCount.ago } : null,
      toOrderNow: toOrder,
      toOrderSoon: toOrder === null ? null : items.filter((l) => l.state === "order_soon").length,
      items: picked.slice(0, limit).map((l) => ({
        itemId: l.ingredientId,
        item: l.name,
        counted: l.typed,
        amount: l.amount,
        state: l.state === "order_soon" ? (l.when ?? l.stateText) : l.stateText,
        orderNow: needsOrderNow(l.state) && !l.onTheWay,
        orderSoon: l.state === "order_soon",
        order: l.order,
        runsOut: l.runsOut,
        daysLeft: l.daysLeft,
        vendor: l.vendor,
        countedOn: l.from,
        note: l.note,
      })),
      moreItems: Math.max(0, picked.length - limit),
    }
  })
}

// ---------------------------------------------------------------------------
// getInventoryCoverage
// ---------------------------------------------------------------------------

const coverageParams = z
  .object({
    storeId: z.string().min(1),
  })
  .strict()

type InventoryCoverageChatResult = {
  storeId: string
  storeName: string
  windowStart: string
  windowEnd: string
  totalSalesRevenue: number
  mappedRevenue: number
  unmappedRevenue: number
  coveragePct: number | null
  conversionGapCount: number
}

export const getInventoryCoverage: ChatTool<
  typeof coverageParams,
  InventoryCoverageChatResult | { ok: false; error: string }
> = {
  name: "getInventoryCoverage",
  description:
    "Diagnostic: what fraction of the last 7 days of sales revenue is mapped to a costed recipe (and therefore visible to inventory depletion). coveragePct < 0.85 means food cost / depletion numbers are missing significant volume — surface this caveat when answering ANY food-cost or inventory question. conversionGapCount counts SKU matches with cross-unit conversions still on default factor 1 (likely-bogus passthroughs).",
  parameters: coverageParams,
  async execute(args, ctx) {
    const result = await getInventoryCoverageHealth({ storeId: args.storeId })
    if (!result) return { ok: false, error: "no_session" }
    if (!result.ok) return { ok: false, error: result.error }
    void ctx
    const d = result.data
    return {
      storeId: d.storeId,
      storeName: shortStoreName(d.storeName),
      windowStart: ymd(d.windowStart),
      windowEnd: ymd(d.windowEnd),
      totalSalesRevenue: d.totalSalesRevenue,
      mappedRevenue: d.mappedRevenue,
      unmappedRevenue: d.unmappedRevenue,
      coveragePct: d.coveragePct,
      conversionGapCount: d.conversionGapCount,
    }
  },
}

// ---------------------------------------------------------------------------
// listStockCounts
// ---------------------------------------------------------------------------

const listCountsParams = z
  .object({
    storeIds: storeIdsSchema,
    limit: z.number().int().min(1).max(50).optional().default(15),
    statusFilter: z
      .enum(["IN_PROGRESS", "COMPLETED", "ABANDONED"])
      .optional()
      .describe("Restrict to one count status. Omit for all."),
  })
  .strict()

type StockCountChatRow = {
  id: string
  storeId: string
  status: string
  countedAt: string
  completedAt: string | null
  note: string | null
  lineCount: number
}

export const listStockCountsTool: ChatTool<
  typeof listCountsParams,
  StockCountChatRow[]
> = {
  name: "listStockCounts",
  description:
    "Lists recent physical inventory counts. status: IN_PROGRESS (operator started, not yet completed), COMPLETED (delta + calibration jobs ran), ABANDONED. Use to answer 'when did we last count?', 'how often are we counting?', 'is there an open count?'. Sorted by countedAt desc.",
  parameters: listCountsParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    // `args` is written by the model, so this is bounded like any other
    // caller-supplied page size.
    const limit = pageSize(args.limit, 15)
    const rows = await ctx.prisma.stockCount.findMany({
      where: {
        storeId: { in: storeIds },
        ...(args.statusFilter ? { status: args.statusFilter } : {}),
      },
      orderBy: { countedAt: "desc" },
      take: limit,
      select: {
        id: true,
        storeId: true,
        status: true,
        countedAt: true,
        completedAt: true,
        note: true,
        _count: { select: { lines: true } },
      },
    })
    return rows.map((r) => ({
      id: r.id,
      storeId: r.storeId,
      status: r.status,
      countedAt: r.countedAt.toISOString(),
      completedAt: r.completedAt ? r.completedAt.toISOString() : null,
      note: r.note,
      lineCount: r._count.lines,
    }))
  },
}

// ---------------------------------------------------------------------------
// getRecentInventoryAdjustments
// ---------------------------------------------------------------------------

const adjustmentsParams = z
  .object({
    storeIds: storeIdsSchema,
    sinceDays: z.number().int().min(1).max(180).optional().default(30),
    reasonFilter: z
      .enum(["THEFT", "EXPIRY", "SUPPLIER_RETURN", "DAMAGE", "OTHER"])
      .optional(),
    limit: z.number().int().min(1).max(100).optional().default(25),
  })
  .strict()

type InventoryAdjustmentChatRow = {
  storeId: string
  ingredientName: string
  invoiceName?: string
  /** What `qty` is counted in: "sleeves", or "slices" for a few. */
  unit: string
  occurredAt: string
  qty: number
  reason: string
  note: string | null
  loggedBy: string | null
}

export const getRecentInventoryAdjustments: ChatTool<
  typeof adjustmentsParams,
  InventoryAdjustmentChatRow[]
> = {
  name: "getRecentInventoryAdjustments",
  description:
    "Returns logged manual adjustments to running on-hand (theft, expiry, supplier returns, damage, other). qty is always positive — the value subtracted from stock. Use to answer 'what's been thrown out?', 'any theft logged this month?', 'who logged the latest adjustment?'. Sorted by occurredAt desc. NEVER call out an individual user as a thief — surface the user as the LOGGER of the entry, not the implicated party.",
  parameters: adjustmentsParams,
  async execute(args, ctx) {
    const storeIds = await resolveStoreIds(ctx, args.storeIds)
    const since = new Date()
    since.setDate(since.getDate() - (args.sinceDays ?? 30))
    const rows = await ctx.prisma.inventoryAdjustment.findMany({
      where: {
        storeId: { in: storeIds },
        occurredAt: { gte: since },
        ...(args.reasonFilter ? { reason: args.reasonFilter } : {}),
      },
      orderBy: { occurredAt: "desc" },
      take: args.limit ?? 25,
      select: {
        storeId: true,
        occurredAt: true,
        qty: true,
        reason: true,
        note: true,
        canonicalIngredient: { select: { id: true, name: true, recipeUnit: true } },
        createdByUser: { select: { name: true, email: true } },
      },
    })
    const unitOf = await loadShownUnits(ctx.accountId, ctx.prisma)
    return rows.map((r) => {
      const { id, name: raw, recipeUnit } = r.canonicalIngredient
      const { name, invoiceName } = itemNames(raw)
      return {
        storeId: r.storeId,
        ingredientName: name,
        ...(invoiceName ? { invoiceName } : {}),
        ...(recipeUnit
          ? loggedAmount(r.qty, unitOf({ id, name: raw, recipeUnit }), { name: raw, recipeUnit })
          : { qty: r.qty, unit: "" }),
        occurredAt: r.occurredAt.toISOString(),
        reason: r.reason,
        note: r.note,
        loggedBy: r.createdByUser.name ?? r.createdByUser.email ?? null,
      }
    })
  },
}
