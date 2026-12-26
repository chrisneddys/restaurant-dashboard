/**
 * Every store's eight inventory weeks (`loadInventoryBoard`) and This week on
 * top of them. The board is a new way to read figures other screens already
 * show, so it is held against them: each week's tag and dollars at each store
 * are `loadStoreHistory`'s, and a week's rows are the same whether they were
 * built with the page or on their own.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

const db = vi.hoisted(() => ({ finished: [] as Array<Record<string, unknown>>, open: [] as Array<Record<string, unknown>>, asked: [] as Array<{ where: Record<string, unknown> }> }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    stockCount: {
      findMany: async (a: { where: Record<string, unknown> }) => {
        db.asked.push(a)
        return a.where.status === "IN_PROGRESS" ? db.open.filter((c) => !a.where.storeId || c.storeId === a.where.storeId) : db.finished
      },
    },
    stockCountLine: { groupBy: async () => [] },
    stockTransferDismissal: { findMany: async () => [] },
  },
}))
vi.mock("@/lib/account-stores", () => ({
  getAccountStores: async () => [
    { id: "s1", name: "Chris N Eddys - Hollywood", checkCode: "holly" },
    { id: "s2", name: "Chris N Eddys - Glendale", checkCode: null },
    { id: "s3", name: "Chris N Eddys - Van Nuys", checkCode: "van" },
  ],
}))
vi.mock("@/lib/checks/crew", () => ({ checkLink: (code: string) => `https://x/checks/${code}` }))
vi.mock("@/lib/checks/text", () => ({ countLink: (link: string) => `${link}?inventory` }))
vi.mock("@/lib/counter/adapters/count", () => ({
  countItems: async () => [
    { id: "ci_buns", area: "dry", canonicalIngredientId: "buns", layers: [{ label: "Cases", qty: 48, of: "each" }, { label: "Loose (each)", qty: 1, of: "each" }], canonicalIngredient: { name: "Potato buns", recipeUnit: "each", costPerRecipeUnit: 0.4, photoBlobPathname: null } },
    { id: "ci_beef", area: "walk_in", canonicalIngredientId: "beef", layers: [], canonicalIngredient: { name: "Ground beef", recipeUnit: "lb", costPerRecipeUnit: 4, photoBlobPathname: null } },
  ],
}))
const flows = vi.hoisted(() => vi.fn())
vi.mock("@/lib/counter/adapters/item-flow", () => ({
  loadFlowWeeks: flows,
  loadFlowRead: async (o: unknown) => ({ flows: await flows(o), moves: [] }),
  movesIn: () => new Map(),
}))
vi.mock("@/lib/counter/adapters/inventory-home", () => ({
  saved: async (_k: string, _a: string, load: () => Promise<unknown>) => load(),
  countedByNames: async () => ({ crew: () => null, user: () => ({ name: "Owner" }) }),
}))

import { loadInventoryBoard } from "@/lib/counter/adapters/inventory-board"
import { loadStoreHistory } from "@/lib/counter/adapters/inventory-plain"
import { loadLive, loadThisWeek, loadWeekStores } from "@/lib/counter/adapters/this-week"

const DAY = 86_400_000
/** A Thursday noon in Los Angeles: last week can no longer be sent in. */
const NOW = new Date("2026-12-17T20:00:00Z")
/** Sunday nights, 10 pm. */
const sunday = (weeksAgo: number) => new Date(Date.parse("2026-12-14T06:00:00Z") - weeksAgo * 7 * DAY)
const count = (id: string, storeId: string, at: Date) => ({ id, storeId, countedAt: at, startedAt: new Date(at.getTime() - 34 * 60_000), completedAt: at, countedByCrewMemberId: null, countedByUserId: "u1" })
const open = (o: Partial<Record<string, unknown>>) => ({ id: "o1", storeId: "s1", countedAt: NOW, startedAt: new Date(NOW.getTime() - 3_600_000), countedByCrewMember: { firstName: "Dana", lastName: "Kim" }, countedByUser: null, lines: [{ canonicalIngredientId: "buns", updatedAt: NOW }, { canonicalIngredientId: "gone_item", updatedAt: NOW }], ...o })

