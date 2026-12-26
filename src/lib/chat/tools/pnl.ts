import { shortStoreName } from "@/lib/checks/names"
import { z } from "zod"
import { ymdUTC as ymd } from "@/lib/date-utils"
import { businessDay } from "@/lib/counter/business-date"
import {
  bucketSummariesByPeriod,
  buildPeriods,
  channelMix,
  computeStorePnL,
  consolidateRows,
  monthlyFromFrequency,
  CUSTOM_FIXED_CODE_PREFIX,
  type CustomFixedExpense,
  type ExpenseFrequency,
  type Granularity,
  summarySlices,
  type OtterSummaryRow,
  type Period,
  type PnLRow,
} from "@/lib/pnl"
import { loadLaborCost, laborByPeriods, hasFixedLabor } from "@/lib/counter/labor-cost"
import {
  bucketCommission,
  loadOrderFeeGroups,
  type StoreCommissionRates,
} from "@/lib/counter/commission"
import {
  dateRangeSchema,
  parseDateRange,
  resolveStoreIds,
  storeIdsSchema,
} from "./_shared"
import type { ChatTool, ChatToolContext } from "./types"
import { FOOD_COST_ROWS } from "@/lib/counter/food-cost-scope"
import { foodCostValues, loadDailyFoodCost } from "@/app/actions/store/pnl-actions"

/**
 * P&L summary for the chat assistant.
 *
 * Returns the full P&L matrix (every GL row + subtotals + operating costs)
 * plus pre-rolled totals so the model can answer line-item questions
 * ("DoorDash sales", "discounts", "rent", "labor %") and headline questions
 * ("are we profitable?", "what's our COGS %?") from a single tool call.
 *
 * All numbers come from `computeStorePnL` — the same pure function the
 * dashboard's /pnl pages use — so chat answers track the dashboard exactly.
 *
 * Food cost is the statement's own: `loadDailyFoodCost` (food cost per
 * store-day, summed in the database as exact decimals, COSTED and
 * MISSING_COST rows, Packaging and UNMAPPED out, the account's stores only),
 * bucketed by `foodCostValues`, the statement's arithmetic. It used to add the
 * rows here in whatever order `findMany` returned them and count COSTED rows
 * only, so it could read lower than the P&L page by a MISSING_COST row's
 * partial cost and differ from it in the last bits.
 *
 * Sign convention (matches `computeStorePnL`): in `rows[].values[]`, sales
 * rows are positive; commissions, COGS, labor, rent, cleaning, towels are
 * negative. The `totals` block returns positive magnitudes for cost-side
 * fields (`cogsDollars`, `laborDollars`, etc.) for prose convenience.
 */

const params = z
  .object({
    storeIds: storeIdsSchema,
    dateRange: dateRangeSchema,
    granularity: z
      .enum(["daily", "weekly", "monthly"])
      .optional()
      .describe(
        "Period bucket size. Pass 'daily' whenever the user asks for per-day detail (most common — 'profit per day', 'sales each day', 'best day this week', 'what was Monday'). Pass 'weekly' only for multi-week trend questions spanning 4+ weeks. Pass 'monthly' for month-over-month. The phrase 'this week' or 'for the week' describes the date range, not the bucket size — still pass 'daily' if the user wants day-level numbers. Defaults to 'daily' for ≤ 14-day windows, else 'weekly'.",
      ),
    comparePrevious: z
      .boolean()
      .optional()
      .default(false)
      .describe(
        "When true, also compute the period to compare with (the same weekdays a week earlier for a week or less, else the span right before) and return pp/dollar deltas. Today is left out of the comparison while it is still trading.",
      ),
  })
  .strict()

type Params = z.infer<typeof params>

type StoreFixed = {
  id: string
  name: string
  fixedMonthlyLabor: number | null
  fixedMonthlyRent: number | null
  fixedMonthlyTowels: number | null
  fixedMonthlyCleaning: number | null
  uberCommissionRate: number
  doordashCommissionRate: number
  uberPickupCommissionRate: number | null
  doordashPickupCommissionRate: number | null
  grubhubCommissionRate: number | null
  employerPayrollTaxRate: number | null
  targetCogsPct: number | null
}

type SummaryRow = OtterSummaryRow & {
  storeId: string
  date: Date
  fpOrderCount: number | null
  tpOrderCount: number | null
}

/** A store-day that has at least one food-cost row, of any status. */
type CogsDay = {
  storeId: string
  date: Date
}

