// finishCount: calibration and the guarded status flip commit together, so a
// double tap or a retry after a crash never applies a recount twice.

import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: () => true }))
vi.mock("@/lib/auth-scope", () => ({
  getSession: vi.fn(async () => ({ user: { id: "u1", accountId: "acct-A", role: "OWNER" } })),
  requireOwnerStore: vi.fn(),
}))
vi.mock("@/lib/prisma", () => ({
  prisma: { stockCount: { findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() } },
}))
const tx = { $executeRaw: vi.fn(), stockCount: { findFirst: vi.fn(), updateMany: vi.fn() }, stockCountLine: { findFirst: vi.fn(async () => null) } }
vi.mock("@/lib/inventory/calibration-update", () => ({
  applyCalibrationUpdatesForCount: vi.fn(
    async (_id: string, _acct: string, finish?: (t: unknown) => Promise<boolean>) =>
      finish ? finish(tx) : true,
  ),
}))
vi.mock("@/lib/inventory/store-inventory-context", () => ({
  loadStoreInventoryContext: vi.fn(),
  runningOnHandFromContext: vi.fn(),
}))

import { prisma } from "@/lib/prisma"
import { applyCalibrationUpdatesForCount } from "@/lib/inventory/calibration-update"
import { finishCount } from "@/lib/counter/actions/count"

/**
 * The count being finished. The other lookup `closeCount` makes, for a count
 * already finished this week (one a week per store), finds none here.
 */
function openIs(count: unknown) {
  vi.mocked(prisma.stockCount.findFirst).mockImplementation((async (args: { where: { status?: string } }) =>
    args.where.status === "COMPLETED" ? null : count) as never)
}

beforeEach(() => {
  vi.clearAllMocks()
  openIs({
    id: "sc-1",
    storeId: "st-1",
    status: "IN_PROGRESS",
    _count: { lines: 3 },
  } as never)
  // Under the store's lock: no count finished this week yet.
  tx.stockCount.findFirst.mockResolvedValue(null)
})

describe("finishCount", () => {
  it("flips IN_PROGRESS → COMPLETED inside the calibration transaction", async () => {
    tx.stockCount.updateMany.mockResolvedValue({ count: 1 })
    expect(await finishCount("sc-1")).toEqual({ ok: true, id: "sc-1" })
    expect(applyCalibrationUpdatesForCount).toHaveBeenCalledWith("sc-1", "acct-A", expect.any(Function))
    expect(tx.stockCount.updateMany).toHaveBeenCalledWith({
      where: { id: "sc-1", storeId: "st-1", status: "IN_PROGRESS" },
      data: { status: "COMPLETED", completedAt: expect.any(Date), countedAt: expect.any(Date) },
    })
    // The store's lock is taken first, and any other count left open is dropped.
    expect(tx.$executeRaw.mock.calls[0][1]).toBe("stock-count:st-1")
    expect(tx.stockCount.updateMany).toHaveBeenLastCalledWith({
      where: { storeId: "st-1", status: "IN_PROGRESS", id: { not: "sc-1" } },
      data: { status: "ABANDONED" },
    })
    // No flip outside the transaction.
    expect(prisma.stockCount.updateMany).not.toHaveBeenCalled()
    expect(prisma.stockCount.update).not.toHaveBeenCalled()
  })

  it("a second call that loses the race reports the count finished", async () => {
    tx.stockCount.updateMany.mockResolvedValue({ count: 0 })
    expect(await finishCount("sc-1")).toEqual({ ok: false, error: "This inventory is already finished" })
  })

  it("refuses when another count for the store was finished this week while this one waited", async () => {
    tx.stockCount.findFirst.mockResolvedValue({ id: "other", countedAt: new Date(), countedByCrewMember: null, countedByUser: { name: "Owner" } })
    expect(await finishCount("sc-1")).toEqual({
      ok: false,
      error: "This week's inventory for this store is already in. The next one opens Monday.",
    })
    expect(tx.stockCount.updateMany).not.toHaveBeenCalled()
  })

  it("an already finished count never reaches calibration", async () => {
    openIs({
      id: "sc-1",
      status: "COMPLETED",
      _count: { lines: 3 },
    } as never)
    expect(await finishCount("sc-1")).toEqual({ ok: false, error: "This inventory is already finished" })
    expect(applyCalibrationUpdatesForCount).not.toHaveBeenCalled()
  })
})