beforeEach(() => {
  db.asked = []
  db.open = []
  db.finished = [
    // Hollywood: every week but one. Glendale: missed last week. Van Nuys: its first one, last week.
    ...[0, 1, 3, 4, 5].map((n) => count(`h${n}`, "s1", sunday(n))),
    ...[1, 2, 3].map((n) => count(`g${n}`, "s2", sunday(n))),
    count("v0", "s3", sunday(0)),
  ].sort((a, b) => b.countedAt.getTime() - a.countedAt.getTime())
  flows.mockReset()
  // A week's flow depends only on its store, its two marks and the item, so any slicing of the same stretch gives the same figures.
  flows.mockImplementation(async (o: { asks: Array<{ storeId: string; marks: Array<{ at: Date }> }> }) => new Map(o.asks.map((a) => [a.storeId, a.marks.slice(1).map((to, i) => {
    const n = (a.marks[i].at.getTime() / 3_600_000 + to.at.getTime() / 7_200_000 + a.storeId.charCodeAt(1)) % 97
    return new Map(["buns", "beef"].map((id, k) => {
      const [start, cameIn, sold, end] = [100 + n + k, 400 + k * 3, 340 + (n % 11), 60 + (n % 7)]
      const short = start + cameIn - sold - end
      return [id, { start, cameIn, end, sold, used: start + cameIn - end, trim: { state: "not_measured" }, thrownOut: 0, otherLogged: 0, short, shortDollars: short * 0.4, withinSpread: null, movedIn: 0, movedOut: 0, moves: [], rough: false, why: { start: "entered", end: "entered", bills: "ok", unreadable: [], recipe: "ok", unsizedBox: null } }]
    }))
  })])))
})

describe("the board", () => {
  it("shows the tag and the dollars each store's own history shows, for every week and item", async () => {
    const board = (await loadInventoryBoard("acct", NOW))!
    let checked = 0
    for (const s of board.stores) {
      const history = (await loadStoreHistory("acct", s.id))!
      const done = board.weeks.flatMap((w, i) => {
        const c = w.cells[s.id]
        return c.kind === "done" ? [{ c, i }] : []
      })
      expect(done.map((x) => x.c.countId).reverse()).toEqual(history.weeks.map((w) => w.countId))
      for (const { c, i } of done) {
        const was = history.weeks.find((w) => w.countId === c.countId)!
        expect(c.tally).toEqual(was.tally)
        expect(c.who).toEqual(was.who)
        for (const item of board.items) {
          const f = was.items[item.id]
          expect(item.points[s.id][i]).toEqual({ tag: f.tag, missing: f.missing, dollars: f.dollars })
          checked++
        }
      }
    }
    expect(checked).toBe(12)
  })

  it("files each week as judged, a first inventory, not counted, or still to be sent in", async () => {
    const board = (await loadInventoryBoard("acct", NOW))!
    const kinds = (id: string) => board.weeks.map((w) => w.cells[id].kind)
    // From the first inventory on, the week going on now last.
    expect(board.weeks.map((w) => w.end)).toEqual(["Nov 8", "Nov 15", "Nov 22", "Nov 29", "Dec 6", "Dec 13", "Dec 20"])
    expect(kinds("s1")).toEqual(["first", "done", "done", "none", "done", "done", "open"])
    expect(kinds("s2")).toEqual(["none", "none", "first", "done", "done", "none", "open"])
    expect(kinds("s3")).toEqual(["none", "none", "none", "none", "none", "first", "open"])
  })

  it("reads every store's weeks in one read, and carries the crew's address of the stores that have one", async () => {
    const board = (await loadInventoryBoard("acct", NOW))!
    expect(flows).toHaveBeenCalledTimes(1)
    // A store with one inventory has no week to read.
    expect(flows.mock.calls[0][0]).toMatchObject({ accountId: "acct", asks: [{ storeId: "s1" }, { storeId: "s2" }] })
    expect(board.stores.map((s) => s.crewLink)).toEqual(["https://x/checks/holly?inventory", null, "https://x/checks/van?inventory"])
    for (const a of db.asked) expect(a.where).toMatchObject({ store: { accountId: "acct" } })
  })

  it("lays an inventory being entered on its week, with what is on the list only", async () => {
    db.open = [open({})]
    const board = (await loadInventoryBoard("acct", NOW))!
    expect(board.weeks.at(-1)!.cells.s1).toEqual({ kind: "open", countId: "o1", done: 1, total: 2, by: "Dana Kim", startedAt: "2026-12-17T19:00:00.000Z" })
    expect(board.weeks.at(-1)!.cells.s2).toMatchObject({ kind: "open", countId: null })
  })

  it("keeps last week open at a store that missed it until Wednesday 4 am", async () => {
    const tuesday = new Date("2026-12-15T20:00:00Z")
    const at = async (now: Date) => (await loadInventoryBoard("acct", now))!.weeks.at(-2)!.cells.s2.kind
    expect(await at(tuesday)).toBe("open")
    expect(await at(NOW)).toBe("none")
  })
})