export interface PnlTotals {
  grossSales: number
  netAfterCommissions: number
  /** Card processing fees, positive. In `bottomLine`, not in `fixedCostsTotal`. */
  cardFeesDollars: number
  cogsDollars: number
  cogsPct: number
  grossProfit: number
  grossMarginPct: number
  laborDollars: number
  laborPct: number
  rentDollars: number
  rentPct: number
  fixedCostsTotal: number
  bottomLine: number
  netMarginPct: number
  /** Sales-weighted target across stores; null unless every store that sold has a target. */
  targetCogsPct: number | null
  /** cogsPct − targetCogsPct (negative = under target = good). */
  vsTargetPp: number | null
  orderCount: number
  avgTicket: number
  cashSales: number
  cashPct: number
  cardSales: number
  cardPct: number
  /** fixedCostsTotal / (1 − cogsPct − effectiveCommissionRate). Null when denominator ≤ 0. */
  breakEvenSales: number | null
}

export interface PnlPeriodCell {
  label: string
  startDate: string
  endDate: string
  days: number
  isPartial: boolean
}

interface PnlChannelCell {
  channel: string
  amount: number
  pctOfTotal: number
}

export interface PnlStoreBlock {
  storeId: string
  storeName: string
  rows: PnLRow[]
  totals: PnlTotals
  channelMix: PnlChannelCell[]
}

export interface PnlSummaryResult {
  scope: {
    storeCount: number
    storeNames: string[]
    dateFrom: string
    dateTo: string
    granularity: Granularity
  }
  rows: PnLRow[]
  periods: PnlPeriodCell[]
  totals: PnlTotals
  channelMix: PnlChannelCell[]
  perStore?: PnlStoreBlock[]
  previousPeriod?: {
    /** The period compared with, and the last day the current side was read through. */
    from: string
    to: string
    comparedThrough: string
    totals: PnlTotals
    deltas: {
      grossSalesDollars: number
      cogsPp: number
      laborPp: number
      marginPp: number
      bottomLineDollars: number
      orderCountDelta: number
      avgTicketDelta: number
    }
  }
  caveats: string[]
}

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)

/** Default granularity: daily for short windows, weekly for longer ones. */
function defaultGranularity(from: Date, to: Date): Granularity {
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1
  return days <= 14 ? "daily" : "weekly"
}

/** Store-days with any food-cost row (every status) per period, so a period
 * with sales and no rows at all reads as "refill hasn't run yet". The dollars
 * are not here: they come from `loadDailyFoodCost`. */
function costedDaysPerPeriod(days: CogsDay[], periods: Period[]): number[] {
  const counts = periods.map(() => 0)
  for (const r of days) {
    const t = r.date.getTime()
    const idx = periods.findIndex(
      (p) => t >= p.startDate.getTime() && t <= p.endDate.getTime(),
    )
    if (idx === -1) continue
    counts[idx]++
  }
  return counts
}

/** Sum (fpOrderCount + tpOrderCount) per period. */
function bucketOrderCount(rows: SummaryRow[], periods: Period[]): number[] {
  const counts = periods.map(() => 0)
  for (const r of rows) {
    const t = r.date.getTime()
    const idx = periods.findIndex(
      (p) => t >= p.startDate.getTime() && t <= p.endDate.getTime(),
    )
    if (idx === -1) continue
    counts[idx] += (r.fpOrderCount ?? 0) + (r.tpOrderCount ?? 0)
  }
  return counts
}

/** Window-level sales-weighted target. Null unless every store that sold has one: one store's target never grades the others. */
function weightedTarget(stores: StoreFixed[], salesByStore: Map<string, number>): number | null {
  let weightedNum = 0
  let weightDen = 0
  for (const s of stores) {
    const w = salesByStore.get(s.id) ?? 0
    if (w <= 0) continue
    if (s.targetCogsPct == null) return null
    weightedNum += s.targetCogsPct * w
    weightDen += w
  }
  return weightDen > 0 ? weightedNum / weightDen : null
}

/** Pull the row by code and sum across periods. */
function rowSum(rows: PnLRow[], code: string): number {
  const r = rows.find((x) => x.code === code)
  return r ? sum(r.values) : 0
}

/**
 * Build the totals block from a row matrix + extras.
 *
 * Exported for the business brief (`@/lib/chat/brief`), which loads ONE daily
 * P&L over eight weeks and reads each window (yesterday, week to date, each
 * week) off it by handing this the rows sliced to that window's days — the
 * same sums and ratios a call for that window alone would make.
 */
