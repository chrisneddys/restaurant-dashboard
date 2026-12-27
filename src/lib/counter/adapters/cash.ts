import { getAccountStores } from "@/lib/account-stores"
import { buildCashView, cashSpan, type CashView } from "@/lib/counter/cash-days"
import { isoDay, type DateRange } from "@/lib/counter/date-range"
import { counterToday } from "@/lib/counter/today"
import { businessDay } from "@/lib/counter/business-date"
import { prisma } from "@/lib/prisma"
import { isOperational } from "@/lib/store-lifecycle"

/**
 * The Cash tab on both Analytics pages, desk and phone: eight weeks of cash
 * rows, which days Otter sent anything for, and the closed days, side by side.
 */
export async function loadCashView(input: { range: DateRange; storeId: string | null; accountId: string }): Promise<CashView> {
  const today = businessDay(counterToday())
  // A range that runs past today still opens on this week, not an empty one ahead.
  const picked = isoDay(input.range.end)
  const end = picked < today ? picked : today
  const { from, to } = cashSpan(end)
  const date = { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T00:00:00.000Z`) }
  // A store id from another account matches nothing here, never everything.
  const mine = { accountId: input.accountId, isActive: true }
  const storeId = input.storeId ?? undefined

  const [accountStores, rows, sent, closures] = await Promise.all([
    getAccountStores(input.accountId),
    prisma.otterDailySummary.findMany({
      where: { store: mine, storeId, date, platform: "css-pos", paymentMethod: "CASH" },
      select: { storeId: true, date: true, fpNetSales: true, fpLostRevenue: true, fpTaxCollected: true, tillPaidIn: true, tillPaidOut: true },
    }),
    // A day with other sales but no cash is a real nothing; a day with no rows at all is a day not in yet.
    prisma.otterDailySummary.groupBy({ by: ["storeId", "date"], where: { store: mine, storeId, date } }),
    prisma.checkClosure.findMany({
      where: { store: mine, storeId, businessDate: date },
      select: { storeId: true, businessDate: true },
    }),
  ])

  const stores = accountStores
    .map((s, tone) => ({ s, tone }))
    // A store that has not opened has no drawer to speak of.
    .filter(({ s }) => isOperational(s) && (input.storeId === null || s.id === input.storeId))
    .map(({ s, tone }) => ({ id: s.id, name: s.name, tone }))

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
    sent: new Set(sent.map((r) => `${r.storeId}|${r.date.toISOString().slice(0, 10)}`)),
    closed: new Set(closures.map((c) => `${c.storeId}|${c.businessDate.toISOString().slice(0, 10)}`)),
    end,
    today,
  })
}
