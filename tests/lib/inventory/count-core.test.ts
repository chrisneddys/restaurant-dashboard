import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * The count's shared writes. Owner and crew both come through here; what
 * differs is the scope they pass, and a crew scope must pin the store.
 */

const db = vi.hoisted(() => {
  const d = {
    $executeRaw: vi.fn(),
    $transaction: vi.fn(),
    stockCount: { findFirst: vi.fn(), updateMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    countItem: { findFirst: vi.fn(), findMany: vi.fn() },
    canonicalIngredient: { findFirst: vi.fn() },
    stockCountLine: { findMany: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), findFirst: vi.fn(), upsert: vi.fn(), deleteMany: vi.fn() },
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

import { MOVE_NOT_FINISHED, MOVE_OUT_OF_ORDER, MOVE_WEEK_FUTURE, MOVE_WEEK_NOT_OVER, MOVE_WEEK_TAKEN, changeOpen, changeSentCount, closeCount, countDoneThisWeek, fileCount, fillUnsizedLines, moveFinishedCount, openCount, saveCountStop, weekDoneView } from "@/lib/inventory/count-core"
import { countWeekFrom } from "@/lib/inventory/count-week"
import { APPLIED_KEY, CHANGE_KEY, capChanges, appliedAfter, appliedTo, readApplied, readChanges, type CountChange } from "@/lib/inventory/count-changes"
import { loadStoreInventoryContext } from "@/lib/inventory/store-inventory-context"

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

  it("dates a count sent late by when it was counted, and judges that week, not the week it was sent", async () => {
    // Counted Sunday 6 Dec 2026, 8:53 pm in Los Angeles; sent Wednesday 9 Dec, 6:09 pm.
    const lastItem = new Date("2026-12-07T04:53:59Z")
    const sentAt = new Date("2026-12-10T02:09:12Z")
    vi.useFakeTimers({ now: sentAt, toFake: ["Date"] })
    try {
      open.mockResolvedValue({ id: "k2", storeId: "s1", status: "IN_PROGRESS", _count: { lines: 4 } })
      db.stockCountLine.findFirst.mockResolvedValue({ updatedAt: lastItem })
      db.stockCount.updateMany.mockResolvedValue({ count: 1 })
      expect(await closeCount({ accountId: "acc1" }, "k2")).toEqual({ ok: true, id: "k2" })
      const flip = db.stockCount.updateMany.mock.calls[0][0]
      expect(flip.data.countedAt).toEqual(lastItem)
      expect(flip.data.completedAt).toEqual(sentAt)
      // The week checked under the lock is the one the count was taken in: Mon 30 Nov 4 am to Mon 7 Dec 4 am.
      const weekWhere = db.stockCount.findFirst.mock.calls.map((c) => c[0].where).filter((w) => w.status === "COMPLETED").at(-1)
      expect(weekWhere.countedAt).toEqual({ gte: new Date("2026-11-30T12:00:00Z"), lt: new Date("2026-12-07T12:00:00Z") })
    } finally {
      vi.useRealTimers()
    }
  })

  it("does not let last week's finished count close this week", async () => {
    await countDoneThisWeek({ accountId: "acc1", storeId: "s1" }, db as never, new Date("2026-12-14T09:30:00Z"))
    const where = db.stockCount.findFirst.mock.calls[0][0].where
    // Sunday 13 Dec, 1:30 am Monday: the week is Mon 7 Dec 4 am to Mon 14 Dec 4 am.
    expect(where.countedAt).toEqual({ gte: new Date("2026-12-07T12:00:00Z"), lt: new Date("2026-12-14T12:00:00Z") })
  })

  it("labels a count finished after midnight with the night it counted", async () => {
    // Monday 14 Dec 2026, 1:30 am in Los Angeles: Sunday night's count.
    expect(weekDoneView({ id: "x", at: new Date("2026-12-14T09:30:00Z"), by: "Levon" })).toEqual({ by: "Levon", day: expect.stringMatching(/Sun/), date: "2026-12-13" })
  })

  it("names who counted", async () => {
    weekDone = done
    expect(await countDoneThisWeek({ accountId: "acc1", storeId: "s1" })).toMatchObject({ id: "done1", by: "Levon Gambaryan" })
    weekDone = { ...done, countedByCrewMember: null }
    expect((await countDoneThisWeek({ accountId: "acc1", storeId: "s1" }))?.by).toBe("Owner")
  })
})

/**
 * A week stays open until someone counts it. Mon 14 Dec 2026, 10:13 am in Los
 * Angeles (18:13 UTC): the week ending Sun 13 Dec ran to 12:00 UTC that day.
 */
describe("a late count fills in the week that was never counted", () => {
  const monLate = new Date("2026-12-14T18:13:00Z")
  const lastWeek = { gte: new Date("2026-12-07T12:00:00Z"), lt: new Date("2026-12-14T12:00:00Z") }
  const thisWeek = { gte: new Date("2026-12-14T12:00:00Z"), lt: new Date("2026-12-21T12:00:00Z") }
  const stamp = new Date("2026-12-14T11:59:00Z")
  const doneRow = { id: "d", countedAt: new Date("2026-12-13T20:00:00Z"), countedByCrewMember: null, countedByUser: { name: "Owner" } }
  /** Which weeks hold a finished count. */
  const weeks = (has: { last?: boolean; this?: boolean }) =>
    db.stockCount.findFirst.mockImplementation(async (args: { where: { status?: string; countedAt?: { gte: Date } } }) => {
      if (args.where.status !== "COMPLETED") return open(args)
      const gte = args.where.countedAt?.gte.getTime()
      if (gte === lastWeek.gte.getTime()) return has.last ? doneRow : null
      if (gte === thisWeek.gte.getTime()) return has.this ? doneRow : null
      return null
    })

  it("opens Monday's count for last week, stamped a minute before it ended", async () => {
    weeks({})
    db.stockCount.create.mockResolvedValue({ id: "late1" })
    expect(await openCount({ storeId: "s1", accountId: "acc1", userId: "u1" }, monLate)).toEqual({ id: "late1", created: true })
    expect(db.stockCount.create.mock.calls[0][0].data.countedAt).toEqual(stamp)
    const asked = db.stockCount.findFirst.mock.calls.map((c) => c[0].where).filter((w) => w.status === "COMPLETED").map((w) => w.countedAt)
    expect(asked).toContainEqual(lastWeek)
    expect(asked).toContainEqual(thisWeek)
  })

  it("opens it for this week when the counter says so", async () => {
    weeks({})
    db.stockCount.create.mockResolvedValue({ id: "now1" })
    await openCount({ storeId: "s1", accountId: "acc1", userId: "u1", choice: "current" }, monLate)
    expect(db.stockCount.create.mock.calls[0][0].data.countedAt).toEqual(monLate)
  })

  it("after last week is filled in, the store can still count this week", async () => {
    weeks({ last: true })
    db.stockCount.create.mockResolvedValue({ id: "now2" })
    expect(await openCount({ storeId: "s1", accountId: "acc1", userId: "u1" }, monLate)).toEqual({ id: "now2", created: true })
    expect(db.stockCount.create.mock.calls[0][0].data.countedAt).toEqual(monLate)
  })

  it("still refuses a second count for a week that is in", async () => {
    weeks({ last: true, this: true })
    expect(await openCount({ storeId: "s1", accountId: "acc1", userId: "u1" }, monLate)).toEqual({ weekDone: true })
    expect(db.stockCount.create).not.toHaveBeenCalled()
  })

  it("on Thursday opens this week's count whatever happened last week", async () => {
    weeks({})
    db.stockCount.create.mockResolvedValue({ id: "thu" })
    const thu = new Date("2026-12-17T18:00:00Z")
    await openCount({ storeId: "s1", accountId: "acc1", userId: "u1", choice: "previous" }, thu)
    expect(db.stockCount.create.mock.calls[0][0].data.countedAt).toEqual(thu)
  })

  it("the finish keeps the stamp, not the time of the last item, and judges last week", async () => {
    weeks({})
    open.mockResolvedValue({ id: "late1", storeId: "s1", status: "IN_PROGRESS", countedAt: stamp, _count: { lines: 4 } })
    db.stockCountLine.findFirst.mockResolvedValue({ updatedAt: new Date("2026-12-14T19:40:00Z") })
    db.stockCount.updateMany.mockResolvedValue({ count: 1 })
    expect(await closeCount({ accountId: "acc1" }, "late1")).toEqual({ ok: true, id: "late1" })
    const flip = db.stockCount.updateMany.mock.calls[0][0]
    expect(flip.data.countedAt).toEqual(stamp)
    expect(flip.data.completedAt).toBeInstanceOf(Date)
    const judged = db.stockCount.findFirst.mock.calls.map((c) => c[0].where).filter((w) => w.status === "COMPLETED")
    expect(judged.every((w) => w.countedAt.gte.getTime() === lastWeek.gte.getTime())).toBe(true)
  })

  it("the finish refuses a late count when last week was filled in meanwhile", async () => {
    weeks({ last: true })
    open.mockResolvedValue({ id: "late2", storeId: "s1", status: "IN_PROGRESS", countedAt: stamp, _count: { lines: 4 } })
    expect(await closeCount({ accountId: "acc1" }, "late2")).toEqual({ ok: false, error: "This week's inventory for this store is already in. The next one opens Monday." })
    expect(db.stockCount.updateMany).not.toHaveBeenCalled()
  })

  it("switches an open count to this week and back, under the store's lock", async () => {
    weeks({})
    open.mockResolvedValue({ id: "k1", storeId: "s1", status: "IN_PROGRESS" })
    db.stockCount.updateMany.mockResolvedValue({ count: 1 })
    const now = await fileCount({ accountId: "acc1" }, "k1", "current", monLate)
    expect(now).toEqual({ ok: true, id: "k1", week: { endDay: "2026-12-20", late: false, switchTo: { week: "previous", endDay: "2026-12-13" } } })
    expect(db.stockCount.updateMany.mock.calls[0][0]).toEqual({ where: { id: "k1", status: "IN_PROGRESS" }, data: { countedAt: monLate } })
    expect(db.$executeRaw.mock.calls[0][1]).toBe("stock-count:s1")
    const back = await fileCount({ accountId: "acc1" }, "k1", "previous", monLate)
    expect(back).toMatchObject({ ok: true, week: { endDay: "2026-12-13", late: true } })
    expect(db.stockCount.updateMany.mock.calls[1][0].data).toEqual({ countedAt: stamp })
  })

  it("will not switch a count that is already sent", async () => {
    open.mockResolvedValue({ id: "k1", storeId: "s1", status: "COMPLETED" })
    expect(await fileCount({ accountId: "acc1" }, "k1", "current", monLate)).toEqual({ ok: false, error: "This inventory is already finished" })
  })
})

describe("moving a finished count to another week", () => {
  const now = new Date("2026-12-17T18:00:00Z")
  const lastWeek = countWeekFrom("2026-12-07")
  const finishedMon = new Date("2026-12-14T19:40:00Z")
  type Where = { id?: unknown; status?: string; completedAt?: { lt?: Date; gt?: Date } }
  /** The count, the week's other count (`other`), and the store's counts just before and after this one by when they were sent. */
  const count = (over: Record<string, unknown> = {}, near: { before?: Date; after?: Date } = {}) =>
    db.stockCount.findFirst.mockImplementation(async (args: { where: Where }) => {
      const w = args.where
      if (typeof w.id === "string" && !("status" in w)) return { id: "k1", storeId: "s1", status: "COMPLETED", countedAt: finishedMon, completedAt: finishedMon, ...over }
      if (typeof w.id === "string") return { countedAt: finishedMon, completedAt: finishedMon, ...over }
      if (w.completedAt?.lt) return near.before ? { countedAt: near.before } : null
      if (w.completedAt?.gt) return near.after ? { countedAt: near.after } : null
      return (over.other as unknown) ?? null
    })

  it("moves Monday's count into the week before, a minute before its end", async () => {
    count()
    db.stockCount.update.mockResolvedValue({})
    const r = await moveFinishedCount({ accountId: "acc1" }, "k1", lastWeek, now)
    expect(r).toEqual({ ok: true, id: "k1", storeId: "s1", changed: true })
    expect(db.stockCount.update.mock.calls[0][0]).toEqual({ where: { id: "k1" }, data: { countedAt: new Date("2026-12-14T11:59:00Z") } })
    // Reached through the account, and the other week's count and the neighbours looked for through it too.
    const wheres = db.stockCount.findFirst.mock.calls.map((c) => c[0].where)
    expect(wheres[0]).toEqual({ id: "k1", store: { accountId: "acc1" } })
    expect(wheres).toContainEqual(expect.objectContaining({ storeId: "s1", store: { accountId: "acc1" }, status: "COMPLETED", id: { not: "k1" }, countedAt: { gte: lastWeek.start, lt: lastWeek.end } }))
    expect(wheres).toContainEqual({ storeId: "s1", store: { accountId: "acc1" }, status: "COMPLETED", id: { not: "k1" }, completedAt: { lt: finishedMon } })
    expect(wheres).toContainEqual({ storeId: "s1", store: { accountId: "acc1" }, status: "COMPLETED", id: { not: "k1" }, completedAt: { gt: finishedMon } })
    expect(db.$executeRaw.mock.calls[0][1]).toBe("stock-count:s1")
  })

  it("takes the real finish when the count moves back into the week it was finished in", async () => {
    count({ countedAt: new Date("2026-12-14T11:59:00Z") })
    db.stockCount.update.mockResolvedValue({})
    const thisWeek = countWeekFrom("2026-12-14")
    await moveFinishedCount({ accountId: "acc1" }, "k1", thisWeek, now)
    expect(db.stockCount.update.mock.calls[0][0].data).toEqual({ countedAt: finishedMon })
  })

  it("never stamps the future: refuses this week for a count not finished in it", async () => {
    const lastThu = new Date("2026-12-10T19:00:00Z")
    count({ countedAt: lastThu, completedAt: lastThu })
    const r = await moveFinishedCount({ accountId: "acc1" }, "k1", countWeekFrom("2026-12-14"), now)
    expect(r).toEqual({ ok: false, error: MOVE_WEEK_NOT_OVER })
    expect(db.stockCount.update).not.toHaveBeenCalled()
  })

  it("refuses a move that would put it before the inventory before it, or after the one after it", async () => {
    count({}, { before: new Date("2026-12-07T05:00:00Z") })
    expect(await moveFinishedCount({ accountId: "acc1" }, "k1", countWeekFrom("2026-11-23"), now)).toEqual({ ok: false, error: MOVE_OUT_OF_ORDER })
    count({ countedAt: new Date("2026-11-24T19:00:00Z"), completedAt: new Date("2026-11-24T19:00:00Z") }, { after: new Date("2026-12-07T05:00:00Z") })
    expect(await moveFinishedCount({ accountId: "acc1" }, "k1", lastWeek, now)).toEqual({ ok: false, error: MOVE_OUT_OF_ORDER })
    expect(db.stockCount.update).not.toHaveBeenCalled()
    expect(MOVE_OUT_OF_ORDER).not.toMatch(/count/i)
    expect(MOVE_WEEK_NOT_OVER).not.toMatch(/count/i)
  })

  it("refuses a week that already has one", async () => {
    count({ other: { id: "k0" } })
    expect(await moveFinishedCount({ accountId: "acc1" }, "k1", lastWeek, now)).toEqual({ ok: false, error: MOVE_WEEK_TAKEN })
    expect(db.stockCount.update).not.toHaveBeenCalled()
  })

  it("refuses a week that has not begun, before reading anything", async () => {
    const next = countWeekFrom("2026-12-21")
    expect(await moveFinishedCount({ accountId: "acc1" }, "k1", next, now)).toEqual({ ok: false, error: MOVE_WEEK_FUTURE })
    expect(db.stockCount.findFirst).not.toHaveBeenCalled()
  })

  it("refuses a count that is not finished, or not on the account", async () => {
    count({ status: "IN_PROGRESS" })
    expect(await moveFinishedCount({ accountId: "acc1" }, "k1", lastWeek, now)).toEqual({ ok: false, error: MOVE_NOT_FINISHED })
    db.stockCount.findFirst.mockResolvedValue(null)
    expect(await moveFinishedCount({ accountId: "acc1" }, "k1", lastWeek, now)).toEqual({ ok: false, error: "That inventory isn't on your account" })
  })
})

/**
 * Which week a finish files to, from what was read under the lock and the
 * last item saved (`finishStamp`).
 */
describe("the week a finish files to", () => {
  const stamp = new Date("2026-12-14T11:59:00Z") // the week ending Sun 13 Dec
  const lastWeekGte = new Date("2026-12-07T12:00:00Z").getTime()
  const finish = async (row: Record<string, unknown>, lastItem: Date, sent: Date, lastWeekIn = false) => {
    vi.useFakeTimers({ now: sent, toFake: ["Date"] })
    try {
      db.stockCount.findFirst.mockImplementation(async (args: { where: { status?: string; countedAt?: { gte: Date } } }) => {
        if (args.where.status === "COMPLETED") return lastWeekIn && args.where.countedAt?.gte.getTime() === lastWeekGte ? { id: "d", countedAt: stamp, countedByCrewMember: null, countedByUser: null } : null
        return { id: "k9", storeId: "s1", status: "IN_PROGRESS", _count: { lines: 4 }, ...row }
      })
      db.stockCountLine.findFirst.mockResolvedValue({ updatedAt: lastItem })
      db.stockCount.updateMany.mockResolvedValue({ count: 1 })
      const r = await closeCount({ accountId: "acc1" }, "k9")
      return { r, countedAt: db.stockCount.updateMany.mock.calls[0]?.[0].data.countedAt as Date | undefined }
    } finally {
      vi.useRealTimers()
    }
  }

  it("keeps a late filing stamp while the last item was saved before Wednesday 4:00 am", async () => {
    const { countedAt } = await finish({ countedAt: stamp }, new Date("2026-12-16T11:00:00Z"), new Date("2026-12-16T11:05:00Z"))
    expect(countedAt).toEqual(stamp)
  })

  it("drops a stale filing stamp: last item saved after the late window closed is that time's week", async () => {
    // Filed Monday to last week, left open, finished Thursday.
    const lastItem = new Date("2026-12-17T20:00:00Z")
    const { r, countedAt } = await finish({ countedAt: stamp }, lastItem, new Date("2026-12-17T20:05:00Z"))
    expect(r).toEqual({ ok: true, id: "k9" })
    expect(countedAt).toEqual(lastItem)
  })

  it("files a count started Sunday night and finished after the turnover to the week it was started in", async () => {
    // Started Sun 13 Dec 10 pm LA, last item Mon 14 Dec 5:30 am LA; last week never counted.
    const lastItem = new Date("2026-12-14T13:30:00Z")
    const { countedAt } = await finish({ countedAt: new Date("2026-12-14T06:00:00Z"), startedAt: new Date("2026-12-14T06:00:00Z") }, lastItem, new Date("2026-12-14T13:35:00Z"))
    expect(countedAt).toEqual(stamp)
  })

  it("keeps the counter's \"No, this is for this week\" on that same count", async () => {
    // Started Sunday 10 pm; on Monday 9 am the counter picked this week, which moves `countedAt`.
    const picked = { countedAt: new Date("2026-12-14T17:00:00Z"), startedAt: new Date("2026-12-14T06:00:00Z") }
    const later = new Date("2026-12-14T17:30:00Z")
    expect((await finish(picked, later, new Date("2026-12-14T17:35:00Z"))).countedAt).toEqual(later)
    vi.clearAllMocks()
    // Every item was saved on Sunday night: still this week's.
    const sunday = new Date("2026-12-14T07:00:00Z")
    expect((await finish(picked, sunday, new Date("2026-12-14T17:35:00Z"))).countedAt).toEqual(picked.countedAt)
  })

  it("but not when that week already has its inventory, nor after the late window", async () => {
    const lastItem = new Date("2026-12-14T13:30:00Z")
    const started = { countedAt: new Date("2026-12-14T06:00:00Z"), startedAt: new Date("2026-12-14T06:00:00Z") }
    expect((await finish(started, lastItem, new Date("2026-12-14T13:35:00Z"), true)).countedAt).toEqual(lastItem)
    vi.clearAllMocks()
    // Started last Sunday, finished Thursday: this week's, by its last item.
    const thu = new Date("2026-12-17T20:00:00Z")
    expect((await finish(started, thu, new Date("2026-12-17T20:05:00Z"))).countedAt).toEqual(thu)
  })
})

const MOVED = "Someone else just changed this item. This is what it has now. Yours was not saved."
const callOrder = (fn: unknown) => (fn as { mock: { invocationCallOrder: number[] } }).mock.invocationCallOrder[0]

describe("a save that names what it replaces", () => {
  const layers = [{ label: "Cases", qty: 24, of: "each", per: 24, quarters: false }, { label: "Bottles", qty: 1, of: "each", per: 1, quarters: false }]
  /** The count with this ingredient's line, as both reads (before the lock, and under it) see it. */
  const onFile = (breakdown: unknown, estimatedQtyAtCount: number | null = null) => {
    open.mockResolvedValue({ id: "k1", storeId: "s1", status: "IN_PROGRESS", startedAt: new Date(), lines: breakdown === undefined ? [] : [{ breakdown, estimatedQtyAtCount }] })
    db.countItem.findFirst.mockResolvedValue({
      id: "ci1",
      canonicalIngredientId: "ing1",
      canonicalIngredient: { name: "Coke", recipeUnit: "each", countItems: [{ id: "ci1", layers }, { id: "ci2", layers }] },
    })
  }
  const save = (values: number[] | null, was?: number[] | null, requestId?: string) =>
    saveCountStop({ accountId: "acc1" }, { countId: "k1", countItemId: "ci1", values, ...(was !== undefined ? { was } : {}), ...(requestId ? { requestId } : {}) })
  const written = () => db.stockCountLine.upsert.mock.calls[0][0]

  it("lands when the item still holds what the phone saw, and remembers the request", async () => {
    onFile({ ci1: [2, 4] })
    expect(await save([3, 4], [2, 4], "req-aaaa")).toEqual({ ok: true })
    expect(written().update.breakdown).toEqual({ ci1: [3, 4], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } })
    expect(written().update.qtyInRecipeUnit).toBe(76)
  })

  it("is applied once: the same request again (a double tap, a retry) writes nothing and is still ok", async () => {
    onFile({ ci1: [3, 4], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } })
    expect(await save([3, 4], [2, 4], "req-aaaa")).toEqual({ ok: true })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("does not take equal numbers for the same request: a second person's identical add is told, not swallowed", async () => {
    // Two phones saw [2, 4] and each found one more case. The first add made it [3, 4].
    onFile({ ci1: [3, 4], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } })
    expect(await save([3, 4], [2, 4], "req-bbbb")).toEqual({ ok: false, error: MOVED })
    // The same with no id at all.
    expect(await save([3, 4], [2, 4])).toEqual({ ok: false, error: MOVED })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("writes nothing when someone else changed the item in between", async () => {
    onFile({ ci1: [5, 0] })
    expect(await save([3, 4], [2, 4], "req-aaaa")).toEqual({ ok: false, error: MOVED })
    onFile(undefined)
    expect((await save([3, 4], [2, 4], "req-aaaa")).ok).toBe(false)
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
    expect(db.stockCountLine.deleteMany).not.toHaveBeenCalled()
  })

  it("without it, replaces whatever is there, as before, and forgets the request that wrote what it replaced", async () => {
    onFile({ ci1: [5, 0] })
    expect(await save([1, 0])).toEqual({ ok: true })
    expect(written().update.breakdown).toEqual({ ci1: [1, 0] })
    db.stockCountLine.upsert.mockClear()
    onFile({ ci1: [5, 0], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } })
    await save([1, 0])
    // The numbers moved on: no earlier request can still be "already applied".
    expect(written().update.breakdown).toEqual({ ci1: [1, 0] })
  })

  it("remembers only the request that last wrote the line", async () => {
    onFile({ ci1: [2, 4], [APPLIED_KEY]: { by: { ci1: "req-old1" } } })
    expect(await save([3, 4], [2, 4], "req-new1")).toEqual({ ok: true })
    expect(written().update.breakdown).toEqual({ ci1: [3, 4], [APPLIED_KEY]: { by: { ci1: "req-new1" } } })
  })

  it("still knows a repeat on a line written before ids were kept per stop", async () => {
    onFile({ ci1: [3, 4], [APPLIED_KEY]: { ids: ["req-aaaa"] } })
    expect(await save([3, 4], [2, 4], "req-aaaa")).toEqual({ ok: true })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  describe("the same ingredient at two places on the list", () => {
    it("a save at one stop does not forget the other stop's request: its retry is still known, not blamed on someone else", async () => {
      // Stop ci1 was saved by req-aaaa and the answer was lost. Then someone saved stop ci2 of the same ingredient.
      const saveAt2 = () => saveCountStop({ accountId: "acc1" }, { countId: "k1", countItemId: "ci2", values: [1, 0], was: null, requestId: "req-two2" })
      onFile({ ci1: [3, 4], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } })
      db.countItem.findFirst.mockResolvedValue({ id: "ci2", canonicalIngredientId: "ing1", canonicalIngredient: { name: "Coke", recipeUnit: "each", countItems: [{ id: "ci1", layers }, { id: "ci2", layers }] } })
      expect(await saveAt2()).toEqual({ ok: true })
      const after = written().update.breakdown
      expect(after).toEqual({ ci1: [3, 4], ci2: [1, 0], [APPLIED_KEY]: { by: { ci1: "req-aaaa", ci2: "req-two2" } } })
      // The retry of ci1's request, against the line as it now is.
      db.stockCountLine.upsert.mockClear()
      onFile(after)
      expect(await save([3, 4], [2, 4], "req-aaaa")).toEqual({ ok: true })
      expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
    })

    it("one stop's request is not taken for the other stop's", async () => {
      onFile({ ci1: [3, 4], ci2: [1, 0], [APPLIED_KEY]: { by: { ci2: "req-two2" } } })
      expect(appliedTo({ [APPLIED_KEY]: { by: { ci2: "req-two2" } } }, "ci1")).toBeNull()
      // ci1 holds [3, 4], which is not what this phone saw, and its last writer is nobody this phone knows.
      expect(await save([5, 4], [2, 4], "req-cccc")).toEqual({ ok: false, error: MOVED })
      expect(await saveCountStop({ accountId: "acc1" }, { countId: "k1", countItemId: "ci1", values: [5, 4], was: [2, 4], requestId: "req-cccc", unanswered: ["req-two2"] })).toEqual({ ok: false, error: MOVED })
    })
  })

  describe("her own request, saved but never answered, then a different number", () => {
    const again = (unanswered: string[]) =>
      saveCountStop({ accountId: "acc1" }, { countId: "k1", countItemId: "ci1", values: [4, 0], was: null, requestId: "req-bbbb", unanswered })

    it("lands: the number there was put there by this phone's own last request for the item", async () => {
      onFile({ ci1: [3, 0], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } })
      expect(await again(["req-aaaa"])).toEqual({ ok: true })
      expect(written().update.breakdown).toEqual({ ci1: [4, 0], [APPLIED_KEY]: { by: { ci1: "req-bbbb" } } })
    })

    it("is refused when a different phone wrote the item after it, with an id or without", async () => {
      onFile({ ci1: [9, 0], [APPLIED_KEY]: { by: { ci1: "req-them" } } })
      expect(await again(["req-aaaa"])).toEqual({ ok: false, error: MOVED })
      onFile({ ci1: [9, 0] })
      expect(await again(["req-aaaa"])).toEqual({ ok: false, error: MOVED })
      expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
    })

    it("is refused without the ids: saying nothing is not a claim to the number", async () => {
      onFile({ ci1: [3, 0], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } })
      expect(await again([])).toEqual({ ok: false, error: MOVED })
      expect(await save([4, 0], null, "req-bbbb")).toEqual({ ok: false, error: MOVED })
    })

    it("lands as usual when the first request never arrived at all", async () => {
      onFile(undefined)
      expect(await again(["req-aaaa"])).toEqual({ ok: true })
    })
  })

  it("answers a retried Undo whose first try already removed the line as done, and writes nothing", async () => {
    onFile(undefined)
    expect(await save(null, [20, 0], "req-undo")).toEqual({ ok: true })
    expect(db.stockCountLine.deleteMany).not.toHaveBeenCalled()
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("a second Undo of the same numbers is written, even under the id the first one used", async () => {
    // The mocked database keeps the line the way Postgres would.
    let line: { breakdown: Record<string, unknown>; estimatedQtyAtCount: number | null } | null = { breakdown: { ci1: [2, 0] }, estimatedQtyAtCount: 40 }
    onFile(undefined)
    open.mockImplementation(async () => ({ id: "k1", storeId: "s1", status: "IN_PROGRESS", startedAt: new Date(), lines: line ? [line] : [] }))
    db.stockCountLine.upsert.mockImplementation(async (args: { update: { breakdown: Record<string, unknown> } }) => {
      line = { breakdown: JSON.parse(JSON.stringify(args.update.breakdown)), estimatedQtyAtCount: 40 }
    })
    const holds = () => line?.breakdown.ci1

    expect(await save([4, 0])).toEqual({ ok: true }) // enter 4
    expect(holds()).toEqual([4, 0])
    expect(await save([2, 0], [4, 0], "req-undo-U")).toEqual({ ok: true }) // Undo, request U
    expect(holds()).toEqual([2, 0])
    expect(await save([4, 0])).toEqual({ ok: true }) // enter 4 again, a plain save
    expect(holds()).toEqual([4, 0])
    expect(readApplied(line?.breakdown)).toEqual({})
    // Undo again. Even if a phone sent U a second time, it is not "already applied": it is written.
    expect(await save([2, 0], [4, 0], "req-undo-U")).toEqual({ ok: true })
    expect(holds()).toEqual([2, 0])
    expect(db.stockCountLine.upsert).toHaveBeenCalledTimes(4)
    // And the true repeat of that last request still writes nothing.
    expect(await save([2, 0], [4, 0], "req-undo-U")).toEqual({ ok: true })
    expect(db.stockCountLine.upsert).toHaveBeenCalledTimes(4)
  })

  it("takes an item back to not entered: the line goes when it was the only stop", async () => {
    onFile({ ci1: [20, 0] })
    expect(await save(null, [20, 0], "req-undo")).toEqual({ ok: true })
    expect(db.stockCountLine.deleteMany).toHaveBeenCalledWith({ where: { stockCountId: "k1", canonicalIngredientId: "ing1" } })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("takes one stop back and keeps the other stop of the same ingredient", async () => {
    onFile({ ci1: [20, 0], ci2: [1, 6] })
    expect(await save(null, [20, 0], "req-undo")).toEqual({ ok: true })
    // The stop that left takes its id with it.
    expect(written().update.breakdown).toEqual({ ci2: [1, 6] })
    expect(written().update.qtyInRecipeUnit).toBe(30)
    expect(db.stockCountLine.deleteMany).not.toHaveBeenCalled()
  })

  describe("two phones at once", () => {
    it("decides and writes inside one transaction, under the store's lock, from a read taken under it", async () => {
      onFile({ ci1: [2, 4] })
      await save([3, 4], [2, 4], "req-aaaa")
      expect(db.$transaction).toHaveBeenCalledTimes(1)
      expect(db.$executeRaw.mock.calls[0][1]).toBe("stock-count:s1")
      // The read under the lock comes after the lock, and the write after that read.
      const lockedRead = open.mock.invocationCallOrder[1]
      expect(callOrder(db.$executeRaw)).toBeLessThan(lockedRead)
      expect(lockedRead).toBeLessThan(callOrder(db.stockCountLine.upsert))
    })

    it("the second of two adds onto the same number is refused: the line had moved by the time it held the lock", async () => {
      // Both phones read [2, 4] before the lock; under it the second finds the first one's [3, 4].
      onFile({ ci1: [2, 4] })
      open.mockResolvedValueOnce({ id: "k1", storeId: "s1", status: "IN_PROGRESS", startedAt: new Date(), lines: [{ breakdown: { ci1: [2, 4] }, estimatedQtyAtCount: 5 }] })
      open.mockResolvedValueOnce({ status: "IN_PROGRESS", lines: [{ breakdown: { ci1: [3, 4], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } }, estimatedQtyAtCount: 5 }] })
      expect(await save([4, 4], [2, 4], "req-bbbb")).toEqual({ ok: false, error: MOVED })
      expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
    })

    it("a save of one stop keeps another stop of the ingredient saved a moment before", async () => {
      // Before the lock the line held only this stop; under it, the other stop is there too.
      open.mockResolvedValueOnce({ id: "k1", storeId: "s1", status: "IN_PROGRESS", startedAt: new Date(), lines: [{ breakdown: { ci1: [1, 0] }, estimatedQtyAtCount: 5 }] })
      open.mockResolvedValueOnce({ status: "IN_PROGRESS", lines: [{ breakdown: { ci1: [1, 0], ci2: [0, 6] }, estimatedQtyAtCount: 5 }] })
      db.countItem.findFirst.mockResolvedValue({ id: "ci1", canonicalIngredientId: "ing1", canonicalIngredient: { name: "Coke", recipeUnit: "each", countItems: [{ id: "ci1", layers }, { id: "ci2", layers }] } })
      expect(await save([2, 0])).toEqual({ ok: true })
      expect(written().update.breakdown).toEqual({ ci1: [2, 0], ci2: [0, 6] })
      expect(written().update.qtyInRecipeUnit).toBe(54)
    })

    it("an Undo that waited for the lock while the inventory was sent deletes nothing from it", async () => {
      open.mockResolvedValueOnce({ id: "k1", storeId: "s1", status: "IN_PROGRESS", startedAt: new Date(), lines: [{ breakdown: { ci1: [20, 0] }, estimatedQtyAtCount: 5 }] })
      open.mockResolvedValueOnce({ status: "COMPLETED", lines: [{ breakdown: { ci1: [20, 0] }, estimatedQtyAtCount: 5 }] })
      db.countItem.findFirst.mockResolvedValue({ id: "ci1", canonicalIngredientId: "ing1", canonicalIngredient: { name: "Coke", recipeUnit: "each", countItems: [{ id: "ci1", layers }] } })
      expect(await save(null, [20, 0], "req-undo")).toEqual({ ok: false, error: "This inventory is already finished" })
      expect(db.stockCountLine.deleteMany).not.toHaveBeenCalled()
      expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
    })

    it("costs five queries, and loads the store's inventory context before the lock, never under it", async () => {
      onFile(undefined)
      await save([1, 0])
      // Two before the lock (the inventory with its line; the item with its stops), then lock, read, write.
      expect(open).toHaveBeenCalledTimes(2)
      expect(db.countItem.findFirst).toHaveBeenCalledTimes(1)
      expect(db.countItem.findMany).not.toHaveBeenCalled()
      expect(db.stockCountLine.findUnique).not.toHaveBeenCalled()
      expect(db.$executeRaw).toHaveBeenCalledTimes(1)
      expect(db.stockCountLine.upsert).toHaveBeenCalledTimes(1)
      expect(loadStoreInventoryContext).toHaveBeenCalledTimes(1)
      expect(callOrder(loadStoreInventoryContext)).toBeLessThan(callOrder(db.$transaction))
    })

    it("does not load the context again once the line has its expectation", async () => {
      onFile({ ci1: [1, 0] }, 40)
      await save([2, 0])
      expect(loadStoreInventoryContext).not.toHaveBeenCalled()
      expect(written().update).not.toHaveProperty("estimatedQtyAtCount")
    })
  })
})

describe("changing an item on an inventory that was sent", () => {
  const layers = [{ label: "Cases", qty: 9, of: "Bags", per: 72, quarters: false }, { label: "Bags", qty: 8, of: "each", per: 8, quarters: false }]
  // Sent Sunday 6 Dec 2026, 8:52 pm in Los Angeles. Its week turns over Monday 7 Dec, 4:00 am.
  const sentAt = new Date("2026-12-07T04:52:00Z")
  const anHourLater = new Date("2026-12-07T05:40:00Z")
  const levon = { name: "Levon G.", crewMemberId: "c1" }
  const sent = (line: { breakdown: unknown; qtyInRecipeUnit: number } | null, status = "COMPLETED", countedAt = sentAt, stops: unknown[] = [{ id: "ci1", layers }, { id: "ci2", layers }]) => {
    open.mockResolvedValue({ id: "k1", storeId: "s1", status, countedAt, lines: line ? [line] : [] })
    db.countItem.findFirst.mockResolvedValue({ id: "ci1", canonicalIngredientId: "ing1", canonicalIngredient: { name: "Rolls", recipeUnit: "each", countItems: stops } })
  }
  const change = (values: number[], was: number[] | null, now = anHourLater, by: Parameters<typeof changeSentCount>[1] = levon, requestId = "req-aaaa") =>
    changeSentCount({ accountId: "acc1", storeId: "s1" }, by, { countId: "k1", countItemId: "ci1", values, was, why: "more", requestId }, now)
  const written = () => db.stockCountLine.upsert.mock.calls[0][0]

  it("is open only while it is still the inventory's own week, which turns over Monday 4:00 am", () => {
    expect(changeOpen(sentAt, new Date("2026-12-07T11:59:59.999Z"))).toBe(true)
    expect(changeOpen(sentAt, new Date("2026-12-07T12:00:00.000Z"))).toBe(false)
    // One finished at 1:30 am Monday still belongs to the week it was taken in.
    expect(changeOpen(new Date("2026-12-07T09:30:00Z"), new Date("2026-12-07T11:00:00Z"))).toBe(true)
    // And never a week early: a time before the inventory's own week is not "open" either.
    expect(changeOpen(sentAt, new Date("2026-11-30T11:00:00Z"))).toBe(false)
  })

  it("the week the clocks go back (1 Nov 2026) is an hour longer: open until exactly Monday 4:00 am", async () => {
    // Sent Saturday 31 Oct, 8:00 pm PDT. The week began Mon 26 Oct 4:00 am PDT (11:00Z) and
    // ends Mon 2 Nov 4:00 am PST (12:00Z): 169 hours. Seven days of 24 hours closed it at 11:00Z.
    const at = new Date("2026-11-01T03:00:00Z")
    expect(changeOpen(at, new Date("2026-11-02T11:00:00.000Z"))).toBe(true)
    expect(changeOpen(at, new Date("2026-11-02T11:59:59.999Z"))).toBe(true)
    expect(changeOpen(at, new Date("2026-11-02T12:00:00.000Z"))).toBe(false)
    sent({ breakdown: { ci1: [2, 1] }, qtyInRecipeUnit: 152 }, "COMPLETED", at)
    expect((await change([4, 1], [2, 1], new Date("2026-11-02T11:30:00Z"))).ok).toBe(true)
    expect(await change([5, 1], [2, 1], new Date("2026-11-02T12:00:00Z"), levon, "req-late")).toEqual({ ok: false, error: "This inventory can no longer be changed. A new week has started." })
  })

  it("the week the clocks go forward (14 Mar 2027) is an hour shorter: closed from exactly Monday 4:00 am", async () => {
    // Sent Friday 12 Mar, 8:00 pm PST. The week began Mon 8 Mar 4:00 am PST (12:00Z) and
    // ends Mon 15 Mar 4:00 am PDT (11:00Z): 167 hours. Seven days of 24 hours left it open until 12:00Z.
    const at = new Date("2027-03-13T04:00:00Z")
    expect(changeOpen(at, new Date("2027-03-15T10:59:59.999Z"))).toBe(true)
    expect(changeOpen(at, new Date("2027-03-15T11:00:00.000Z"))).toBe(false)
    expect(changeOpen(at, new Date("2027-03-15T11:30:00.000Z"))).toBe(false)
    sent({ breakdown: { ci1: [2, 1] }, qtyInRecipeUnit: 152 }, "COMPLETED", at)
    expect((await change([4, 1], [2, 1], new Date("2027-03-15T11:00:00Z"))).ok).toBe(false)
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
    expect((await change([4, 1], [2, 1], new Date("2027-03-15T10:59:59Z"))).ok).toBe(true)
  })

  it("writes the new numbers and the new total, and records who, when, why, before and after", async () => {
    sent({ breakdown: { ci1: [2, 1] }, qtyInRecipeUnit: 152 })
    expect(await change([4, 1], [2, 1])).toEqual({ ok: true, id: "k1" })
    expect(written().update.qtyInRecipeUnit).toBe(296)
    expect(written().update.breakdown.ci1).toEqual([4, 1])
    expect(readChanges(written().update.breakdown)).toEqual([
      { at: anHourLater.toISOString(), by: "Levon G.", crewMemberId: "c1", why: "more", item: "ci1", from: [2, 1], to: [4, 1], qtyFrom: 152, qtyTo: 296 },
    ])
    expect(readApplied(written().update.breakdown)).toEqual({ ci1: "req-aaaa" })
    // The expectation taken when it was sent is not touched.
    expect(written().update).not.toHaveProperty("estimatedQtyAtCount")
  })

  it("reads the time once the lock is held, so a wait for the lock that crosses Monday 4:00 am is refused", async () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date("2026-12-07T11:59:59Z"))
      sent({ breakdown: { ci1: [2, 1] }, qtyInRecipeUnit: 152 })
      // The lock is granted a few seconds later, in the new week.
      db.$executeRaw.mockImplementationOnce(async () => {
        vi.setSystemTime(new Date("2026-12-07T12:00:03Z"))
      })
      const r = await changeSentCount({ accountId: "acc1", storeId: "s1" }, levon, { countId: "k1", countItemId: "ci1", values: [4, 1], was: [2, 1], why: "more", requestId: "req-late" })
      expect(r).toEqual({ ok: false, error: "This inventory can no longer be changed. A new week has started." })
      expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it("remembers only the request that made the change", async () => {
    sent({ breakdown: { ci1: [2, 1], [APPLIED_KEY]: { by: { ci1: "req-old1" } } }, qtyInRecipeUnit: 152 })
    await change([4, 1], [2, 1], anHourLater, levon, "req-new1")
    expect(readApplied(written().update.breakdown)).toEqual({ ci1: "req-new1" })
  })

  it("takes a corrected change over this phone's own unanswered one, and still not over someone else's", async () => {
    // She changed 2 to 4, never heard back, and now means 5.
    sent({ breakdown: { ci1: [4, 1], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } }, qtyInRecipeUnit: 296 })
    const fixed = (unanswered: string[]) =>
      changeSentCount({ accountId: "acc1", storeId: "s1" }, levon, { countId: "k1", countItemId: "ci1", values: [5, 1], was: [2, 1], why: "more", requestId: "req-bbbb", unanswered }, anHourLater)
    expect(await fixed(["req-zzzz"])).toEqual({ ok: false, error: MOVED })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
    expect(await fixed(["req-aaaa"])).toEqual({ ok: true, id: "k1" })
    expect(readChanges(written().update.breakdown).at(-1)).toMatchObject({ from: [4, 1], to: [5, 1] })
  })

  it("decides that it is sent and in its week from a read under the store's lock", async () => {
    sent({ breakdown: { ci1: [2, 1] }, qtyInRecipeUnit: 152 })
    await change([4, 1], [2, 1])
    expect(db.$executeRaw.mock.calls[0][1]).toBe("stock-count:s1")
    expect(callOrder(db.$executeRaw)).toBeLessThan(open.mock.invocationCallOrder[1])
    expect(open.mock.calls[1][0].select).toMatchObject({ status: true, countedAt: true })
    // Before the lock only that it is this account's (and this store's) is asked.
    expect(open.mock.calls[0][0].select).toEqual({ id: true, storeId: true })
  })

  it("keeps every earlier change, and names an owner by user", async () => {
    const first = { at: "2026-12-07T05:00:00.000Z", by: "Ana L.", crewMemberId: "c2", why: "wrong", item: "ci1", from: [1, 1], to: [2, 1], qtyFrom: 80, qtyTo: 152 }
    sent({ breakdown: { ci1: [2, 1], [CHANGE_KEY]: { log: [first] } }, qtyInRecipeUnit: 152 })
    await change([4, 1], [2, 1], anHourLater, { name: "Chris", userId: "u1" })
    const log = readChanges(written().update.breakdown)
    expect(log).toHaveLength(2)
    expect(log[0]).toEqual(first)
    expect(log[1]).toMatchObject({ by: "Chris", userId: "u1" })
    expect(log[1]).not.toHaveProperty("crewMemberId")
  })

  it("adds an item that was skipped on the sent inventory, with no expectation", async () => {
    sent(null)
    expect((await change([1, 0], null)).ok).toBe(true)
    expect(written().create).toMatchObject({ stockCountId: "k1", canonicalIngredientId: "ing1", qtyInRecipeUnit: 72, estimatedQtyAtCount: null })
    expect(readChanges(written().create.breakdown)[0]).toMatchObject({ from: null, to: [1, 0], qtyFrom: 0, qtyTo: 72 })
  })

  it("is recorded once when the same request arrives twice", async () => {
    sent({ breakdown: { ci1: [4, 1], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } }, qtyInRecipeUnit: 296 })
    expect(await change([4, 1], [2, 1])).toEqual({ ok: true, id: "k1" })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("does not swallow a second person's identical change: under a new id it is told someone changed it", async () => {
    sent({ breakdown: { ci1: [4, 1], [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } }, qtyInRecipeUnit: 296 })
    expect(await change([4, 1], [2, 1], anHourLater, levon, "req-bbbb")).toEqual({ ok: false, error: MOVED })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("writes nothing over a change someone else made in between", async () => {
    sent({ breakdown: { ci1: [3, 0] }, qtyInRecipeUnit: 216 })
    expect(await change([4, 1], [2, 1])).toEqual({ ok: false, error: MOVED })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("is refused once the week has turned over", async () => {
    sent({ breakdown: { ci1: [2, 1] }, qtyInRecipeUnit: 152 })
    const r = await change([4, 1], [2, 1], new Date("2026-12-07T12:00:00Z"))
    expect(r).toEqual({ ok: false, error: "This inventory can no longer be changed. A new week has started." })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("only changes a sent inventory: an open one is saved into, and an abandoned one is nobody's", async () => {
    for (const status of ["IN_PROGRESS", "ABANDONED"]) {
      sent({ breakdown: { ci1: [2, 1] }, qtyInRecipeUnit: 152 }, status)
      expect(await change([4, 1], [2, 1])).toEqual({ ok: false, error: "Only an inventory that was sent can be changed this way." })
    }
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("reaches it only through the account, and for crew the store", async () => {
    open.mockResolvedValue(null)
    db.countItem.findFirst.mockResolvedValue(null)
    expect(await change([4, 1], [2, 1])).toEqual({ ok: false, error: "That inventory isn't on your account" })
    expect(open.mock.calls[0][0].where).toEqual({ id: "k1", store: { accountId: "acc1" }, storeId: "s1" })
    expect(db.countItem.findFirst.mock.calls[0][0].where).toMatchObject({ id: "ci1", accountId: "acc1" })
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it("never opens, finishes or abandons one, and never runs calibration", async () => {
    const { applyCalibrationUpdatesForCount } = await import("@/lib/inventory/calibration-update")
    sent({ breakdown: { ci1: [2, 1] }, qtyInRecipeUnit: 152 })
    await change([4, 1], [2, 1])
    expect(db.stockCount.create).not.toHaveBeenCalled()
    expect(db.stockCount.updateMany).not.toHaveBeenCalled()
    expect(applyCalibrationUpdatesForCount).not.toHaveBeenCalled()
  })

  it("refuses rather than drop another stop whose setup changed after sending", async () => {
    sent({ breakdown: { ci1: [2, 1], ci2: [1, 2, 3] }, qtyInRecipeUnit: 300 })
    expect(await change([4, 1], [2, 1])).toEqual({ ok: false, error: expect.stringMatching(/setup changed after the inventory was sent/) })
    expect(db.stockCountLine.upsert).not.toHaveBeenCalled()
  })

  it("drops the expectation when the change leaves the line partly unsized, as a save does", async () => {
    // Chubs have no size set: a chub entered is not in the total, so the total is short.
    const beef = [
      { label: "Cases", qty: 80, of: "lb", per: 80, quarters: false },
      { label: "Chubs", qty: 0, of: "lb", per: 0, quarters: false, unsized: true },
    ]
    sent({ breakdown: { ci1: [2, 0] }, qtyInRecipeUnit: 160 }, "COMPLETED", sentAt, [{ id: "ci1", layers: beef }])
    db.countItem.findFirst.mockResolvedValue({ id: "ci1", canonicalIngredientId: "ing1", canonicalIngredient: { name: "Beef", recipeUnit: "lb", countItems: [{ id: "ci1", layers: beef }] } })
    expect((await change([2, 3], [2, 0])).ok).toBe(true)
    expect(written().update.estimatedQtyAtCount).toBeNull()
    expect(written().update.nativeUnit).not.toBe("lb")
    expect(written().update.qtyInRecipeUnit).toBe(160)
  })
})

describe("what a line remembers", () => {
  const entry = (n: number): CountChange => ({ at: `t${n}`, by: "Ana", why: "more", item: "ci1", from: n === 0 ? [2, 1] : [n], to: [n + 1], qtyFrom: n, qtyTo: n + 1 })

  it("keeps the first change, which holds the numbers as sent, and the most recent 30", () => {
    const short = Array.from({ length: 31 }, (_, n) => entry(n))
    expect(capChanges(short)).toEqual(short)
    const capped = capChanges(Array.from({ length: 100 }, (_, n) => entry(n)))
    expect(capped).toHaveLength(31)
    expect(capped[0]).toEqual(entry(0))
    expect(capped[0].from).toEqual([2, 1])
    expect(capped.slice(1).map((c) => c.at)).toEqual(Array.from({ length: 30 }, (_, n) => `t${70 + n}`))
  })

  it("caps the log on the line a change writes", async () => {
    const layers = [{ label: "Cases", qty: 1, of: "each", per: 1, quarters: false }]
    const log = Array.from({ length: 31 }, (_, n) => entry(n))
    open.mockResolvedValue({ id: "k1", storeId: "s1", status: "COMPLETED", countedAt: new Date("2026-12-07T04:52:00Z"), lines: [{ breakdown: { ci1: [31], [CHANGE_KEY]: { log } }, qtyInRecipeUnit: 31 }] })
    db.countItem.findFirst.mockResolvedValue({ id: "ci1", canonicalIngredientId: "ing1", canonicalIngredient: { name: "Coke", recipeUnit: "each", countItems: [{ id: "ci1", layers }] } })
    await changeSentCount({ accountId: "acc1" }, { name: "Chris", userId: "u1" }, { countId: "k1", countItemId: "ci1", values: [32], was: [31], why: "more", requestId: "req-cccc" }, new Date("2026-12-07T05:40:00Z"))
    const kept = readChanges(db.stockCountLine.upsert.mock.calls[0][0].update.breakdown)
    expect(kept).toHaveLength(31)
    expect(kept[0]).toEqual(entry(0))
    expect(kept[1]).toEqual(entry(2))
    expect(kept[30]).toMatchObject({ by: "Chris", to: [32] })
  })

  it("remembers one id per stop, the latest write's, and none after a write without one", () => {
    const held = { ci1: [1], ci2: [2], [APPLIED_KEY]: { by: { ci1: "req-one1", ci2: "req-two2", gone: "req-gone" } } }
    expect(appliedAfter(held, "ci1", "req-new1", ["ci1", "ci2"])).toEqual({ ci1: "req-new1", ci2: "req-two2" })
    expect(appliedAfter(held, "ci1", undefined, ["ci1", "ci2"])).toEqual({ ci2: "req-two2" })
    expect(appliedAfter(held, "ci1", "req-new1", ["ci2"])).toEqual({ ci2: "req-two2" })
    expect(appliedAfter(null, "ci1", "req-new1", ["ci1"])).toEqual({ ci1: "req-new1" })
    expect(readApplied({ ci1: [1] })).toEqual({})
    expect(readApplied({ [APPLIED_KEY]: { by: { ci1: "a", ci2: 3 } } })).toEqual({ ci1: "a" })
    expect(readApplied({ [APPLIED_KEY]: ["a"] })).toEqual({})
    expect(appliedTo(held, "ci2")).toBe("req-two2")
    expect(appliedTo(held, "ci9")).toBeNull()
    // A line from before: one id for the whole line.
    expect(appliedTo({ [APPLIED_KEY]: { ids: ["a", 3, "b"] } }, "ci1")).toBe("b")
  })
})

describe("the change record and everything else that reads a line's breakdown", () => {
  it("is not a list, so readers that take a list of numbers per item pass over it", () => {
    const breakdown = { ci1: [4, 1], [CHANGE_KEY]: { log: [{ at: "x", by: "y", why: "more", item: "ci1", from: null, to: [4, 1], qtyFrom: 0, qtyTo: 1 }] } }
    Object.assign(breakdown, { [APPLIED_KEY]: { by: { ci1: "req-aaaa" } } })
    const lists = Object.entries(breakdown).filter(([, v]) => Array.isArray(v)).map(([k]) => k)
    expect(lists).toEqual(["ci1"])
    expect(readChanges(breakdown)).toHaveLength(1)
    expect(readChanges({ ci1: [1] })).toEqual([])
    expect(readChanges(null)).toEqual([])
    expect(readChanges({ [CHANGE_KEY]: { log: ["junk", { at: 3 }] } })).toEqual([])
  })
})

describe("fillUnsizedLines (#459)", () => {
  const when = new Date("2026-12-20T10:00:00Z")
  const box = (over: object = {}) => ({ label: "Boxes", qty: 12, of: "each", per: 12, ...over })
  const line = (over: object = {}) => ({ id: "l1", breakdown: { i1: [3, 4], [CHANGE_KEY]: { log: [] } }, updatedAt: when, ...over })
  const setUp = (layers: object[], lines: object[]) => {
    db.canonicalIngredient.findFirst.mockResolvedValue({ recipeUnit: "each", countItems: [{ id: "i1", layers }] })
    db.stockCountLine.findMany.mockResolvedValue(lines)
    db.stockCountLine.updateMany.mockResolvedValue({ count: 1 })
    db.$transaction.mockImplementation(async (all: unknown) => Promise.all(all as Promise<unknown>[]))
  }
  const loose = { label: "Loose", qty: 1, of: "each", per: 1 }

  it("works a saved inventory out again from what was typed, and leaves its time alone", async () => {
    setUp([box(), loose], [line()])
    expect(await fillUnsizedLines("acc1", "ing1")).toBe(1)
    expect(db.stockCountLine.findMany.mock.calls[0][0].where).toEqual({ canonicalIngredientId: "ing1", nativeUnit: "partial", stockCount: { store: { accountId: "acc1" } } })
    const write = db.stockCountLine.updateMany.mock.calls[0][0]
    expect(write.where).toEqual({ id: "l1", nativeUnit: "partial", updatedAt: when })
    expect(write.data).toMatchObject({ qtyInRecipeUnit: 40, nativeQty: 40, nativeUnit: "each", updatedAt: when })
  })

  it("leaves a line alone while a size is missing, or when the boxes it was counted in are gone", async () => {
    setUp([box({ unsized: true, per: 0 }), loose], [line()])
    expect(await fillUnsizedLines("acc1", "ing1")).toBe(0)
    setUp([box()], [line()])
    expect(await fillUnsizedLines("acc1", "ing1")).toBe(0)
    setUp([box(), loose], [line({ breakdown: { i1: [3, 4], gone: [2] } })])
    expect(await fillUnsizedLines("acc1", "ing1")).toBe(0)
    expect(db.stockCountLine.updateMany).not.toHaveBeenCalled()
  })
})