export function buildTotals(input: {
  rows: PnLRow[]
  orderCount: number
  targetCogsPct: number | null
  fixedCostsTotal: number
  /**
   * The food cost, when the caller has the statement's own figure for it.
   * The combined block passes its stores' food costs added in store order,
   * which is how the statement adds its combined food cost; read off the
   * consolidated row instead, the periods would be added first and the last
   * bits could differ. A store's own block leaves it out: its row, summed, is
   * already the statement's figure for that store.
   */
  cogsDollars?: number
}): PnlTotals {
  const { rows, orderCount, targetCogsPct, fixedCostsTotal } = input
  const grossSales = rowSum(rows, "TOTAL_SALES")
  const netAfterCommissions = rowSum(rows, "NET_COM")
  const cogsRowSum = rowSum(rows, "6100") // negative
  const grossProfit = rowSum(rows, "GROSS_PROFIT")
  const bottomLine = rowSum(rows, "AFTER_FIXED")
  const laborSum = rowSum(rows, "6200") // negative
  const rentSum = rowSum(rows, "7200")   // negative
  const uberComm = rowSum(rows, "COM_UBER")    // negative
  const doordashComm =
    rowSum(rows, "COM_DD") + rowSum(rows, "COM_GH") + rowSum(rows, "COM_OTHER") // negative, every other marketplace
  const cardSales = rowSum(rows, "4010")
  const cashSales = rowSum(rows, "4011")

  const cogsDollars = input.cogsDollars ?? -cogsRowSum
  const laborDollars = -laborSum
  const rentDollars = -rentSum

  const cogsPct = grossSales > 0 ? cogsDollars / grossSales : 0
  const grossMarginPct = grossSales > 0 ? grossProfit / grossSales : 0
  const laborPct = grossSales > 0 ? laborDollars / grossSales : 0
  const rentPct = grossSales > 0 ? rentDollars / grossSales : 0
  const netMarginPct = grossSales > 0 ? bottomLine / grossSales : 0
  const cashPct = grossSales > 0 ? cashSales / grossSales : 0
  const cardPct = grossSales > 0 ? cardSales / grossSales : 0
  const vsTargetPp = targetCogsPct != null ? cogsPct - targetCogsPct : null

  const cardFeesDollars = -rowSum(rows, "CARD_FEES")

  const effectiveCommissionRate =
    grossSales > 0 ? (Math.abs(uberComm) + Math.abs(doordashComm)) / grossSales : 0
  // Card fees move with sales, so they come out of the margin, not the fixed costs.
  const cardFeeRate = grossSales > 0 ? cardFeesDollars / grossSales : 0
  const denom = 1 - cogsPct - effectiveCommissionRate - cardFeeRate
  const breakEvenSales = denom > 0 ? fixedCostsTotal / denom : null

  const avgTicket = orderCount > 0 ? grossSales / orderCount : 0

  return {
    grossSales,
    netAfterCommissions,
    cardFeesDollars,
    cogsDollars,
    cogsPct,
    grossProfit,
    grossMarginPct,
    laborDollars,
    laborPct,
    rentDollars,
    rentPct,
    fixedCostsTotal,
    bottomLine,
    netMarginPct,
    targetCogsPct,
    vsTargetPp,
    orderCount,
    avgTicket,
    cashSales,
    cashPct,
    cardSales,
    cardPct,
    breakEvenSales,
  }
}

/** Per-store labor coverage summary used to write caveats. */
export interface LaborCoverage {
  storeName: string
  /** Total days in the requested window for this store. */
  totalDays: number
  /** Number of days with a labor reading (daily actual, else position sum). */
  coveredDays: number
  /** Whether the store has a fixedMonthlyLabor configured. Stores with no
   *  fixed-budget config are flagged by the separate `laborMissing` caveat
   *  and should NOT be mentioned in the no-actuals caveat. */
  hasFixedMonthlyLabor: boolean
}

/** Build per-store labor caveats based on Harri coverage.
 *
 *  - Stores with coverage >= 80%: no caveat (the row label "Labor (actual)"
 *    carries the meaning).
 *  - Stores with 0 < coverage < 80%: emit a per-store partial caveat.
 *  - Stores with coverage == 0 AND a fixed budget configured: combined into
 *    one caveat naming all the affected stores.
 *  - Stores with no fixed budget configured: skipped (already flagged by the
 *    existing `laborMissing` caveat path in computeWindow).
 */
