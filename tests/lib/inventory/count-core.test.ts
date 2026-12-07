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
    stockCountLine: { findUnique: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
  }
  return d
})
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/inventory/calibration-update", () => ({
  applyCalibrationUpdatesForCount: vi.fn(async (_id: string, _acc: string, finish: (tx: unknown) => Promise<boolean>) => finish(db)),
}))
vi.mock("@/lib/inventory/store-inventory-context", () => ({
  loadStoreInventoryContext: vi.fn(async () => ({})),
  runningOnHandFromContext: vi.fn(() => ({ baseAt: null, onHand: 0 })),
}))

import { closeCount, countDoneThisWeek, openCount, saveCountStop, weekDoneView } from "@/lib/inventory/count-core"

/** What `stockCount.findFirst` answers: a finished count this week, and the open one, asked for separately. */
let weekDone: unknown = null
const open = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  weekDone = null
  open.mockReset().mockResolvedValue(null)
  db.$transaction.mockImplementation(async (fn: (tx: typeof db) => unknown) => fn(db))
  db.stockCount.findFirst.mockImplementation(async (args: { where: { status?: string; id?: string } }) =>
    args.where.status === "COMPLETED" ? weekDone : open(args),
  )
})

describe("openCount", () => {
  it("joins the count already open this week", async () => {
    open.mockResolvedValue({ id: "open1" })
    expect(await openCount({ storeId: "s1", accountId: "acc1", userId: "u1", crewMemberId: "c1" })).toEqual({ id: "open1", created: false })
    expect(db.stockCount.create).not.toHaveBeenCalled()
  })

  it("drops a stale one and opens a new count under the owner and the crew member", async () => {
    db.stockCount.create.mockResolvedValue({ id: "new1" })
    expect(await openCount({ storeId: "s1", accountId: "acc1", userId: "u1", crewMemberId: "c1" })).toEqual({ id: "new1", created: true })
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
    open.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: "theirs" })
    expect(await openCount({ storeId: "s1", accountId: "acc1", userId: "u1" })).toEqual({ id: "theirs", created: false })
    expect(db.$executeRaw).toHaveBeenCalledTimes(1)
    expect(db.$executeRaw.mock.calls[0][1]).toBe("stock-count:s1")
    expect(db.stockCount.create).not.toHaveBeenCalled()
    expect(db.stockCount.updateMany).not.toHaveBeenCalled()
  })

  it("records no crew member on an owner's own count", async () => {
    db.stockCount.create.mockResolvedValue({ id: "new2" })
    await openCount({ storeId: "s1", accountId: "acc1", userId: "u1" })
    expect(db.stockCount.create.mock.calls[0][0].data.countedByCrewMemberId).toBeNull()
  })
})

describe("the scope a count is reached through", () => {
  it("an owner reaches any store on the account", async () => {
    db.countItem.findFirst.mockResolvedValue(null)
    await saveCountStop({ accountId: "acc1" }, { countId: "k1", countItemId: "ci1", values: [1] })
    expect(open.mock.calls[0][0].where).toEqual({ id: "k1", store: { accountId: "acc1" } })
  })

  it("crew reach only their own store's count, on save and on finish", async () => {
    db.countItem.findFirst.mockResolvedValue(null)
    const scope = { accountId: "acc1", storeId: "s1" }
    const saved = await saveCountStop(scope, { countId: "k1", countItemId: "ci1", values: [1] })
    expect(saved).toEqual({ ok: false, error: "That inventory isn't on your account" })
    expect(open.mock.calls[0][0].where).toEqual({ id: "k1", store: { accountId: "acc1" }, storeId: "s1" })

    const closed = await closeCount(scope, "k1")
    expect(closed).toEqual({ ok: false, error: "That inventory isn't on your account" })
    expect(open.mock.calls[1][0].where).toEqual({ id: "k1", store: { accountId: "acc1" }, storeId: "s1" })
  })

  it("will not save into, or finish, a count that is already closed", async () => {
    open.mockResolvedValue({ id: "k1", storeId: "s1", status: "COMPLETED", startedAt: new Date(), _count: { lines: 3 } })
    db.countItem.findFirst.mockResolvedValue({ id: "ci1" })
    expect((await saveCountStop({ accountId: "acc1" }, { countId: "k1", countItemId: "ci1", values: [1] })).ok).toBe(false)
    expect((await closeCount({ accountId: "acc1" }, "k1")).ok).toBe(false)
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })
})

