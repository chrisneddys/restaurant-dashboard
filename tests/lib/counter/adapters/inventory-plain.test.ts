/**
 * Inventory made plain's adapter: when an inventory was really done (the
 * last line saved, not its filing stamp), where its stretch is cut (`flowAt`),
 * and an item opened in place, read once and built the same as before.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"

import { countedByFixtures } from "../../../helpers/counted-by"

const db = vi.hoisted(() => ({
  stockCount: { findMany: vi.fn() },
  stockCountLine: { groupBy: vi.fn(), findFirst: vi.fn() },
}))
const names = vi.hoisted(() => ({ fx: null as null | ReturnType<typeof import("../../../helpers/counted-by").countedByFixtures> }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    ...db,
    stockCount: { findMany: async (...a: unknown[]) => names.fx!.idForm(await (db.stockCount.findMany as (...x: unknown[]) => Promise<Array<Record<string, unknown>>>)(...a)) },
    crewMember: { findMany: async () => names.fx!.crewRows() },
    user: { findMany: async () => names.fx!.userRows() },
  },
}))
const stores = vi.hoisted(() => vi.fn())
vi.mock("@/lib/account-stores", () => ({ getAccountStores: stores }))
const list = vi.hoisted(() => vi.fn())
vi.mock("@/lib/counter/adapters/count", () => ({ countItems: list }))
const flows = vi.hoisted(() => vi.fn())
vi.mock("@/lib/counter/adapters/item-flow", () => ({
  loadFlowWeeks: flows,
  // The same flows, and no move on the way: a store's screen reads its moves since its last inventory from here.
  loadFlowRead: async (o: unknown) => ({ flows: await flows(o), moves: [] }),
  movesIn: () => new Map(),
}))
/** What each `saved` key was last built as: what goes to Redis for the next reader. */
const built = vi.hoisted(() => new Map<string, unknown>())
vi.mock("@/lib/counter/adapters/inventory-home", () => ({
  saved: async (key: string, _account: string, load: () => Promise<unknown>) => {
    const v = await load()
    built.set(key, v)
    return v
  },
  loadWeekBoard: vi.fn(),
  countedByNames: async () => {
    const crew = new Map(names.fx!.crewRows().map((c) => [c.id, c]))
    const users = new Map(names.fx!.userRows().map((u) => [u.id, u]))
    return { crew: (id: string | null) => (id ? (crew.get(id) ?? null) : null), user: (id: string) => users.get(id) ?? null }
  },
}))

import { asTyped, finishedOf, listOf, loadFinished, loadItemDetail, loadLatestBoard, loadStoreHistory } from "@/lib/counter/adapters/inventory-plain"
import { loadWeekStores } from "@/lib/counter/adapters/this-week"
import { filedStamp, countWeekFrom } from "@/lib/inventory/count-week"
import type { WeekItemFlow } from "@/lib/counter/adapters/item-flow"

const crew = { firstName: "Ana", lastName: null }
const row = (id: string, storeId: string, o: { countedAt: string; startedAt: string; completedAt: string }) => ({
  id, storeId, countedAt: new Date(o.countedAt), startedAt: new Date(o.startedAt), completedAt: new Date(o.completedAt), countedByCrewMember: crew, countedByUser: null,
})

beforeEach(() => {
  vi.clearAllMocks()
  names.fx = countedByFixtures()
  // The names are read beside the counts, so the fixtures' names are known up front.
  names.fx.idForm([{ countedByCrewMember: null, countedByUser: { name: "Owner" } }])
})