export function buildLaborCaveats(coverage: LaborCoverage[]): string[] {
  const caveats: string[] = []
  const noActualStores: string[] = []
  for (const c of coverage) {
    if (c.totalDays <= 0) continue
    const pct = c.coveredDays / c.totalDays
    if (pct >= 0.8) continue
    if (c.coveredDays === 0) {
      if (c.hasFixedMonthlyLabor) noActualStores.push(c.storeName)
      continue
    }
    caveats.push(
      `Labor for ${c.storeName}: actual for ${c.coveredDays}/${c.totalDays} days, budgeted estimate for remainder.`,
    )
  }
  if (noActualStores.length > 0) {
    caveats.push(
      `Labor for ${noActualStores.join(", ")}: fixed-monthly budget pro-rated by days, not actuals (no Harri data in this window).`,
    )
  }
  return caveats
}

interface WindowComputation {
  rows: PnLRow[]
  totals: PnlTotals
  perStore: PnlStoreBlock[]
  channelMix: PnlChannelCell[]
  caveats: string[]
}

function emptyComputation(): WindowComputation {
  return {
    rows: [],
    totals: buildTotals({
      rows: [],
      orderCount: 0,
      targetCogsPct: null,
      fixedCostsTotal: 0,
    }),
    perStore: [],
    channelMix: [],
    caveats: [],
  }
}

/** Everything the statement reads for a span, loaded once (six reads in parallel). */
async function loadWindowData(
  ctx: ChatToolContext,
  stores: StoreFixed[],
  overallStart: Date,
  overallEnd: Date,
) {
  const storeIds = stores.map((s) => s.id)
  const [summaries, cogsDays, foodCost, laborCost, fixedExpenseRows, feeGroups] = await Promise.all([
    ctx.prisma.otterDailySummary.findMany({
      where: {
        storeId: { in: storeIds },
        store: { accountId: ctx.accountId },
        date: { gte: overallStart, lte: overallEnd },
      },
      select: {
        storeId: true,
        date: true,
        platform: true,
        paymentMethod: true,
        fpGrossSales: true,
        tpGrossSales: true,
        fpTaxCollected: true,
        tpTaxCollected: true,
        fpDiscounts: true,
        tpDiscounts: true,
        fpServiceCharges: true,
        tpServiceCharges: true,
        tpRefundsAdjustments: true,
        fpLostRevenue: true,
        fpFees: true,
        tillPaidIn: true,
        tillPaidOut: true,
        fpTips: true,
        fpOrderCount: true,
        tpOrderCount: true,
      },
    }),
    // Which store-days have rows at all (the refill caveat). One row per
    // store-day, not every item row.
    ctx.prisma.dailyCogsItem.groupBy({
      by: ["storeId", "date"],
      where: {
        storeId: { in: storeIds },
        store: { accountId: ctx.accountId },
        date: { gte: overallStart, lte: overallEnd },
        // Packaging out, as on the dashboard's food line (`food-cost-scope.ts`).
        ...FOOD_COST_ROWS,
      },
    }),
    // The food line's dollars: the statement's own sums (see the module note).
    loadDailyFoodCost(ctx.accountId, storeIds, overallStart, overallEnd, ctx.prisma),
    // Labor dollars: the dashboard's one rule (daily actual, else position
    // sum, else missing), account-scoped.
    loadLaborCost({ accountId: ctx.accountId, storeIds, startDate: overallStart, endDate: overallEnd }, ctx.prisma),
    ctx.prisma.storeFixedExpense.findMany({
      where: { storeId: { in: storeIds }, store: { accountId: ctx.accountId }, isActive: true },
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: { id: true, storeId: true, label: true, amount: true, frequency: true },
    }),
    // The dashboard's commission: recorded fees + the store-rate estimate.
    loadOrderFeeGroups(
      { accountId: ctx.accountId, storeIds, startDate: overallStart, endDate: overallEnd },
      ctx.prisma,
    ),
  ])
  return { summaries, cogsDays, foodCost, laborCost, fixedExpenseRows, feeGroups }
}

type WindowData = Awaited<ReturnType<typeof loadWindowData>>

/**
 * The statement for a set of periods, from data already loaded. Pure: the
 * per-period rules (the labor line's coverage rule, commission estimates,
 * fixed-cost proration) are `computeStorePnL`'s, applied to THESE periods —
 * so a week computed here as one period is the week the P&L page shows, not
 * the sum of seven daily statements.
 */
