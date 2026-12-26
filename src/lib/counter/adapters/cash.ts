import { getAccountStores } from "@/lib/account-stores"
import { buildCashView, cashSpan, type CashView } from "@/lib/counter/cash-days"
import { isoDay, type DateRange } from "@/lib/counter/date-range"
import { counterToday } from "@/lib/counter/today"
import { businessDay } from "@/lib/counter/business-date"
import { prisma } from "@/lib/prisma"

/**
 * The Cash tab on both Analytics pages, desk and phone: one read of eight
 * weeks of cash rows and one of the closed days, side by side.
 */
export async function loadCashView(input: { range: DateRange; storeId: string | null; accountId: string }): Promise<CashView> {
  const end = isoDay(input.range.end)
  const { from, to } = cashSpan(end)
  const date = { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) }
  // A store id from another account matches nothing here, never everything.
  const mine = { accountId: input.accountId, isActive: true }
  const storeId = input.storeId ?? undefined

  const [accountStores, rows, closures] = await Promise.all([
    getAccountStores(input.accountId),
    prisma.otterDailySummary.findMany({
      where: { store: mine, storeId, date, platform: "css-pos", paymentMethod: "CASH" },
      select: { storeId: true, date: true, fpNetSales: true, fpLostRevenue: true, fpTaxCollected: true, tillPaidIn: true, tillPaidOut: true },
    }),
    prisma.checkClosure.findMany({
      where: { store: mine, storeId, businessDate: date },
      select: { storeId: true, businessDate: true },
    }),
  ])

  const stores = accountStores
    .map((s, tone) => ({ id: s.id, name: s.name, tone }))
    .filter((s) => input.storeId === null || s.id === input.storeId)

  return buildCashView({
    stores,
    rows: rows.map((r) => ({
      storeId: r.storeId,
      day: r.date.toISOString().slice(0, 10),
      net: r.fpNetSales,
      lost: r.fpLostRevenue,
      tax: r.fpTaxCollected,
      paidIn: r.tillPaidIn,
      paidOut: r.tillPaidOut,
    })),
    closed: new Set(closures.map((c) => `${c.storeId}|${c.businessDate.toISOString().slice(0, 10)}`)),
    end,
    today: businessDay(counterToday()),
  })
}
