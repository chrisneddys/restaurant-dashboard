// Moves between stores, read the way docs/query-rules.md asks: the account's
// moves ONCE per flow read for the widest span, beside the other reads, and
// sliced by store and week in JS; the answered-No questions once, and only on
// a store's latest week. No query per store and none per item.
//
// A fake database counts every query the three Inventory reads make: the
// home's board, one store's screen and an item opened in place. A store's
// latest week reads nothing for the other stores while the home's board is
// saved: the same queries with two stores or three.
import { beforeEach, describe, expect, it, vi } from "vitest"

type Call = { op: string; args: unknown }
const calls: Call[] = []

const DAY = 86_400_000
const now = Date.now()
const at = (daysAgo: number) => new Date(now - daysAgo * DAY)
const STORES = [
  { id: "s1", name: "Chris N Eddys - Hollywood", isActive: true, accountId: "a1" },
  { id: "s2", name: "Chris N Eddys - Glendale", isActive: true, accountId: "a1" },
  { id: "s3", name: "Chris N Eddys - Van Nuys", isActive: true, accountId: "a1" },
]
/** Each store's three finished inventories, a week apart. */
const ALL_COUNTS = [
  ...[21, 14, 7].map((d, i) => ({ id: `h${i}`, storeId: "s1", countedAt: at(d) })),
  ...[20, 13, 6].map((d, i) => ({ id: `g${i}`, storeId: "s2", countedAt: at(d) })),
  ...[19, 12, 5].map((d, i) => ({ id: `v${i}`, storeId: "s3", countedAt: at(d) })),
]
/** How many stores the account has in this test: two unless it says three. */
const world = { stores: 2 }
const stores = () => STORES.slice(0, world.stores)
const counts = () => ALL_COUNTS.filter((c) => stores().some((s) => s.id === c.storeId))
const transfers = [
  // In both stores' latest week (14 to 7 days ago at Hollywood, 13 to 6 at Glendale).
  { id: "t1", fromStoreId: "s1", toStoreId: "s2", canonicalIngredientId: "rolls", qty: 360, entered: { countItemId: "ci_rolls", parts: [{ label: "Cases", qty: 5 }] }, occurredAt: at(10), createdAt: at(5), source: "button", createdByUser: { name: "Chris" } },
  // After Hollywood's last inventory (7 days ago): since the last inventory, in no finished week.
  { id: "t2", fromStoreId: "s1", toStoreId: "s2", canonicalIngredientId: "rolls", qty: 72, entered: { countItemId: "ci_rolls", parts: [{ label: "Cases", qty: 1 }] }, occurredAt: at(2), createdAt: at(2), source: "button", createdByUser: { name: "Chris" } },
  // Hollywood's week before (21 to 14 days ago), not its latest.
  { id: "t0", fromStoreId: "s1", toStoreId: "s2", canonicalIngredientId: "rolls", qty: 72, entered: { countItemId: "ci_rolls", parts: [{ label: "Cases", qty: 1 }] }, occurredAt: at(17), createdAt: at(12), source: "button", createdByUser: { name: "Chris" } },
]

function answer(model: string, method: string, args: unknown): unknown {
  switch (`${model}.${method}`) {
    case "store.findMany":
      return stores()
    case "stockCount.findMany":
      return counts()
        .sort((a, b) => b.countedAt.getTime() - a.countedAt.getTime())
        .map((c) => ({ ...c, startedAt: new Date(c.countedAt.getTime() - 30 * 60_000), completedAt: c.countedAt, countedByCrewMemberId: null, countedByUserId: "u1" }))
    case "countItem.findMany":
      return [
        {
          id: "ci_rolls", area: "dry", canonicalIngredientId: "rolls",
          layers: [{ label: "Cases", qty: 72, of: "each" }, { label: "Loose (each)", qty: 1, of: "each" }],
          canonicalIngredient: { id: "rolls", name: "Potato rolls", recipeUnit: "each", costPerRecipeUnit: 0.5, category: null, photoBlobPathname: null, caseUnit: "CS", recipeUnitsPerCase: 72, innerPackUnit: null, innerPacksPerCase: null },
        },
      ]
    case "stockTransfer.findMany":
      return transfers.filter((t) => t.occurredAt >= (args as { where: { occurredAt: { gte: Date } } }).where.occurredAt.gte)
    case "stockCountLine.findFirst":
      return null
    default:
      return method === "findFirst" || method === "findUnique" ? null : []
  }
}

const fake = vi.hoisted(() => ({ db: null as unknown }))
fake.db = new Proxy({} as Record<string, unknown>, {
  get(_t, model: string) {
    if (model === "$queryRaw") {
      return async (...a: unknown[]) => {
        calls.push({ op: "$queryRaw", args: a })
        return []
      }
    }
    return new Proxy({}, {
      get(_m, method: string) {
        return async (args: unknown) => {
          calls.push({ op: `${model}.${method}`, args })
          return answer(model, method, args)
        }
      },
    })
  },
})
vi.mock("@/lib/prisma", () => ({
  get prisma() {
    return fake.db
  },
}))
/** What is saved in Redis, by key: empty unless a test saves the home's board first. */
const redis = vi.hoisted(() => new Map<string, unknown>())
vi.mock("@/lib/counter/adapters/inventory-home", () => ({
  saved: async (key: string, _account: string, load: () => Promise<unknown>) => (redis.has(key) ? redis.get(key) : load()),
  loadWeekBoard: vi.fn(),
  // Not counted here: this test counts the moves reads, and the names are
  // pinned once per render in tests/lib/counter/inventory-counted-by-shared.test.ts.
  countedByNames: async () => ({ crew: () => null, user: (id: string) => (id === "u1" ? { name: "Owner" } : null) }),
}))

