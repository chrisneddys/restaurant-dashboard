import { beforeEach, describe, expect, it, vi } from "vitest"

const { db, notes } = vi.hoisted(() => ({
  db: { store: { findMany: vi.fn() }, checkClosure: { findMany: vi.fn() }, harriShift: { groupBy: vi.fn() }, otterRating: { count: vi.fn() }, otterOrder: { findMany: vi.fn() } },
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
  db.otterOrder.findMany.mockReset().mockResolvedValue([])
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

describe("orders on a day marked closed", () => {
  const order = (id: string, storeId: string, at: string, orderStatus: string, platform = "ubereats") => ({
    id, storeId, platform, orderStatus: `OFO_STATUS_${orderStatus}`, referenceTimeLocal: new Date(`${at}:00.000Z`),
  })
  const closed = (...at: string[]) => db.checkClosure.findMany.mockResolvedValue(at.map((storeId) => ({ storeId, businessDate: d("2026-12-29") })))
  const need = async () => (await run()).find((n) => n.key.startsWith("closed-orders"))

  it("counts what was canceled, names what was not, and links to it", async () => {
    closed("h", "g")
    db.otterOrder.findMany.mockResolvedValue([
      order("1", "h", "2026-12-29T10:08", "CANCELED"),
      order("2", "g", "2026-12-29T10:33", "CANCELED"),
      order("3", "h", "2026-12-29T10:56", "FULFILLED", "d2c-eater-website"),
      order("4", "h", "2026-12-30T01:23", "FULFILLED", "d2c-eater-website"),
    ])
    const n = await need()
    expect(n!.what).toMatch(/^4 orders came in on .*Dec 29, when Hollywood and Glendale were closed$/)
    expect(n!.why).toBe("2 were canceled. 2 at Hollywood (10:56 am, 1:23 am) were not canceled: check that nobody is owed a refund.")
    expect(n!.action.href).toBe("/dashboard/orders?store=h&range=custom&from=2026-12-29&to=2026-12-30")
  })

  it("reads from 5 AM on the closed day to 5 AM the next, only for the store that was closed", async () => {
    closed("h")
    await run()
    expect(db.otterOrder.findMany.mock.calls[0][0].where.OR).toEqual([
      { storeId: "h", referenceTimeLocal: { gte: new Date("2026-12-29T05:00:00.000Z"), lt: new Date("2026-12-30T05:00:00.000Z") } },
    ])
  })

  it("opens the one order that went through", async () => {
    closed("h")
    db.otterOrder.findMany.mockResolvedValue([order("abc", "h", "2026-12-29T10:56", "FULFILLED")])
    expect((await need())!.action).toEqual({ label: "See the order", href: "/dashboard/orders/abc" })
  })

  it("says nothing about a store that rang up sales that day, a day still ahead, or a quiet closed day", async () => {
    closed("h")
    expect(await need()).toBeUndefined()
    db.otterOrder.findMany.mockResolvedValue([
      order("1", "h", "2026-12-29T12:00", "FULFILLED", "css-pos"),
      order("2", "h", "2026-12-29T18:05", "CANCELED"),
    ])
    expect(await need()).toBeUndefined()
    db.otterOrder.findMany.mockClear()
    db.checkClosure.findMany.mockResolvedValue([{ storeId: "h", businessDate: d("2027-01-01") }])
    await run()
    expect(db.otterOrder.findMany).not.toHaveBeenCalled()
  })
})
