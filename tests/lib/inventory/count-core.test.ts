import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The count's shared writes. Owner and crew both come through here; what
 * differs is the scope they pass, and a crew scope must pin the store.
 */

const db = vi.hoisted(() => {
  const d = {
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
    stockCount: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    countItem: { findFirst: vi.fn(), findMany: vi.fn() },
    stockCountLine: { findUnique: vi.fn(), upsert: vi.fn() },
  }
  return d
})
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/inventory/calibration-update", () => ({ applyCalibrationUpdatesForCount: vi.fn() }))
vi.mock("@/lib/inventory/store-inventory-context", () => ({
  loadStoreInventoryContext: vi.fn(async () => ({})),
  runningOnHandFromContext: vi.fn(() => ({ baseAt: null, onHand: 0 })),
}))

import { closeCount, openCount, saveCountStop } from "@/lib/inventory/count-core"

beforeEach(() => {
  vi.clearAllMocks()
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db))
})

describe("openCount", () => {
  it("joins the count already open this week", async () => {
    db.stockCount.findFirst.mockResolvedValue({ id: "open1" })
    expect(await openCount({ storeId: "s1", userId: "u1", crewMemberId: "c1" })).toEqual({ id: "open1", created: false })
    expect(db.stockCount.create).not.toHaveBeenCalled()
  })

  it("drops a stale one and opens a new count under the owner and the crew member", async () => {
    db.stockCount.findFirst.mockResolvedValue(null)
    db.stockCount.create.mockResolvedValue({ id: "new1" })
    expect(await openCount({ storeId: "s1", userId: "u1", crewMemberId: "c1" })).toEqual({ id: "new1", created: true })
    expect(db.stockCount.updateMany.mock.calls[0][0].data).toEqual({ status: "ABANDONED" })
    expect(db.stockCount.create.mock.calls[0][0].data).toMatchObject({
      storeId: "s1",
      countedByUserId: "u1",
      countedByCrewMemberId: "c1",
      status: "IN_PROGRESS",
    })
  })

  it("takes the store's lock, looks again, and joins a count someone opened in between", async () => {
    // Nothing open on the first look; by the time the lock is held, there is.
    db.stockCount.findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "theirs" })
    expect(await openCount({ storeId: "s1", userId: "u1" })).toEqual({ id: "theirs", created: false })
    expect(db.$executeRaw).toHaveBeenCalledTimes(1)
    expect(db.$executeRaw.mock.calls[0][1]).toBe("stock-count:s1")
    expect(db.stockCount.create).not.toHaveBeenCalled()
    expect(db.stockCount.updateMany).not.toHaveBeenCalled()
  })

  it("records no crew member on an owner's own count", async () => {
    db.stockCount.findFirst.mockResolvedValue(null)
    db.stockCount.create.mockResolvedValue({ id: "new2" })
    await openCount({ storeId: "s1", userId: "u1" })
    expect(db.stockCount.create.mock.calls[0][0].data.countedByCrewMemberId).toBeNull()
  })
})

describe("the scope a count is reached through", () => {
  it("an owner reaches any store on the account", async () => {
    db.stockCount.findFirst.mockResolvedValue(null)
    db.countItem.findFirst.mockResolvedValue(null)
    await saveCountStop({ accountId: "acc1" }, { countId: "k1", countItemId: "ci1", values: [1] })
    expect(db.stockCount.findFirst.mock.calls[0][0].where).toEqual({ id: "k1", store: { accountId: "acc1" } })
  })

  it("crew reach only their own store's count, on save and on finish", async () => {
    db.stockCount.findFirst.mockResolvedValue(null)
    db.countItem.findFirst.mockResolvedValue(null)
    const scope = { accountId: "acc1", storeId: "s1" }
    const saved = await saveCountStop(scope, { countId: "k1", countItemId: "ci1", values: [1] })
    expect(saved).toEqual({ ok: false, error: "That count isn't on your account" })
    expect(db.stockCount.findFirst.mock.calls[0][0].where).toEqual({ id: "k1", store: { accountId: "acc1" }, storeId: "s1" })

    const closed = await closeCount(scope, "k1")
    expect(closed).toEqual({ ok: false, error: "That count isn't on your account" })
    expect(db.stockCount.findFirst.mock.calls[1][0].where).toEqual({ id: "k1", store: { accountId: "acc1" }, storeId: "s1" })
  })

  it("will not save into, or finish, a count that is already closed", async () => {
    db.stockCount.findFirst.mockResolvedValue({ id: "k1", storeId: "s1", status: "COMPLETED", startedAt: new Date(), _count: { lines: 3 } })
    db.countItem.findFirst.mockResolvedValue({ id: "ci1" })
    expect((await saveCountStop({ accountId: "acc1" }, { countId: "k1", countItemId: "ci1", values: [1] })).ok).toBe(false)
    expect((await closeCount({ accountId: "acc1" }, "k1")).ok).toBe(false)
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })
})