import { loadItemDetail, loadLatestBoard, loadStoreWeek } from "@/lib/counter/adapters/inventory-plain"

const tally = () => {
  const by: Record<string, number> = {}
  for (const c of calls) by[c.op] = (by[c.op] ?? 0) + 1
  return { total: calls.length, by }
}

beforeEach(() => {
  calls.length = 0
  redis.clear()
  world.stores = 2
})

/** The home has been looked at: its board is saved, as `getInventoryPlainHomeSectionPromises` saves it. */
async function homeSaved() {
  redis.set("plain-latest", await loadLatestBoard("a1"))
  calls.length = 0
}

const orderReads = () => calls.filter((c) => c.op === "$queryRaw").length

describe("moves are read once, beside the other reads", () => {
  it("home: one moves read for every store's latest week, no question read", async () => {
    const board = await loadLatestBoard("a1")
    const t = tally()
    expect(t.by["stockTransfer.findMany"]).toBe(1)
    expect(t.by["stockTransferDismissal.findMany"]).toBeUndefined()
    expect(t.total).toBe(QUERIES.home)
    // Both ends of the account, one span from before the oldest week.
    const where = (calls.find((c) => c.op === "stockTransfer.findMany")!.args as { where: unknown }).where
    expect(where).toMatchObject({ fromStore: { accountId: "a1" }, toStore: { accountId: "a1" } })
    // The move sliced into each store's latest week, out at one and in at the other.
    const rows = (id: string) => board!.stores.find((s) => s.store.id === id)!.week!.rows
    expect(rows("s1")[0].moves.map((m) => [m.id, m.dir, m.store.id, m.words])).toEqual([["t1", "out", "s2", "5 cases"]])
    expect(rows("s2")[0].moves.map((m) => [m.id, m.dir, m.store.id])).toEqual([["t1", "in", "s1"]])
  })

  it("one store's latest week, with the home's board saved: its own flow, the answered-No questions, nothing for the other store", async () => {
    await homeSaved()
    const week = await loadStoreWeek("a1", "s1", null)
    const t = tally()
    expect(t.by["stockTransfer.findMany"]).toBe(1)
    expect(t.by["stockTransferDismissal.findMany"]).toBe(1)
    // Its own orders only: one pair (items and add-ons).
    expect(orderReads()).toBe(2)
    expect(t.total).toBe(QUERIES.storeLatest)
    expect(week!.rows[0].moves.map((m) => m.id)).toEqual(["t1"])
    expect(week!.lastLabel).not.toBeNull()
  })

  it("one store's latest week reads the same with three stores as with two", async () => {
    world.stores = 3
    await homeSaved()
    await loadStoreWeek("a1", "s1", null)
    expect(orderReads()).toBe(2)
    expect(tally().total).toBe(QUERIES.storeLatest)
  })

  it("one store's latest week with no board saved builds the home's board, which is then saved for the home too", async () => {
    await loadStoreWeek("a1", "s1", null)
    // Outside a render nothing is deduped (no React cache, no shared order read): its own read plus the whole home board.
    expect(tally().total).toBe(QUERIES.storeLatestCold)
  })

  it("a move since the last inventory is listed on the item, and is in no finished week's figures", async () => {
    await homeSaved()
    const week = await loadStoreWeek("a1", "s1", null)
    const rolls = week!.rows[0]
    expect(rolls.since.map((m) => [m.id, m.dir, m.store.id, m.words])).toEqual([["t2", "out", "s2", "1 case"]])
    expect(rolls.moves.map((m) => m.id)).toEqual(["t1"])
    // Moved out in the week is t1's 360 alone.
    expect(rolls.figs.movedOut).toBe(360)
    // And no read for it: the flow's own moves read.
    expect(tally().by["stockTransfer.findMany"]).toBe(1)
  })

  it("an older week at a store asks no question and reads no answers", async () => {
    await loadStoreWeek("a1", "s1", "h1")
    const t = tally()
    expect(t.by["stockTransfer.findMany"]).toBe(1)
    expect(t.by["stockTransferDismissal.findMany"]).toBeUndefined()
    expect(t.total).toBe(QUERIES.storeOlder)
  })

  it("an item opened in place: one moves read for its history and the other stores", async () => {
    const detail = await loadItemDetail("a1", "s1", "rolls", null)
    const t = tally()
    expect(t.by["stockTransfer.findMany"]).toBe(1)
    expect(t.total).toBe(QUERIES.item)
    expect(detail!.weeks).toHaveLength(2)
  })
})

/**
 * Every query each read makes on this data (two stores, three inventories
 * each; no React `cache()` dedupe, as in a server action). Before moves
 * between stores (main at 2ea46ea9) the same reads made: home 16, a store's
 * latest week 14, an older week 14, an item opened 17. Now one more each for
 * the moves, and on a store's latest week one more for the answered-No
 * questions: 16, with two stores or three, once the home's board is saved
 * (the review of 0eca6dc2 asked that the store screen stop reading the other
 * stores' orders; it read 18 with two stores, and one order pair more per store). With no board
 * saved it builds the home's board (here 33, nothing deduped; in a render the
 * account-wide reads are `cache()`d and the order reads go as one pair).
 */
const QUERIES = { home: 17, storeLatest: 16, storeLatestCold: 33, storeOlder: 15, item: 18 }
