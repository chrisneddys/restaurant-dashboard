// Server-only, not a server action: nothing in the browser calls these, so
// they are plain functions and cannot be invoked from outside the server.
// Browser saves go through `src/lib/counter/actions/`.
import "server-only"
import { getSession } from "@/lib/auth-scope"
import { startOfDayUTC as startOfDay, ymdUTC as ymd } from "@/lib/date-utils"
// F25 — Cash position forecast. Projects cash inflow vs outflow daily for
// the next 14 days, derived from existing signals only:
//
//   inflow_per_day  = predicted_revenue × (1 − blended_commission_rate)
//   outflow_per_day = Σ Invoice.dueDate matches  +  pro-rated monthly fixed costs
//                     +  hourly pay a store like that weekday usually costs
//   cumulative      = Σ (inflow − outflow) up to that day
//
// `blended_commission_rate` is a rate against TOTAL revenue, because that is
// what `predicted_revenue` is. It used to be `(uberRate + doordashRate) / 2` —
// two marketplace rates, averaged without reference to how much each channel
// actually sold, and then charged against every dollar the store took,
// in-house counter sales included. With rates of 21% and 25% that is 23% off
// the top of revenue that mostly pays no commission at all: on a store that
// does half its trade in-house, daily cash inflow came out roughly 11% low,
// compounding across the horizon into the cumulative line and into the cash
// warning `build-briefing` raises off it. The 0.13 fallback below is the
// giveaway — someone picked that as a whole-revenue blend, and the computed
// branch has been returning nearly double it.
//
// The rate is now `Σ (channel sales × that store's rate for that channel) /
// Σ all sales` over the trailing window, per store, from OtterDailySummary.
// Grubhub and the smaller marketplaces have no rate column, so they sit in
// the denominator with nothing in the numerator — the same convention
// `channel-series.ts` applies to its blended commission, and for the same
// reason: Otter publishes no commission row for them.
//
// Notes / honest framing for the dashboard prose:
//   - Without a starting bank balance, this is a DELTA forecast (cumulative
//     change from today, not absolute balance). The dashboard shows the
//     delta and lets the operator add their own starting balance mentally.
//   - We don't model payout-delay precisely (Otter pays 3P weekly; FP card
//     hits in 1-2 days). We collapse all of that into the daily blended-net
//     inflow because cash-position questions over 14 days don't materially
//     hinge on D+1 vs D+7 alignment.
//   - A day with no revenue forecast is NOT a day of no revenue. Its inflow,
//     net and cumulative are null, and every later day's cumulative is null
//     too, because a running total cannot step over an unknown. Two stores
//     have no successfully trained forecast at all; with `?? 0` their whole
//     horizon read as fixed costs and payables against nothing coming in,
//     and the briefing announced a cash crisis that was a training failure.
//   - A STORE with no forecast anywhere in the horizon is left out whole: its
//     rent, bills and pay go with its missing sales, and it is named in
//     `leftOutStores`. Until 2026-12-24 Glendale's rent and bills were charged
//     against the other two stores' sales.
//   - Pay comes from Harri through `loadLaborCost`, payroll tax included, as on
//     the P&L. A store with Harri readings is charged those and not its monthly
//     labor budget; a store with neither is named in `payMissingStores`. No
//     store had a budget on file on 2026-12-24, so the forecast carried no pay
//     at all, about $2,600 a day for the two stores it covered.

import { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { getAccountStores } from "@/lib/account-stores"
import { daysFromTo, readRevenueForecastDays } from "@/lib/counter/adapters/decisions-forecast-reads"
import { newestGenerationPerDay } from "@/lib/counter/forecast-generation"
import { loadLaborCost, type StoreLaborCost } from "@/lib/counter/labor-cost"
import { forecastRevenueOf } from "@/lib/forecasts/reconciliation-prefs"
import { monthlyCostForDays } from "@/lib/pnl"
import {
  COMMISSION_MIX_DAYS,
  FALLBACK_BLENDED_RATE,
  weightedCommissionRate,
  type CommissionRateStore,
} from "@/lib/commission-blend"

interface SessionUser {
  id: string
  accountId: string
}
interface SessionLike {
  user?: SessionUser | null
}

export interface CashPositionDay {
  date: Date
  predictedRevenue: number | null
  /** Null on a day with no revenue forecast — unknown, not zero. */
  estimatedNetInflow: number | null
  scheduledPayables: number
  proRatedFixedCosts: number
  /** Hourly pay with payroll tax, at what this weekday has been costing. */
  expectedPay: number
  netCashFlow: number | null
  /** Null once any earlier day in the horizon was unforecast. */
  cumulativeNet: number | null
}

export interface CashPositionData {
  storeId: string | null
  storeName: string | null
  horizonDays: number
  blendedCommissionRate: number
  /** Daily fixed-cost allocation, prorated over the average month. */
  proRatedFixedDaily: number
  /** Stores with no sales forecast: none of their sales, bills, rent or pay is in here. */
  leftOutStores: string[]
  /** Stores counted with no pay, because there is neither a Harri reading nor a labor budget. */
  payMissingStores: string[]
  /** Pay over the horizon, payroll tax included. Labor budgets are in the fixed costs instead. */
  totalExpectedPay: number
  /** Days in the horizon with no revenue forecast at all. */
  unforecastDays: number
  /** Sum of all invoices with due dates in the horizon, regardless of day. */
  totalScheduledPayables: number
  /** Summed over the forecast days only; `unforecastDays` says how many are missing. */
  totalEstimatedInflow: number
  /** Null when any day in the horizon was unforecast. */
  endingCumulativeNet: number | null
  days: CashPositionDay[]
}

type GetCashPositionResult =
  | { ok: true; data: CashPositionData }
  | { ok: false; error: "store_not_in_account" }

/** Trailing days the pay is averaged over: four of each weekday. */
const PAY_DAYS = 28
/** Fewer readings than this is not a pattern to project from. */
const PAY_MIN_READINGS = 7

/**
 * What a store's pay usually costs on each weekday (0 = Sunday), or null when
 * Harri has too few days. A weekday with no reading takes the store's average.
 */
function payByWeekday(labor: StoreLaborCost | undefined): number[] | null {
  const days = Object.entries(labor?.byDay ?? {})
  if (days.length < PAY_MIN_READINGS) return null
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
  const all = mean(days.map(([, d]) => d.amount))
  return Array.from({ length: 7 }, (_, weekday) => {
    const same = days
      .filter(([day]) => new Date(`${day}T00:00:00.000Z`).getUTCDay() === weekday)
      .map(([, d]) => d.amount)
    return same.length > 0 ? mean(same) : all
  })
}

interface CashStore extends CommissionRateStore {
  name: string
  fixedMonthlyLabor: number | null
  fixedMonthlyRent: number | null
  fixedMonthlyTowels: number | null
  fixedMonthlyCleaning: number | null
}

export async function getCashPositionForecast(input: {
  storeId?: string
  horizonDays?: number
  asOf?: Date
}): Promise<GetCashPositionResult | null> {
  const session = (await getSession()) as SessionLike | null
  const user = session?.user ?? null
  if (!user) return null

  let storeName: string | null = null
  let allStores: CashStore[]

  if (input.storeId) {
    const store = await prisma.store.findUnique({
      where: { id: input.storeId },
      select: {
        id: true,
        name: true,
        accountId: true,
        uberCommissionRate: true,
        doordashCommissionRate: true,
        fixedMonthlyLabor: true,
        fixedMonthlyRent: true,
        fixedMonthlyTowels: true,
        fixedMonthlyCleaning: true,
      },
    })
    if (!store || store.accountId !== user.accountId) {
      return { ok: false, error: "store_not_in_account" }
    }
    storeName = store.name
    allStores = [store]
  } else {
    // Whole rows from the one store query a request makes — every column
    // read here is on them. See `@/lib/account-stores`.
    allStores = await getAccountStores(user.accountId)
    storeName = "All stores"
  }
  const allStoreIds = allStores.map((s) => s.id)

  const horizonDays = input.horizonDays ?? 14
  const asOf = input.asOf ?? new Date()
  const today = startOfDay(asOf)
  const horizonEnd = new Date(today)
  horizonEnd.setUTCDate(horizonEnd.getUTCDate() + horizonDays)

  const mixStart = new Date(today)
  mixStart.setUTCDate(mixStart.getUTCDate() - COMMISSION_MIX_DAYS)

  // Ends the day before yesterday: UTC's yesterday is still being worked in
  // Los Angeles after 4pm, and a half day would drag its weekday down.
  const payEnd = new Date(today)
  payEnd.setUTCDate(payEnd.getUTCDate() - 2)
  const payStart = new Date(payEnd)
  payStart.setUTCDate(payStart.getUTCDate() - (PAY_DAYS - 1))

  const [revenueRows, payableInvoiceGroups, mixRows, labor] = await Promise.all([
    // The rows Week ahead reads, so both say the same sales for a day.
    readRevenueForecastDays({
      accountId: user.accountId,
      storeIds: allStoreIds,
      range: daysFromTo(today, horizonEnd),
    }),
    prisma.invoice.groupBy({
      by: ["dueDate", "storeId"],
      where: {
        accountId: user.accountId,
        ...(input.storeId ? { storeId: input.storeId } : {}),
        dueDate: { gte: today, lt: horizonEnd },
        isReturn: false,
        status: { not: "REJECTED" },
      },
      _sum: { totalAmount: true },
    }),
    // What each channel actually sold over the trailing window, per store.
    // Both halves summed: a platform row carries its sales in the FP columns
    // or the TP ones depending on who took the order, never in both.
    prisma.$queryRaw<Array<{ storeId: string; platform: string; net: number | null }>>(
      Prisma.sql`
        SELECT
          "storeId",
          "platform",
          SUM(COALESCE("fpNetSales", 0) + COALESCE("tpNetSales", 0))::double precision AS "net"
        FROM "OtterDailySummary"
        WHERE "storeId" IN (${Prisma.join(allStoreIds)})
          AND "date" >= ${mixStart}
          AND "date" < ${today}
        GROUP BY "storeId", "platform"
      `,
    ),
    loadLaborCost({
      accountId: user.accountId,
      storeIds: allStoreIds,
      startDate: payStart,
      endDate: payEnd,
    }),
  ])

  // One figure per store and day, the same pick every other forecast reader makes.
  const revenueByStoreDate = new Map<string, number>()
  const forecastStores = new Set<string>()
  for (const r of newestGenerationPerDay(revenueRows)) {
    revenueByStoreDate.set(`${r.storeId}|${ymd(r.forecastDate)}`, forecastRevenueOf(r).revenue)
    forecastStores.add(r.storeId)
  }

  // With no forecast for any store there is nothing to leave a store out of:
  // every day is unforecast, and says so.
  const stores = forecastStores.size > 0 ? allStores.filter((s) => forecastStores.has(s.id)) : allStores
  const storeIds = new Set(stores.map((s) => s.id))
  const leftOutStores = allStores.filter((s) => !storeIds.has(s.id)).map((s) => s.name)
  const leftOutIds = new Set(allStoreIds.filter((id) => !storeIds.has(id)))

  const payOf = new Map(stores.map((s) => [s.id, payByWeekday(labor.stores[s.id])]))
  const payMissingStores = stores
    .filter((s) => payOf.get(s.id) == null && !((s.fixedMonthlyLabor ?? 0) > 0))
    .map((s) => s.name)
  // `monthlyCostForDays(x, 1)`, not `x / 30`. The rest of the app prorates a
  // monthly fixed cost over the AVERAGE month, 365.25/12 ≈ 30.4375 days, and
  // a second divisor here made the daily rent on this page 1.5% higher than
  // the same rent on the P&L.
  const proRatedFixedDaily =
    monthlyCostForDays(
      stores.reduce(
        (sum, st) =>
          sum +
          // Harri's pay replaces the budget; both would charge it twice.
          (payOf.get(st.id) ? 0 : (st.fixedMonthlyLabor ?? 0)) +
          (st.fixedMonthlyRent ?? 0) +
          (st.fixedMonthlyTowels ?? 0) +
          (st.fixedMonthlyCleaning ?? 0),
        0,
      ),
      1,
    ) ?? 0

  const blendedCommissionRate =
    weightedCommissionRate(
      stores,
      mixRows.filter((r) => storeIds.has(r.storeId)).map((r) => ({
        storeId: r.storeId,
        platform: r.platform,
        net: r.net ?? 0,
      })),
    ) ?? FALLBACK_BLENDED_RATE

  // Bucket invoice payables by due date
  const payablesByDate = new Map<string, number>()
  for (const inv of payableInvoiceGroups) {
    if (!inv.dueDate) continue
    // A bill with no store is the account's own and stays in.
    if (inv.storeId && leftOutIds.has(inv.storeId)) continue
    const key = ymd(inv.dueDate as Date)
    payablesByDate.set(
      key,
      (payablesByDate.get(key) ?? 0) + (inv._sum.totalAmount ?? 0),
    )
  }

  const days: CashPositionDay[] = []
  // Null from the first unforecast day onward: a running total cannot step
  // over an unknown and come out the other side meaning anything.
  let cumulative: number | null = 0
  let totalInflow = 0
  let totalPayables = 0
  let totalExpectedPay = 0
  let unforecastDays = 0

  for (let offset = 0; offset < horizonDays; offset++) {
    const dayDate = new Date(today)
    dayDate.setUTCDate(dayDate.getUTCDate() + offset)
    const key = ymd(dayDate)
    // Known only when every store counted has a figure: one store's sales
    // against two stores' costs is not a day.
    const sales = stores.map((s) => revenueByStoreDate.get(`${s.id}|${key}`) ?? null)
    const predictedRevenue =
      sales.length === 0 || sales.some((v) => v === null) ? null : sales.reduce<number>((a, v) => a + (v ?? 0), 0)
    const weekday = dayDate.getUTCDay()
    // A store expecting nothing is marked closed that day: nobody is paid for it.
    const pay = stores.reduce((a, s, i) => a + (sales[i] === 0 ? 0 : (payOf.get(s.id)?.[weekday] ?? 0)), 0)
    totalExpectedPay += pay
    const scheduled = payablesByDate.get(key) ?? 0
    const fixed = proRatedFixedDaily
    totalPayables += scheduled

    if (predictedRevenue === null) {
      // No forecast row for this day. NOT a day of no revenue — see the
      // header. `?? 0` here charged the day's fixed costs and payables
      // against nothing coming in.
      unforecastDays += 1
      cumulative = null
      days.push({
        date: dayDate,
        predictedRevenue: null,
        estimatedNetInflow: null,
        scheduledPayables: scheduled,
        proRatedFixedCosts: fixed,
        expectedPay: pay,
        netCashFlow: null,
        cumulativeNet: null,
      })
      continue
    }

    const netInflow = predictedRevenue * (1 - blendedCommissionRate)
    const net = netInflow - scheduled - fixed - pay
    if (cumulative !== null) cumulative += net
    totalInflow += netInflow
    days.push({
      date: dayDate,
      predictedRevenue,
      estimatedNetInflow: netInflow,
      scheduledPayables: scheduled,
      proRatedFixedCosts: fixed,
      expectedPay: pay,
      netCashFlow: net,
      cumulativeNet: cumulative,
    })
  }

  return {
    ok: true,
    data: {
      storeId: input.storeId ?? null,
      storeName,
      horizonDays,
      blendedCommissionRate,
      proRatedFixedDaily,
      leftOutStores,
      payMissingStores,
      totalExpectedPay,
      unforecastDays,
      totalScheduledPayables: totalPayables,
      totalEstimatedInflow: totalInflow,
      endingCumulativeNet: cumulative,
      days,
    },
  }
}