describe("when an inventory was really done", () => {
  it("is the last line saved: done on time and sent days later reads on time, with how long it took", () => {
    // Counted Sun Dec 13, 9:00 to 9:40 pm LA; sent Wed Dec 16.
    const [c] = finishedOf(
      [row("k1", "s1", { countedAt: "2026-12-14T05:40:00Z", startedAt: "2026-12-14T05:00:00Z", completedAt: "2026-12-17T02:00:00Z" })],
      new Map([["k1", new Date("2026-12-14T05:40:00Z")]]),
    )
    expect(c).toMatchObject({ at: "2026-12-14T05:40:00.000Z", doneAt: "2026-12-14T05:40:00.000Z", late: false, minutes: 40, by: "Ana" })
  })

  it("a late inventory filed to last week prints its real time, reads late, and is cut there", () => {
    const stamp = filedStamp(countWeekFrom("2026-12-07"))
    const [c] = finishedOf(
      [row("k2", "s1", { countedAt: stamp.toISOString(), startedAt: "2026-12-14T17:30:00Z", completedAt: "2026-12-14T18:20:00Z" })],
      new Map([["k2", new Date("2026-12-14T18:13:00Z")]]),
    )
    expect(c).toMatchObject({ at: stamp.toISOString(), doneAt: "2026-12-14T18:13:00.000Z", flowAt: "2026-12-14T18:13:00.000Z", late: true, minutes: 43 })
  })

  it("leaves out how long it took when it was left open for hours", () => {
    const [c] = finishedOf(
      [row("k3", "s1", { countedAt: "2026-12-14T05:40:00Z", startedAt: "2026-12-13T17:00:00Z", completedAt: "2026-12-14T05:41:00Z" })],
      new Map([["k3", new Date("2026-12-14T05:40:00Z")]]),
    )
    expect(c.minutes).toBeNull()
  })

  it("reads the last lines in one grouped read beside the counts, both through the account", async () => {
    db.stockCount.findMany.mockResolvedValue([])
    db.stockCountLine.groupBy.mockResolvedValue([])
    await loadFinished("acct", Date.parse("2026-12-17T18:00:00Z"))
    const countWhere = db.stockCount.findMany.mock.calls[0][0].where
    expect(countWhere).toMatchObject({ store: { accountId: "acct" }, status: "COMPLETED" })
    expect(db.stockCountLine.groupBy).toHaveBeenCalledTimes(1)
    expect(db.stockCountLine.groupBy.mock.calls[0][0]).toEqual({ by: ["stockCountId"], where: { stockCount: countWhere }, _max: { updatedAt: true } })
  })
})

// ---------------------------------------------------------------------------
// An item opened in place, against the way it was put together before
// ---------------------------------------------------------------------------