function computeFromData(data: WindowData, stores: StoreFixed[], periods: Period[]): WindowComputation {
  if (periods.length === 0 || stores.length === 0) return emptyComputation()
  const { summaries, cogsDays, foodCost, laborCost, fixedExpenseRows, feeGroups } = data
  const ratesByStore = new Map<string, StoreCommissionRates>(stores.map((s) => [s.id, s]))

  const summariesByStore = new Map<string, SummaryRow[]>()
  for (const s of summaries as SummaryRow[]) {
    const arr = summariesByStore.get(s.storeId) ?? []
    arr.push(s)
    summariesByStore.set(s.storeId, arr)
  }
  const cogsDaysByStore = new Map<string, CogsDay[]>()
  for (const r of cogsDays as CogsDay[]) {
    const arr = cogsDaysByStore.get(r.storeId) ?? []
    arr.push(r)
    cogsDaysByStore.set(r.storeId, arr)
  }
  const customExpensesByStore = new Map<string, CustomFixedExpense[]>()
  for (const e of fixedExpenseRows as Array<{
    id: string
    storeId: string
    label: string
    amount: number
    frequency: ExpenseFrequency
  }>) {
    const arr = customExpensesByStore.get(e.storeId) ?? []
    arr.push({
      code: `${CUSTOM_FIXED_CODE_PREFIX}${e.id}`,
      label: e.label,
      monthlyAmount: monthlyFromFrequency(e.amount, e.frequency),
    })
    customExpensesByStore.set(e.storeId, arr)
  }

  const perStore: PnlStoreBlock[] = []
  const refillCaveats = new Set<string>()
  const laborMissing: string[] = []
  const laborCoverage: LaborCoverage[] = []
  const totalDays = periods.reduce((a, p) => a + p.days, 0)

  for (const store of stores) {
    const storeSummaries = summariesByStore.get(store.id) ?? []
    const bucketed = bucketSummariesByPeriod(storeSummaries, periods)
    const cogsValues = foodCostValues(foodCost, store.id, periods)
    const rowCountPerPeriod = costedDaysPerPeriod(cogsDaysByStore.get(store.id) ?? [], periods)
    const orderCounts = bucketOrderCount(storeSummaries, periods)
    const orderCount = sum(orderCounts)

    const harriLaborByPeriod = laborByPeriods(laborCost.stores[store.id], periods)

    const totalCovered = harriLaborByPeriod.reduce((a, h) => a + h.coveredDays, 0)
    laborCoverage.push({
      storeName: shortStoreName(store.name),
      totalDays,
      coveredDays: totalCovered,
      hasFixedMonthlyLabor: hasFixedLabor(store.fixedMonthlyLabor),
    })

    const customFixedExpenses = customExpensesByStore.get(store.id) ?? []
    const computed = computeStorePnL({
      bucketed,
      periods,
      store,
      cogsValues,
      harriLaborByPeriod,
      customFixedExpenses,
      commission: bucketCommission(
        feeGroups.filter((g) => g.storeId === store.id),
        periods,
        ratesByStore,
        summarySlices(storeSummaries),
      ),
    })

    // Refill-gap detection: any period with sales but no cogs rows.
    for (let i = 0; i < periods.length; i++) {
      if (rowCountPerPeriod[i] === 0 && computed.totalSales[i] > 0) {
        refillCaveats.add(`${shortStoreName(store.name)}: ${ymd(periods[i].startDate)} → ${ymd(periods[i].endDate)}`)
      }
    }

    if (!hasFixedLabor(store.fixedMonthlyLabor)) laborMissing.push(shortStoreName(store.name))

    const fixedCostsTotal =
      sum(computed.laborValues) +
      sum(computed.rentValues) +
      sum(computed.cleaningValues) +
      sum(computed.towelsValues) +
      sum(computed.customFixedValues.flat())

    const totalChannelVals = computed.perPeriodSalesValues.reduce<number[]>(
      (acc, periodVals) => {
        for (let i = 0; i < periodVals.length; i++) {
          acc[i] = (acc[i] ?? 0) + periodVals[i]
        }
        return acc
      },
      [],
    )
    const channelGrossTotal = sum(totalChannelVals)
    const storeChannelMix = channelMix(totalChannelVals).map((c) => ({
      channel: c.channel,
      amount: c.amount,
      pctOfTotal: channelGrossTotal > 0 ? c.amount / channelGrossTotal : 0,
    }))

    const totals = buildTotals({
      rows: computed.rows,
      orderCount,
      targetCogsPct: store.targetCogsPct,
      fixedCostsTotal,
    })

    perStore.push({
      storeId: store.id,
      storeName: shortStoreName(store.name),
      rows: computed.rows,
      totals,
      channelMix: storeChannelMix,
    })
  }

  // `consolidateRows` from @/lib/pnl, which is what the P&L page itself
  // consolidates with. The copy that used to live here summed the stores'
  // matrices by ROW INDEX. Custom fixed expenses are per store and appended in
  // each store's own order, so index N is not the same line across stores:
  // Hollywood's rent could be added to Glendale's linen bill and labelled
  // whatever the first store called row N. Merging by code is the whole reason
  // the shared helper exists, and it also gets the unknown flag right — a
  // store that simply does not have a line should not be able to clear it.
  const combinedRows = consolidateRows(
    perStore.map((s) => s.rows),
    periods,
  )

  // Window-level salesByStore for weighted-target computation.
  const salesByStore = new Map<string, number>()
  for (const block of perStore) {
    salesByStore.set(block.storeId, block.totals.grossSales)
  }
  const target = weightedTarget(stores, salesByStore)
  const combinedFixedCostsTotal = sum(perStore.map((s) => s.totals.fixedCostsTotal))
  const combinedOrderCount = sum(perStore.map((s) => s.totals.orderCount))

  const totals = buildTotals({
    rows: combinedRows,
    orderCount: combinedOrderCount,
    targetCogsPct: target,
    fixedCostsTotal: combinedFixedCostsTotal,
    // The statement's combined food cost: each store's, added in store order.
    cogsDollars: sum(perStore.map((s) => s.totals.cogsDollars)),
  })

  // Combined channelMix sums per-store amounts.
  const combinedChannelTotals = new Map<string, number>()
  for (const block of perStore) {
    for (const c of block.channelMix) {
      combinedChannelTotals.set(c.channel, (combinedChannelTotals.get(c.channel) ?? 0) + c.amount)
    }
  }
  const combinedChannelGrand = Array.from(combinedChannelTotals.values()).reduce((a, b) => a + b, 0)
  const combinedChannelMix: PnlChannelCell[] = Array.from(combinedChannelTotals.entries())
    .filter(([, amt]) => amt > 0)
    .map(([channel, amount]) => ({
      channel,
      amount,
      pctOfTotal: combinedChannelGrand > 0 ? amount / combinedChannelGrand : 0,
    }))

  const caveats: string[] = []
  if (laborMissing.length > 0) {
    caveats.push(
      `Labor not configured for: ${laborMissing.join(", ")} — labor totals exclude these stores.`,
    )
  }
  caveats.push(...buildLaborCaveats(laborCoverage))
  if (refillCaveats.size > 0) {
    const sample = Array.from(refillCaveats).slice(0, 3).join("; ")
    const more = refillCaveats.size > 3 ? ` (+${refillCaveats.size - 3} more)` : ""
    caveats.push(`COGS not yet refilled for: ${sample}${more}.`)
  }

  return {
    rows: combinedRows,
    totals,
    perStore,
    channelMix: combinedChannelMix,
    caveats,
  }
}

