import { beforeEach, describe, expect, it, vi } from "vitest"

const { summary, sent, closures, stores, drawers } = vi.hoisted(() => ({ drawers: vi.fn(), summary: vi.fn(), sent: vi.fn(), closures: vi.fn(), stores: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { otterDailySummary: { findMany: summary, groupBy: sent }, checkClosure: { findMany: closures }, otterDrawer: { findMany: drawers } } }))
vi.mock("@/lib/account-stores", () => ({ getAccountStores: stores }))
vi.mock("@/lib/counter/today", () => ({ counterToday: () => new Date("2026-03-18T20:00:00Z") }))

import { loadCashView } from "@/lib/counter/adapters/cash"

const range = { start: new Date(2026, 2, 17), end: new Date(2026, 2, 17) }

beforeEach(() => {
  stores.mockResolvedValue([{ id: "a", name: "Glendale", lifecycleStage: "ready", cashShortLimit: 5 }, { id: "b", name: "Hollywood", lifecycleStage: "ready", cashShortLimit: 20 }])
  drawers.mockReset().mockResolvedValue([
    { storeId: "b", openedAt: new Date("2026-03-16T16:05:00Z"), closedAt: null, startCash: 200, cashSales: 110, cashRefunds: 0, paidIn: 5, paidOut: 15, counted: 290 },
  ])
  closures.mockResolvedValue([])
  sent.mockReset().mockResolvedValue([{ storeId: "b", date: new Date("2026-03-17T00:00:00Z") }])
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
    expect(sent.mock.calls[0][0].where.store).toEqual({ accountId: "acc", isActive: true })
    expect(v.weeks[7].byStore.b.days[1].note).toBe("No cash")
    expect(closures.mock.calls[0][0].where.store).toEqual({ accountId: "acc", isActive: true })
    expect(v.weeks[7].byStore.b.sum.total).toBe(100)
    expect(drawers).toHaveBeenCalledTimes(1)
    expect(drawers.mock.calls[0][0].where).toEqual({
      store: { accountId: "acc", isActive: true }, storeId: undefined,
      openedAt: { gte: new Date("2026-01-23T00:00:00Z"), lt: new Date("2026-03-24T00:00:00Z") },
    })
    // $10 short, inside this store's own $20 limit.
    expect(v.weeks[7].byStore.b.days[0].gap).toEqual({ text: "$10 short", exact: "$10.00 short", tone: "ok" })
  })

  it("keeps a store's colour when it is shown alone, and shows nothing for a store of another account", async () => {
    expect((await loadCashView({ range, storeId: "b", accountId: "acc" })).stores).toEqual([{ id: "b", name: "Hollywood", tone: 1 }])
    expect((await loadCashView({ range, storeId: "elsewhere", accountId: "acc" })).stores).toEqual([])
  })

  it("opens on this week when the range runs past today, and leaves out a store that has not opened", async () => {
    stores.mockResolvedValue([{ id: "a", name: "Glendale", lifecycleStage: "pre_open" }, { id: "b", name: "Hollywood", lifecycleStage: "ready" }])
    const v = await loadCashView({ range: { start: range.start, end: new Date(2026, 3, 9) }, storeId: null, accountId: "acc" })
    expect(v.weeks[7].key).toBe("2026-03-16")
    expect(v.stores.map((s) => s.id)).toEqual(["b"])
  })
})