const DAY = 86_400_000
/** Three stores; s1 has four inventories, s2 two, s3 one. The third of s1's is a late one filed to its week. */
const counts = [
  ...[0, 1, 2, 3].map((i) => ({ id: `a${i}`, storeId: "s1", at: Date.parse("2026-11-23T06:00:00Z") + i * 7 * DAY })),
  ...[0, 1].map((i) => ({ id: `b${i}`, storeId: "s2", at: Date.parse("2026-12-07T05:00:00Z") + i * 7 * DAY })),
  { id: "c0", storeId: "s3", at: Date.parse("2026-12-14T05:00:00Z") },
]
function seed() {
  stores.mockResolvedValue([{ id: "s1", name: "Chris N Eddys - Hollywood" }, { id: "s2", name: "Chris N Eddys - Glendale" }, { id: "s3", name: "Chris N Eddys - Van Nuys" }])
  db.stockCount.findMany.mockResolvedValue(
    [...counts].sort((x, y) => y.at - x.at).map((c) => ({
      id: c.id, storeId: c.storeId, countedAt: new Date(c.at), startedAt: new Date(c.at - 30 * 60_000), completedAt: new Date(c.at + 60_000),
      countedByCrewMember: null, countedByUser: { name: "Owner" },
    })),
  )
  db.stockCountLine.groupBy.mockResolvedValue([])
  db.stockCountLine.findFirst.mockResolvedValue({ breakdown: { ci_buns: [2, 4] }, nativeQty: 100, nativeUnit: "each" })
  list.mockResolvedValue([
    { id: "ci_buns", area: "dry", canonicalIngredientId: "buns", layers: [{ label: "Cases", qty: 48, of: "each", per: 48 }, { label: "Loose (each)", qty: 1, of: "each", per: 1 }], canonicalIngredient: { name: "Potato buns", recipeUnit: "each", costPerRecipeUnit: 0.4, photoBlobPathname: null } },
    { id: "ci_beef", area: "walk_in", canonicalIngredientId: "beef", layers: [], canonicalIngredient: { name: "Ground beef", recipeUnit: "lb", costPerRecipeUnit: 4, photoBlobPathname: null } },
  ])
  // A week's figures depend only on its store, its two marks and the item: any slicing that reads the same stretch gets the same flow.
  flows.mockImplementation(async (opts: { asks: Array<{ storeId: string; marks: Array<{ countId: string; at: Date }> }> }) => {
    const out = new Map<string, Array<Map<string, WeekItemFlow>>>()
    for (const a of opts.asks) {
      const weeks = a.marks.slice(1).map((to, i) => {
        const from = a.marks[i]
        const seedN = (from.at.getTime() / 3_600_000 + to.at.getTime() / 7_200_000 + a.storeId.length) % 97
        return new Map(["buns", "beef"].map((id, k) => {
          const start = 100 + seedN + k
          const cameIn = 400 + k * 3
          const sold = 380 + (seedN % 11)
          const end = 60 + (seedN % 7)
          const short = start + cameIn - sold - end
          return [id, { start, cameIn, end, sold, used: start + cameIn - end, trim: { state: "not_measured" }, thrownOut: 0, otherLogged: 0, short, shortDollars: short * 0.4, withinSpread: null, movedIn: 0, movedOut: 0, moves: [], rough: false, why: { start: "entered", end: "entered", bills: "ok", unreadable: [], recipe: "ok", unsizedBox: null } } as WeekItemFlow]
        }))
      })
      out.set(a.storeId, weeks)
    }
    return out
  })
}

/** `loadItemDetail` as it was before: the history, the home's board and the line, each read on its own. */
async function before(accountId: string, storeId: string, ingredientId: string, weekId: string | null) {
  const [history, latest] = await Promise.all([loadStoreHistory(accountId, storeId), loadLatestBoard(accountId)])
  const closing = weekId ?? history?.weeks[0]?.countId ?? null
  const fresh = await loadItemDetail(accountId, storeId, ingredientId, closing)
  return {
    weeks: history!.weeks.map((w) => ({ countId: w.countId, label: w.label, by: w.who.by, late: w.who.late, figs: w.items[ingredientId] })).filter((w) => w.figs),
    others: latest!.stores.filter((s) => s.store.id !== storeId).map((s) => ({ store: s.store, label: s.week?.label ?? null, figs: s.week?.rows.find((r) => r.id === ingredientId)?.figs ?? null })),
    typed: fresh?.typed ?? null,
  }
}

describe("asTyped", () => {
  const item = (layers: unknown[]) => listOf([{ id: "ci_buns", area: "dry", canonicalIngredientId: "buns", layers, canonicalIngredient: { name: "Potato buns", recipeUnit: "each", costPerRecipeUnit: 0.4, photoBlobPathname: null } }] as unknown as Parameters<typeof listOf>[0])[0]
  const box = { label: "Cases", qty: 48, of: "each", per: 48 }

  it("reads a line back box by box, and says nothing once the sizes have changed under it", () => {
    const two = item([box, { label: "each", qty: 1, of: "each", per: 1 }])
    expect(asTyped({ breakdown: { ci_buns: [2, 4] } }, two)).toMatch(/2 cases.*4/)
    // Typed when the item had three sizes: "4" was not loose buns then.
    expect(asTyped({ breakdown: { ci_buns: [2, 4, 1] } }, two)).toBeNull()
    expect(asTyped({ breakdown: { ci_buns: [2] } }, two)).toBeNull()
  })
})