describe("one count a week for each store", () => {
  const done = { id: "done1", countedAt: new Date(), countedByCrewMember: { firstName: "Levon", lastName: "Gambaryan" }, countedByUser: { name: "Owner" } }

  it("opens nothing, and resumes nothing, once this week's count is finished", async () => {
    weekDone = done
    open.mockResolvedValue({ id: "left-open" })
    expect(await openCount({ storeId: "s1", accountId: "acc1", userId: "u1", crewMemberId: "c1" })).toEqual({ weekDone: true })
    expect(db.stockCount.create).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
  })

  it("looks for the finished count in this store, this account, since the week began", async () => {
    await openCount({ storeId: "s1", accountId: "acc1", userId: "u1" }).catch(() => null)
    const where = db.stockCount.findFirst.mock.calls[0][0].where
    expect(where).toMatchObject({ storeId: "s1", store: { accountId: "acc1" }, status: "COMPLETED" })
    expect(where.countedAt.gte).toBeInstanceOf(Date)
  })

  it("refuses when someone finishes the week's count while this one waited for the lock", async () => {
    let asked = 0
    db.stockCount.findFirst.mockImplementation(async (args: { where: { status?: string } }) =>
      args.where.status === "COMPLETED" ? (asked++ === 0 ? null : done) : null,
    )
    expect(await openCount({ storeId: "s1", accountId: "acc1", userId: "u1" })).toEqual({ weekDone: true })
    expect(db.stockCount.create).not.toHaveBeenCalled()
  })

  it("will not finish a second count for the same week", async () => {
    weekDone = done
    open.mockResolvedValue({ id: "k2", storeId: "s1", status: "IN_PROGRESS", _count: { lines: 4 } })
    const r = await closeCount({ accountId: "acc1" }, "k2")
    expect(r).toEqual({ ok: false, error: "This week's inventory for this store is already in. The next one opens Monday." })
    expect(db.stockCount.updateMany).not.toHaveBeenCalled()
  })

  it("finishes under the store's lock, stamps the count with now, and drops any other open count", async () => {
    open.mockResolvedValue({ id: "k2", storeId: "s1", status: "IN_PROGRESS", _count: { lines: 4 } })
    db.stockCount.updateMany.mockResolvedValue({ count: 1 })
    expect(await closeCount({ accountId: "acc1" }, "k2")).toEqual({ ok: true, id: "k2" })
    expect(db.$executeRaw.mock.calls[0][1]).toBe("stock-count:s1")
    const [flip, drop] = db.stockCount.updateMany.mock.calls.map((c) => c[0])
    expect(flip.where).toEqual({ id: "k2", storeId: "s1", status: "IN_PROGRESS" })
    expect(flip.data.countedAt).toBeInstanceOf(Date)
    expect(drop).toEqual({ where: { storeId: "s1", status: "IN_PROGRESS", id: { not: "k2" } }, data: { status: "ABANDONED" } })
  })

  it("labels a count finished after midnight with the night it counted", async () => {
    // Monday 14 Dec 2026, 1:30 am in Los Angeles: Sunday night's count.
    expect(weekDoneView({ id: "x", at: new Date("2026-12-14T09:30:00Z"), by: "Levon" })).toEqual({ by: "Levon", day: expect.stringMatching(/Sun/) })
  })

  it("names who counted", async () => {
    weekDone = done
    expect(await countDoneThisWeek({ accountId: "acc1", storeId: "s1" })).toMatchObject({ id: "done1", by: "Levon Gambaryan" })
    weekDone = { ...done, countedByCrewMember: null }
    expect((await countDoneThisWeek({ accountId: "acc1", storeId: "s1" }))?.by).toBe("Owner")
  })
})

describe("a save that names what it replaces", () => {
  const layers = [{ label: "Cases", qty: 24, of: "each", per: 24, quarters: false }, { label: "Bottles", qty: 1, of: "each", per: 1, quarters: false }]
  const onFile = (breakdown: unknown) => {
    open.mockResolvedValue({ id: "k1", storeId: "s1", status: "IN_PROGRESS", startedAt: new Date() })
    db.countItem.findFirst.mockResolvedValue({ id: "ci1", canonicalIngredientId: "ing1", canonicalIngredient: { name: "Coke", recipeUnit: "each" } })
    db.countItem.findMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) =>
      [{ id: "ci1", layers }, { id: "ci2", layers }].filter((r) => args.where.id.in.includes(r.id)),
    )
    db.stockCountLine.findUnique.mockResolvedValue(breakdown === undefined ? null : { breakdown, estimatedQtyAtCount: null })
  }
  const save = (values: number[] | null, was?: number[] | null) =>
    saveCountStop({ accountId: "acc1" }, { countId: "k1", countItemId: "ci1", values, ...(was !== undefined ? { was } : {}) })

  it("lands when the item still holds what the phone saw", async () => {
    onFile({ ci1: [2, 4] })
    expect(await save([3, 4], [2, 4])).toEqual({ ok: true })
    const write = db.stockCountLine.upsert.mock.calls[0][0]
    expect(write.update.breakdown).toEqual({ ci1: [3, 4] })
    expect(write.update.qtyInRecipeUnit).toBe(76)
  })

  it("is applied once: the same save again (a double tap, a retry) writes nothing and is still ok", async () => {
    onFile({ ci1: [3, 4] })
    expect(await save([3, 4], [2, 4])).toEqual({ ok: true })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("writes nothing when someone else changed the item in between", async () => {
    onFile({ ci1: [5, 0] })
    expect(await save([3, 4], [2, 4])).toEqual({ ok: false, error: "Someone else just changed this item. Check it and try again." })
    onFile(undefined)
    expect((await save([3, 4], [2, 4])).ok).toBe(false)
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
    expect(db.stockCountLine.deleteMany).not.toHaveBeenCalled()
  })

  it("without it, replaces whatever is there, as before", async () => {
    onFile({ ci1: [5, 0] })
    expect(await save([1, 0])).toEqual({ ok: true })
    expect(db.stockCountLine.upsert.mock.calls[0][0].update.breakdown).toEqual({ ci1: [1, 0] })
  })

  it("takes an item back to not counted: the line goes when it was the only stop", async () => {
    onFile({ ci1: [20, 0] })
    expect(await save(null, [20, 0])).toEqual({ ok: true })
    expect(db.stockCountLine.deleteMany).toHaveBeenCalledWith({ where: { stockCountId: "k1", canonicalIngredientId: "ing1" } })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("takes one stop back and keeps the other stop of the same ingredient", async () => {
    onFile({ ci1: [20, 0], ci2: [1, 6] })
    expect(await save(null, [20, 0])).toEqual({ ok: true })
    const write = db.stockCountLine.upsert.mock.calls[0][0]
    expect(write.update.breakdown).toEqual({ ci2: [1, 6] })
    expect(write.update.qtyInRecipeUnit).toBe(30)
    expect(db.stockCountLine.deleteMany).not.toHaveBeenCalled()
  })
})
