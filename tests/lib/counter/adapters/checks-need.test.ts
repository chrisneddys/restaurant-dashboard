import { beforeEach, describe, expect, it, vi } from "vitest"

const { db, notes } = vi.hoisted(() => ({
  db: { store: { findMany: vi.fn() }, checkClosure: { findMany: vi.fn() }, harriShift: { groupBy: vi.fn() }, otterRating: { count: vi.fn() } },
  notes: vi.fn(),
}))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/checks/history-more", () => ({ loadNotesToFix: notes }))

import { loadChecksNeeds } from "@/lib/counter/adapters/checks-need"

const d = (day: string) => new Date(`${day}T00:00:00.000Z`)
// Noon in LA on Wed Dec 30.
const now = new Date("2026-12-30T20:00:00.000Z")
const days = (storeId: string, ...xs: string[]) => xs.map((x) => ({ storeId, date: d(x) }))
const run = (storeId: string | null = null) => loadChecksNeeds({ accountId: "acc", storeId, now })

beforeEach(() => {
  db.store.findMany.mockResolvedValue([
    { id: "h", name: "Chris N Eddys - Hollywood", checkPauses: [] },
    { id: "g", name: "Chris N Eddys - Glendale", checkPauses: [] },
  ])
  db.checkClosure.findMany.mockResolvedValue([])
  db.harriShift.groupBy.mockResolvedValue([])
  notes.mockResolvedValue([])
  db.otterRating.count.mockResolvedValue(0)
})

it("names the low reviews nobody has handled, at the store asked about", async () => {
  db.otterRating.count.mockResolvedValue(2)
  const [need] = await run("h")
  expect(need).toMatchObject({ what: "2 low reviews not handled", action: { href: "/dashboard/analytics/reviews?store=h" } })
  expect(db.otterRating.count.mock.calls.at(-1)![0].where).toMatchObject({ store: { accountId: "acc", id: "h" }, handledAt: null, rating: { lte: 2 } })
})

describe("loadChecksNeeds", () => {
  it("asks once about a day nobody is scheduled, and not for a store already marked closed", async () => {
    db.harriShift.groupBy.mockResolvedValue([
      ...days("h", "2026-12-30", "2026-12-31", "2027-01-02"),
      ...days("g", "2026-12-30", "2026-12-31", "2027-01-02"),
    ])
    const asked = await run()
    expect(asked).toHaveLength(1)
    expect(asked[0].what).toMatch(/^Is Hollywood and Glendale closed .*Jan 1\?$/)
    db.checkClosure.findMany.mockResolvedValue([{ storeId: "g", businessDate: d("2027-01-01") }])
    expect((await run())[0].what).toContain("Is Hollywood closed")
  })

  it("says which checks are paused and what crew wrote", async () => {
    db.store.findMany.mockResolvedValue([{ id: "h", name: "Chris N Eddys - Hollywood", checkPauses: [{ pausedAt: new Date("2026-11-03T21:21:00Z") }] }])
    notes.mockResolvedValue([
      { id: "1", storeId: "h", kind: "EVENING", day: "2026-12-29", task: "Napkins", note: "do not fit", by: "Ana" },
      { id: "2", storeId: "elsewhere", kind: "EVENING", day: "2026-12-29", task: "x", note: "y", by: "Z" },
    ])
    const out = await run("h")
    expect(out.map((n) => n.key)).toEqual(["crew-notes", "paused-h"])
    expect(out[0].what).toBe("1 crew note to fix")
    expect(out[1].what).toBe("Hollywood’s checks are paused")
  })

  it("is empty when nothing waits, and stays inside the account", async () => {
    expect(await run()).toEqual([])
    expect(db.store.findMany.mock.calls.at(-1)![0].where.accountId).toBe("acc")
  })
})
