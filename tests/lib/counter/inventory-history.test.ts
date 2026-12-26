import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ findMany: vi.fn(), board: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { stockCount: { findMany: db.findMany } } }))
vi.mock("@/lib/counter/adapters/inventory-board", () => ({ loadInventoryBoard: db.board }))

import { getInventoryHistorySectionPromises } from "@/lib/counter/adapters/inventory-history"
import { alotWords, byStore, dueOf, dueWords, itemRuns, mostMissing, openingCell, stoodOut, tintOf, weekBefore, worstOf } from "@/lib/counter/inventory-history"
import { board, GL, HW, VN } from "../../app/fixtures/inventory-history"

describe("how many of the inventories due were done", () => {
  it("counts from a store's first one, and leaves out weeks that can still be sent", () => {
    const d = dueOf(board())
    expect([d.done, d.due, d.weeks]).toEqual([7, 9, 3])
    expect(dueWords(d)).toBe("Hollywood never missed one.")
  })
  it("a store with none yet is not late, and a store that joined later is due from then", () => {
    const b = board()
    for (const w of b.weeks) if (w.cells.s_vn.kind !== "open") w.cells.s_vn = { kind: "none" }
    b.weeks[0].cells.s_gl = { kind: "none" }
    b.weeks[1].cells.s_gl = { kind: "first", countId: "g2", who: { at: "", doneAt: "", by: null, minutes: null, late: false } }
    expect(dueOf(b)).toMatchObject({ done: 4, due: 5 })
  })
  it("says who missed the most only when one store did", () => {
    const say = (l: Array<[typeof HW, number]>, due = 9) => dueWords({ done: due - l.reduce((n, [, m]) => n + m, 0), due, weeks: 3, missed: l.map(([store, n]) => ({ store, n })) })
    expect(say([[HW, 0], [VN, 0]])).toBe("None was missed.")
    expect(say([[VN, 2], [HW, 1]])).toBe("Van Nuys missed the most, 2.")
    expect(say([[VN, 1], [HW, 1]])).toBe("Every store missed some.")
  })
})

describe("the board", () => {
  it("opens on the newest judged week, at the store missing the most or the picked one", () => {
    expect(openingCell(board(), null)).toMatchObject({ week: { end: "Dec 20" }, store: VN })
    expect(openingCell(board(), "s_gl")).toMatchObject({ week: { end: "Dec 13" }, store: GL })
  })
  it("tints by thirds of the worst, never a small amount", () => {
    const most = mostMissing(board())
    expect(most).toBe(300)
    expect([90, 120, 250].map((d) => tintOf(d, most))).toEqual(["good", "warn", "bad"])
    expect(tintOf(20, 20)).toBe("good")
  })
  it("lists what stood out, missing first, with the other weeks it was the same", () => {
    const rows = stoodOut(board(), "2026-12-14", "s_hw")
    expect(rows.map((r) => [r.item.id, r.point.tag, r.again])).toEqual([["i_buns", "missing", 1], ["i_beef", "over", 0]])
    expect(weekBefore(board(), "2026-12-14", "s_hw")).toBe(300)
    expect(weekBefore(board(), "2026-12-14", "s_vn")).toBeNull()
  })
})

describe("items over the weeks", () => {
  it("adds every store up, most dollars first, and leaves out what can't be told", () => {
    const { runs, weeks, cant } = itemRuns(board(), null)
    expect(weeks).toBe(3)
    expect(runs.map((r) => [r.item.id, r.total, r.alot])).toEqual([["i_beef", 555, 3], ["i_buns", 165, 2], ["i_foil", null, 0]])
    expect(runs[2].missing).toBe(2)
    expect(cant.map((i) => i.name)).toEqual(["Soap"])
  })
  it("an item with nothing missing is $0, not one with no price", () => {
    const b = board()
    b.items[2].points.s_hw = [{ tag: "ok", missing: 0, dollars: null }, { tag: "ok", missing: null, dollars: null }, { tag: "ok", missing: 0, dollars: null }, null]
    expect(itemRuns(b, null).runs.find((r) => r.item.id === "i_foil")).toMatchObject({ total: 0, missing: 0 })
  })
  it("adds up to the same dollars store by store", () => {
    const { runs } = itemRuns(board(), null)
    const stores = byStore(board(), runs[0].item)
    expect(stores.reduce((n, s) => n + (s.run.total ?? 0), 0)).toBe(runs[0].total)
    expect(itemRuns(board(), "s_vn").weeks).toBe(2)
  })
  it("points at the store and week it was worst", () => {
    expect(worstOf(board(), board().items[1], null)).toMatchObject({ week: { key: "2026-12-07" }, store: HW })
    expect(worstOf(board(), board().items[1], "s_vn")).toMatchObject({ week: { key: "2026-12-14" }, store: VN })
    expect(worstOf(board(), board().items[3], null)).toBeNull()
  })
  it("says how often", () => {
    expect([alotWords(2, 7), alotWords(1, 1), alotWords(0, 7)]).toEqual(["Missing a lot in 2 of 7 weeks", "Missing a lot in 1 of 1 week", "Never missing a lot"])
  })
})

describe("the inventories not on the board", () => {
  beforeEach(() => vi.clearAllMocks())
  it("asks once, by the account, and keeps every one the board has no cell for", async () => {
    db.board.mockResolvedValue(board())
    const row = (id: string, status: string, n: number) => ({ id, status, countedAt: new Date("2026-10-05T06:00:00Z"), store: { name: "Chris N Eddy's - Hollywood" }, _count: { lines: n } })
    db.findMany.mockResolvedValue([row("h3", "COMPLETED", 9), row("g4", "IN_PROGRESS", 3), row("old", "COMPLETED", 9), row("left", "IN_PROGRESS", 1), row("gone", "ABANDONED", 0)])
    const got = await getInventoryHistorySectionPromises({ accountId: "acct_ours" }).history
    expect(got.status).toBe("ready")
    if (got.status !== "ready") return
    expect(got.data.others.map((o) => [o.id, o.state, o.items, o.store])).toEqual([["old", "Finished", 9, "Hollywood"], ["left", "Not finished", 1, "Hollywood"], ["gone", "Never finished", 0, "Hollywood"]])
    expect(db.findMany).toHaveBeenCalledTimes(1)
    expect(db.findMany.mock.calls[0][0].where).toEqual({ store: { accountId: "acct_ours" } })
    expect(db.board).toHaveBeenCalledWith("acct_ours")
  })
  it("says there are no stores, not nothing", async () => {
    db.board.mockResolvedValue(null)
    db.findMany.mockResolvedValue([])
    expect(await getInventoryHistorySectionPromises({ accountId: "a" }).history).toMatchObject({ status: "empty", reason: "no_stores" })
  })
})
