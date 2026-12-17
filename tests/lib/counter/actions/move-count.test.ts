// moveCountToWeek / loadMoveWeeks: owners only, through the account, one revalidate.

import { beforeEach, describe, expect, it, vi } from "vitest"

const revalidatePath = vi.hoisted(() => vi.fn())
vi.mock("next/cache", () => ({ revalidatePath }))
const role = vi.hoisted(() => ({ owner: true }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: () => role.owner }))
vi.mock("@/lib/auth-scope", () => ({
  getSession: vi.fn(async () => ({ user: { id: "u1", accountId: "acct-A", role: role.owner ? "OWNER" : "MANAGER" } })),
  requireOwnerStore: vi.fn(),
}))
const db = vi.hoisted(() => ({ stockCount: { findFirst: vi.fn(), findMany: vi.fn() } }))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
const core = vi.hoisted(() => ({ moveFinishedCount: vi.fn() }))
vi.mock("@/lib/inventory/count-core", async (orig) => ({ ...(await orig<typeof import("@/lib/inventory/count-core")>()), moveFinishedCount: core.moveFinishedCount }))
vi.mock("@/lib/inventory/calibration-update", () => ({ applyCalibrationUpdatesForCount: vi.fn() }))
vi.mock("@/lib/inventory/store-inventory-context", () => ({ loadStoreInventoryContext: vi.fn(), runningOnHandFromContext: vi.fn() }))

import { loadMoveWeeks, moveCountToWeek } from "@/lib/counter/actions/count"

beforeEach(() => {
  vi.clearAllMocks()
  role.owner = true
})

describe("moveCountToWeek", () => {
  it("moves through the owner's account into the week that began that Monday, and re-reads once", async () => {
    core.moveFinishedCount.mockResolvedValue({ ok: true, id: "k1", storeId: "s1", changed: true })
    const r = await moveCountToWeek("k1", "2026-12-07")
    expect(r).toEqual({ ok: true, id: "k1", message: "Moved to the week ending Sun Dec 13" })
    const [scope, id, week] = core.moveFinishedCount.mock.calls[0]
    expect(scope).toEqual({ accountId: "acct-A" })
    expect(id).toBe("k1")
    expect(week).toMatchObject({ start: new Date("2026-12-07T12:00:00Z"), end: new Date("2026-12-14T12:00:00Z") })
    expect(revalidatePath).toHaveBeenCalledTimes(2) // revalidateCount: the section, desk and phone
  })

  it("passes a refusal on, and re-reads nothing", async () => {
    core.moveFinishedCount.mockResolvedValue({ ok: false, error: "That week already has an inventory for this store" })
    expect(await moveCountToWeek("k1", "2026-12-07")).toEqual({ ok: false, error: "That week already has an inventory for this store" })
    expect(revalidatePath).not.toHaveBeenCalled()
  })

  it("takes only a Monday", async () => {
    expect(await moveCountToWeek("k1", "2026-12-08")).toEqual({ ok: false, error: "Pick a week" })
    expect(core.moveFinishedCount).not.toHaveBeenCalled()
  })

  it("is for owners only", async () => {
    role.owner = false
    expect(await moveCountToWeek("k1", "2026-12-07")).toEqual({ ok: false, error: "You need to be signed in as an owner" })
    expect(core.moveFinishedCount).not.toHaveBeenCalled()
  })
})

describe("loadMoveWeeks", () => {
  /** The count, and the store's counts just before and after it by when they were sent. */
  const counts = (self: { countedAt: Date; completedAt: Date }, near: { before?: Date; after?: Date } = {}) =>
    db.stockCount.findFirst.mockImplementation(async (args: { where: { id?: unknown; completedAt?: { lt?: Date; gt?: Date } } }) => {
      if (typeof args.where.id === "string") return { id: "k1", storeId: "s1", ...self }
      if (args.where.completedAt?.lt) return near.before ? { countedAt: near.before } : null
      if (args.where.completedAt?.gt) return near.after ? { countedAt: near.after } : null
      return null
    })

  it("lists the last four weeks with no finished count at the count's store, through the account", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-17T18:00:00Z"), toFake: ["Date"] })
    try {
      const mon = new Date("2026-12-14T18:13:00Z")
      counts({ countedAt: mon, completedAt: mon })
      db.stockCount.findMany.mockResolvedValue([{ countedAt: mon }])
      const r = await loadMoveWeeks("k1")
      expect(r).toEqual({
        ok: true,
        weeks: [
          { startDay: "2026-12-07", endDay: "2026-12-13", label: "Sun Dec 13" },
          { startDay: "2026-11-30", endDay: "2026-12-06", label: "Sun Dec 6" },
          { startDay: "2026-11-23", endDay: "2026-11-29", label: "Sun Nov 29" },
        ],
      })
      expect(db.stockCount.findFirst.mock.calls[0][0].where).toEqual({ id: "k1", store: { accountId: "acct-A" }, status: "COMPLETED" })
      expect(db.stockCount.findMany.mock.calls[0][0].where).toMatchObject({ storeId: "s1", store: { accountId: "acct-A" }, status: "COMPLETED" })
      // The neighbours, through the account too.
      const near = db.stockCount.findFirst.mock.calls.slice(1).map((c) => c[0].where)
      expect(near).toHaveLength(2)
      for (const w of near) expect(w).toMatchObject({ storeId: "s1", store: { accountId: "acct-A" }, status: "COMPLETED", id: { not: "k1" } })
    } finally {
      vi.useRealTimers()
    }
  })

  it("offers only weeks the server will take: not this week for one finished last week, nothing past its neighbours", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-17T18:00:00Z"), toFake: ["Date"] })
    try {
      // Finished Thu Dec 10 (in its own week); the one before it was Sun Dec 6.
      const thu = new Date("2026-12-10T19:00:00Z")
      counts({ countedAt: thu, completedAt: thu }, { before: new Date("2026-12-07T05:00:00Z") })
      db.stockCount.findMany.mockResolvedValue([{ countedAt: thu }, { countedAt: new Date("2026-12-07T05:00:00Z") }])
      const r = await loadMoveWeeks("k1")
      // This week would stamp the future; the weeks before Dec 6's are behind its neighbour.
      expect(r).toEqual({ ok: true, weeks: [] })
    } finally {
      vi.useRealTimers()
    }
  })
})
