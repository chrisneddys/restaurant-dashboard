import { beforeEach, describe, expect, it, vi } from "vitest"

const { summary, closures, stores } = vi.hoisted(() => ({ summary: vi.fn(), closures: vi.fn(), stores: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { otterDailySummary: { findMany: summary }, checkClosure: { findMany: closures } } }))
vi.mock("@/lib/account-stores", () => ({ getAccountStores: stores }))
vi.mock("@/lib/counter/today", () => ({ counterToday: () => new Date("2026-03-18T20:00:00Z") }))

import { loadCashView } from "@/lib/counter/adapters/cash"

const range = { start: new Date(2026, 2, 17), end: new Date(2026, 2, 17) }

beforeEach(() => {
  stores.mockResolvedValue([{ id: "a", name: "Glendale" }, { id: "b", name: "Hollywood" }])
  closures.mockResolvedValue([])
  summary.mockReset().mockResolvedValue([
    { storeId: "b", date: new Date("2026-03-16T00:00:00Z"), fpNetSales: 100, fpLostRevenue: 0, fpTaxCollected: 10, tillPaidIn: 5, tillPaidOut: -15 },
  ])
})

describe("loadCashView", () => {
  it("reads only this account's cash rows, once, for the whole eight weeks", async () => {
    const v = await loadCashView({ range, storeId: null, accountId: "acc" })
    expect(summary).toHaveBeenCalledTimes(1)
    expect(summary.mock.calls[0][0].where).toEqual({
      store: { accountId: "acc", isActive: true }, storeId: undefined, platform: "css-pos", paymentMethod: "CASH",
      date: { gte: new Date("2026-01-26T00:00:00Z"), lte: new Date("2026-03-22T00:00:00Z") },
    })
    expect(closures.mock.calls[0][0].where.store).toEqual({ accountId: "acc", isActive: true })
    expect(v.weeks[7].byStore.b.sum.total).toBe(100)
  })

  it("keeps a store's colour when it is shown alone, and shows nothing for a store of another account", async () => {
    expect((await loadCashView({ range, storeId: "b", accountId: "acc" })).stores).toEqual([{ id: "b", name: "Hollywood", tone: 1 }])
    expect((await loadCashView({ range, storeId: "elsewhere", accountId: "acc" })).stores).toEqual([])
  })
})