/** Run the full P&L computation for a single window across the given stores. */
async function computeWindow(input: {
  ctx: ChatToolContext
  stores: StoreFixed[]
  from: Date
  to: Date
  granularity: Granularity
}): Promise<{ result: WindowComputation; periods: Period[] }> {
  const { ctx, stores, from, to, granularity } = input
  const periods = buildPeriods(from, to, granularity)
  if (periods.length === 0 || stores.length === 0) return { result: emptyComputation(), periods }
  const data = await loadWindowData(ctx, stores, periods[0].startDate, periods[periods.length - 1].endDate)
  return { result: computeFromData(data, stores, periods), periods }
}

/** The stores a P&L call covers, with the fixed inputs the statement needs. */
async function loadStores(ctx: ChatToolContext, requested: string[] | undefined): Promise<StoreFixed[]> {
  const storeIds = await resolveStoreIds(ctx, requested)
  return (await ctx.prisma.store.findMany({
    where: { id: { in: storeIds }, accountId: ctx.accountId, isActive: true },
    select: {
      id: true,
      name: true,
      fixedMonthlyLabor: true,
      fixedMonthlyRent: true,
      fixedMonthlyTowels: true,
      fixedMonthlyCleaning: true,
      uberCommissionRate: true,
      doordashCommissionRate: true,
      uberPickupCommissionRate: true,
      doordashPickupCommissionRate: true,
      grubhubCommissionRate: true,
      employerPayrollTaxRate: true,
      targetCogsPct: true,
    },
    orderBy: { name: "asc" },
  })) as StoreFixed[]
}