describe("an item opened in place", () => {
  it("gives the same figures as the history and the home's board read apart", async () => {
    seed()
    for (const weekId of [null, "a2"]) {
      const was = await before("acct", "s1", "buns", weekId)
      vi.clearAllMocks()
      seed()
      const now = await loadItemDetail("acct", "s1", "buns", weekId)
      expect(now).toEqual({ ...was, trimNote: null })
      expect(now!.weeks).toHaveLength(3)
      expect(now!.others.map((o) => o.figs === null)).toEqual([false, true])
      expect(now!.typed).toMatch(/loose buns/)
    }
  })

  it("saves the same history and home board for the next reader as their own loaders build", async () => {
    seed()
    const history = await loadStoreHistory("acct", "s1")
    const board = await loadLatestBoard("acct")
    built.clear()
    await loadItemDetail("acct", "s1", "buns", null)
    expect(built.get("plain-history:s1")).toEqual(history)
    expect(built.get("plain-latest")).toEqual(board)
  })

  it("reads the stores, the inventories and the list once, and the flows in one read for the store and the others", async () => {
    seed()
    await loadItemDetail("acct", "s1", "buns", null)
    expect(stores).toHaveBeenCalledTimes(1)
    expect(db.stockCount.findMany).toHaveBeenCalledTimes(1)
    expect(db.stockCountLine.groupBy).toHaveBeenCalledTimes(1)
    expect(list).toHaveBeenCalledTimes(1)
    expect(flows).toHaveBeenCalledTimes(1)
    expect(flows.mock.calls[0][0].asks.map((a: { storeId: string; marks: unknown[] }) => [a.storeId, a.marks.length])).toEqual([["s1", 4], ["s2", 2]])
    expect(db.stockCountLine.findFirst).toHaveBeenCalledTimes(1)
    expect(db.stockCountLine.findFirst.mock.calls[0][0].where).toEqual({ stockCountId: "a3", canonicalIngredientId: "buns", stockCount: { storeId: "s1", store: { accountId: "acct" } } })
  })

  it("starts the line as typed with everything else when the week is named", async () => {
    seed()
    let linesAsked = 0
    let flowsAsked = 0
    db.stockCountLine.findFirst.mockImplementation(async () => {
      linesAsked = flowsAsked + 1
      return null
    })
    const flowImpl = flows.getMockImplementation()!
    flows.mockImplementation(async (o: never) => {
      flowsAsked++
      return flowImpl(o)
    })
    await loadItemDetail("acct", "s1", "buns", "a2")
    // Asked before the flows were.
    expect(linesAsked).toBe(1)
  })
})

describe("a late inventory's week", () => {
  it("is cut where it was really done, and still labelled and filed by its stamp", async () => {
    seed()
    const stamp = filedStamp(countWeekFrom("2026-12-07"))
    db.stockCount.findMany.mockResolvedValue([
      { id: "x2", storeId: "s1", countedAt: stamp, startedAt: new Date("2026-12-14T17:30:00Z"), completedAt: new Date("2026-12-14T18:20:00Z"), countedByCrewMember: null, countedByUser: { name: "Owner" } },
      { id: "x1", storeId: "s1", countedAt: new Date("2026-12-07T05:00:00Z"), startedAt: new Date("2026-12-07T04:30:00Z"), completedAt: new Date("2026-12-07T05:01:00Z"), countedByCrewMember: null, countedByUser: { name: "Owner" } },
    ])
    db.stockCountLine.groupBy.mockResolvedValue([{ stockCountId: "x2", _max: { updatedAt: new Date("2026-12-14T18:13:00Z") } }])
    const week = (await loadWeekStores("acct", "2026-12-07")).s1
    expect(flows.mock.calls[0][0].asks[0].marks).toEqual([
      { countId: "x1", at: new Date("2026-12-07T05:00:00Z") },
      { countId: "x2", at: new Date("2026-12-14T18:13:00Z") },
    ])
    expect(week!.label).toBe("Dec 7 to Dec 13")
    expect(week!.who).toMatchObject({ at: stamp.toISOString(), doneAt: "2026-12-14T18:13:00.000Z", late: true })
  })
})