describe("this week", () => {
  const at = (o: Partial<{ week: string; store: string; inv: string }> = {}) => loadThisWeek("acct", { week: null, store: null, inv: null, ...o }, NOW)

  it("opens on the newest judged week, at the store missing the most, all from one read", async () => {
    const d = (await at())!
    expect(d.open).toBe("2026-12-07")
    expect(d.store).toBe("s1")
    expect(Object.keys(d.rows)).toEqual(["s1"])
    expect(flows).toHaveBeenCalledTimes(1)
  })

  it("an inventory's id from an old link picks its week and store", async () => {
    const d = (await at({ inv: "g2" }))!
    expect([d.open, d.store]).toEqual(["2026-11-23", "s2"])
    expect(d.rows.s2.countId).toBe("g2")
  })

  it("gives a week the same rows built with the page or on its own, and the same as the board", async () => {
    const d = (await at({ week: "2026-11-16" }))!
    const alone = await loadWeekStores("acct", "2026-11-16")
    // Hollywood skipped the week; Glendale's was its first.
    expect(d.rows).toEqual(alone)
    const later = (await at({ week: "2026-11-30" }))!
    expect(later.rows).toEqual(await loadWeekStores("acct", "2026-11-30"))
    expect(Object.keys(later.rows).sort()).toEqual(["s1", "s2"])
    for (const id of ["s1", "s2"]) {
      const c = later.weeks.find((w) => w.key === "2026-11-30")!.cells[id]
      expect(c.kind === "done" && c.tally).toEqual(later.rows[id].tally)
    }
  })
})

describe("loadLive: one store, one week", () => {
  /** Monday noon in Los Angeles: last week can still be sent in. */
  const MONDAY = new Date("2026-12-14T20:00:00Z")
  const last = "2026-12-07"
  const now = "2026-12-14"

  it("last week is in and this week is not started: each week says its own", async () => {
    db.finished = [count("h0", "s1", sunday(0))]
    expect((await loadLive("acc", "s1", now, MONDAY))?.state).toBe("none")
    expect((await loadLive("acc", "s1", last, MONDAY))?.state).toBe("in")
  })

  it("an inventory being entered shows under the week it is for, and not under the other", async () => {
    db.finished = [count("h0", "s1", sunday(0))]
    db.open = [open({ countedAt: MONDAY, startedAt: MONDAY })]
    expect((await loadLive("acc", "s1", now, MONDAY))?.state).toBe("open")
    expect((await loadLive("acc", "s1", last, MONDAY))?.state).toBe("in")
  })
})