function periodCells(periods: Period[]): PnlPeriodCell[] {
  return periods.map((p) => ({
    label: p.label,
    startDate: ymd(p.startDate),
    endDate: ymd(p.endDate),
    days: p.days,
    isPartial: p.isPartial,
  }))
}

/** One window the brief reports: `from`..`to` inclusive, `YYYY-MM-DD`. */
export interface PnlWindowSpec {
  key: string
  from: string
  to: string
}

export interface PnlWindowTotals {
  from: string
  to: string
  /** All stores: the combined statement's totals for the window as ONE period. */
  totals: PnlTotals
  perStore: Array<{ storeId: string; storeName: string; totals: PnlTotals }>
}

export interface PnlWindowsResult {
  /** The daily statement over the whole span (every store block included). */
  daily: PnlSummaryResult
  /** Each requested window, computed as a single period of its own. */
  windows: Record<string, PnlWindowTotals>
}

/**
 * THE BRIEF'S P&L: one load, many windows, each window the statement's own.
 *
 * The brief used to sum DAILY rows into its weeks. That is not what the P&L
 * page shows for a week: `computeStorePnL` charges no labor for a day with no
 * sales and no Harri reading when the period is one day, but in a week that
 * has a reading on any other day the same closed day carries its share of the
 * fixed labor budget. So a week with Christmas in it read lower labor and
 * higher "kept" in the chat than on the P&L page. Here each window is
 * computed as ONE period by `computeFromData` — the function the tool runs
 * for any call — from the same rows the daily view uses, so the figures are
 * the P&L page's to the cent, with no extra query (query rule 1).
 *
 * Every window must sit inside `from`..`to`; one that does not is dropped
 * rather than computed from rows that were never loaded.
 */
export async function getPnlWindows(
  ctx: ChatToolContext,
  args: { from: string; to: string; windows: readonly PnlWindowSpec[]; storeIds?: string[] },
): Promise<PnlWindowsResult> {
  const { from, to } = parseDateRange({ from: args.from, to: args.to })
  const stores = await loadStores(ctx, args.storeIds)
  const periods = buildPeriods(from, to, "daily")
  const data =
    periods.length > 0 && stores.length > 0
      ? await loadWindowData(ctx, stores, periods[0].startDate, periods[periods.length - 1].endDate)
      : null
  const daily = data ? computeFromData(data, stores, periods) : emptyComputation()

  const windows: Record<string, PnlWindowTotals> = {}
  for (const w of args.windows) {
    if (w.from < args.from || w.to > args.to || w.from > w.to) continue
    const span = parseDateRange({ from: w.from, to: w.to })
    const days = Math.round((span.to.getTime() - span.from.getTime()) / 86_400_000) + 1
    const period: Period = { label: `${w.from} → ${w.to}`, startDate: span.from, endDate: span.to, days, isPartial: false }
    const c = data ? computeFromData(data, stores, [period]) : emptyComputation()
    windows[w.key] = {
      from: w.from,
      to: w.to,
      totals: c.totals,
      perStore: c.perStore.map((s) => ({ storeId: s.storeId, storeName: s.storeName, totals: s.totals })),
    }
  }

  return {
    daily: {
      scope: {
        storeCount: stores.length,
        storeNames: stores.map((s) => shortStoreName(s.name)),
        dateFrom: ymd(from),
        dateTo: ymd(to),
        granularity: "daily",
      },
      rows: daily.rows,
      periods: periodCells(periods),
      totals: daily.totals,
      channelMix: daily.channelMix,
      perStore: daily.perStore,
      caveats: daily.caveats,
    },
    windows,
  }
}

const DAY_MS = 86_400_000

/**
 * The two spans `comparePrevious` sets side by side, or null when the range is
 * today alone (nothing complete to compare).
 *
 * A week or less goes back exactly seven days, so weekdays line up: Friday to
 * Sunday is compared with the last Friday to Sunday, not with Tuesday to
 * Thursday. A longer span is compared with the one right before it. Today is
 * left out of both sides while it is still trading.
 */
export function comparisonSpan(
  from: Date,
  to: Date,
  today: string,
): { current: { from: Date; to: Date }; prior: { from: Date; to: Date } } | null {
  const todayAt = new Date(`${today}T00:00:00.000Z`).getTime()
  const end = Math.min(to.getTime(), todayAt - (to.getTime() >= todayAt ? DAY_MS : 0))
  if (end < from.getTime()) return null
  const days = Math.round((end - from.getTime()) / DAY_MS) + 1
  const back = (days <= 7 ? 7 : days) * DAY_MS
  return {
    current: { from, to: new Date(end) },
    prior: { from: new Date(from.getTime() - back), to: new Date(end - back) },
  }
}

export const getPnlSummary: ChatTool<typeof params, PnlSummaryResult> = {
  name: "getPnlSummary",
  description:
    "Full P&L for an owner-scoped slice of stores and a date range. Returns the complete row matrix (every GL sales line, commissions, COGS, gross profit, labor, rent, cleaning, towels, any store-specific custom fixed expenses (rows with code prefix FX_), bottom line) plus pre-rolled totals (cogsPct, laborPct, marginPct, breakEvenSales, avgTicket, cashSales/cardSales, vsTargetPp), perStore breakdown, channelMix, and an optional comparePrevious window. ONE call answers most P&L questions — pick the right field/row from the result, do not call again per line item. Sign convention: in rows[].values[], sales are positive; commissions/COGS/labor/rent/cleaning/towels are negative. The totals block returns positive magnitudes for cost fields. Labor uses Harri actuals when available with coverage-aware fallback to the fixed monthly budget; read the labor row's `label` ('Labor (actual)' / 'Labor (partial)' / 'Labor (fixed)') and any `caveats[]` entries to know which.",
  parameters: params,
  async execute(args: Params, ctx) {
    const stores = await loadStores(ctx, args.storeIds)
    const { from, to } = parseDateRange(args.dateRange)
    const granularity: Granularity =
      args.granularity ?? defaultGranularity(from, to)

    const { result, periods } = await computeWindow({
      ctx,
      stores,
      from,
      to,
      granularity,
    })

    const periodsOut: PnlPeriodCell[] = periodCells(periods)

    let previousPeriod: PnlSummaryResult["previousPeriod"]
    const compareNotes: string[] = []
    if (args.comparePrevious && periods.length > 0) {
      const w = comparisonSpan(from, to, businessDay(new Date()))
      if (!w) {
        compareNotes.push(
          "Today is still trading, so it is not compared with a full day. Use compareSales for today against the same hours of another day.",
        )
      } else {
        const [prior, current] = await Promise.all([
          computeWindow({ ctx, stores, from: w.prior.from, to: w.prior.to, granularity }),
          // Today is left out of both sides, so the current side is its own read.
          w.current.to.getTime() === to.getTime()
            ? null
            : computeWindow({ ctx, stores, from: w.current.from, to: w.current.to, granularity }),
        ])
        const cur = (current ?? { result }).result.totals
        const prev = prior.result.totals
        previousPeriod = {
          from: ymd(w.prior.from),
          to: ymd(w.prior.to),
          comparedThrough: ymd(w.current.to),
          totals: prev,
          deltas: {
            grossSalesDollars: cur.grossSales - prev.grossSales,
            cogsPp: cur.cogsPct - prev.cogsPct,
            laborPp: cur.laborPct - prev.laborPct,
            marginPp: cur.netMarginPct - prev.netMarginPct,
            bottomLineDollars: cur.bottomLine - prev.bottomLine,
            orderCountDelta: cur.orderCount - prev.orderCount,
            avgTicketDelta: cur.avgTicket - prev.avgTicket,
          },
        }
        if (current) {
          compareNotes.push(
            `The change against the period before stops at ${ymd(w.current.to)}: today is still trading. The totals above include today so far.`,
          )
        }
      }
    }

    return {
      scope: {
        storeCount: stores.length,
        storeNames: stores.map((s) => shortStoreName(s.name)),
        dateFrom: ymd(from),
        dateTo: ymd(to),
        granularity,
      },
      rows: result.rows,
      periods: periodsOut,
      totals: result.totals,
      channelMix: result.channelMix,
      perStore: stores.length > 1 ? result.perStore : undefined,
      previousPeriod,
      caveats: [...result.caveats, ...compareNotes],
    }
  },
}

