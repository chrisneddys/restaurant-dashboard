import { normalizeVendorName } from "@/lib/vendor-normalize"
// Inventory home adapter — the boards the home list's screens loaded; This week
// and To order still feed Inventory made plain.
//
// 1. This week: a store's inventory is finished, entered and not sent, or not
//    started, with how many of the list's items it holds and the one before.
// 2. Each board is every store at once, built from the loaders the old tabs
//    used, so a picked store is a slice and never a second load.
// 3. Waste: "ever" is its own question; sales are not read with nothing logged.
// 4. Tenancy: every read carries the account. No stores is an empty section.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { countedByFixtures } from "../../../helpers/counted-by"
import { itemFlow, onHand, THROWN_OUT_REASONS, type ItemFlowInput } from "@/lib/counter/item-flow"
import type { LoadedItemFlow } from "@/lib/counter/adapters/item-flow"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    countItem: { findMany: vi.fn() },
    stockCount: { findMany: vi.fn() },
    crewMember: { findMany: vi.fn() },
    user: { findMany: vi.fn() },
    inventoryAdjustment: { findMany: vi.fn(), findFirst: vi.fn() },
    otterDailySummary: { findMany: vi.fn() },
  },
}))
const draft = vi.hoisted(() => ({ loadStoreDraft: vi.fn() }))
vi.mock("@/lib/counter/adapters/draft-orders", () => draft)
const pair = vi.hoisted(() => ({ latestTwoCounts: vi.fn(), loadLatestPair: vi.fn() }))
vi.mock("@/lib/counter/adapters/count", async (actual) => ({ ...(await actual<typeof import("@/lib/counter/adapters/count")>()), latestTwoCounts: pair.latestTwoCounts, loadLatestPair: pair.loadLatestPair }))
const flow = vi.hoisted(() => ({ loadItemFlows: vi.fn() }))
vi.mock("@/lib/counter/adapters/item-flow", () => flow)
vi.mock("@/lib/counter/adapters/bought-vs-sold", () => ({ loadBoughtVsSold: vi.fn(async () => null), viewOf: vi.fn() }))
// The store's rows, as To order's draft reads them: handed to the flow so it does not read them again.
const storeRows = vi.hoisted(() => ({ loadStoreRows: vi.fn(async (accountId: string, storeId: string) => ({ accountId, storeId, mappings: [], countLines: [], deliveryLines: [], adjustments: [] })) }))
vi.mock("@/lib/inventory/store-inventory-context", () => storeRows)

import { prisma } from "@/lib/prisma"
import { plainName } from "@/lib/counter/plain-names"
import {
  loadMissingBoard, loadOrderBoard, loadStoreOrderBoard, loadWasteBoard, loadWeekBoard,
} from "@/lib/counter/adapters/inventory-home"
import { rowCantTellSay, missingLine, rowWorking } from "@/lib/counter/inventory-home"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const ACCOUNT = "acc_1"
// Monday 7 Dec 2026, 7:50 pm in Los Angeles. The week began that morning at 4:00 am.
const NOW = new Date("2026-12-08T03:50:00Z").getTime()
const GL = "s_gl"
const HW = "s_hw"
const VN = "s_vn"

const item = (id: string, unit: string | null = "each") => ({
  id: `ci_${id}`, area: "fridge", layers: [{ label: "Cases", qty: 10, of: "each", per: 10 }], canonicalIngredientId: id,
  canonicalIngredient: { name: id, recipeUnit: unit, costPerRecipeUnit: 2 },
})
const lines = (...ids: string[]) => ids.map((id) => ({ canonicalIngredientId: id, createdAt: new Date("2026-12-07T10:43:00Z") }))

let stores: Array<{ id: string; name: string; isActive: boolean; checkCode: string | null }>
let open: unknown[]
let finished: unknown[]

beforeEach(() => {
  vi.clearAllMocks()
  process.env.NEXTAUTH_URL = "https://app.example.test"
  stores = [
    { id: GL, name: "Chris N Eddys - Glendale", isActive: true, checkCode: "gl-code" },
    { id: HW, name: "Chris N Eddys - Hollywood", isActive: true, checkCode: "hw-code" },
    { id: VN, name: "Chris N Eddys - Van Nuys", isActive: true, checkCode: null },
  ]
  open = []
  finished = []
  asMock(prisma.store.findMany).mockImplementation(async () => stores)
  // "a" sits at two stops: one item on the list. "nounit" cannot be entered, so it is not on it.
  asMock(prisma.countItem.findMany).mockResolvedValue([item("a"), item("a"), item("b"), item("c"), item("nounit", null)])
  const fx = countedByFixtures()
  asMock(prisma.stockCount.findMany).mockImplementation(async (args: { where: { status: string } }) => (args.where.status === "IN_PROGRESS" ? open : fx.idForm(finished as Array<Record<string, unknown>>)))
  asMock(prisma.crewMember.findMany).mockImplementation(async () => fx.crewRows())
  asMock(prisma.user.findMany).mockImplementation(async () => fx.userRows())
  asMock(prisma.inventoryAdjustment.findMany).mockResolvedValue([])
  asMock(prisma.inventoryAdjustment.findFirst).mockResolvedValue(null)
  asMock(prisma.otterDailySummary.findMany).mockResolvedValue([])
})

describe("this week", () => {
  it("reads each store's state, how much of the list is entered, and the inventory before", async () => {
    open = [
      { storeId: GL, startedAt: new Date("2026-12-07T03:00:00Z"), lines: lines("a", "b", "c") },
      // An older open one at the same store is not the one in hand.
      { storeId: GL, startedAt: new Date("2026-12-03T03:00:00Z"), lines: lines("a") },
    ]
    finished = [
      { storeId: HW, countedAt: new Date("2026-12-07T17:41:00Z"), countedByCrewMember: { firstName: "Chris", lastName: "K" }, countedByUser: null, lines: lines("a", "b", "c", "off_the_list") },
      { storeId: HW, countedAt: new Date("2026-11-27T22:39:00Z"), countedByCrewMember: null, countedByUser: { name: "Owner" }, lines: lines("a", "b") },
      { storeId: GL, countedAt: new Date("2026-11-09T07:59:00Z"), countedByCrewMember: null, countedByUser: null, lines: lines("a") },
    ]
    const board = (await loadWeekBoard(ACCOUNT, NOW))!
    expect(board).toMatchObject({ list: 3, today: "2026-12-07", todaySay: "Mon Dec 7", weekday: 0 })
    expect(board.stores).toEqual([
      { id: GL, name: "Glendale", state: "open", entered: 3, at: "2026-12-07T10:43:00.000Z", by: null, last: { at: "2026-11-09T07:59:00.000Z", entered: 1 }, crewLink: "https://app.example.test/checks/gl-code/inventory" },
      { id: HW, name: "Hollywood", state: "finished", entered: 3, at: "2026-12-07T17:41:00.000Z", by: "Chris K", last: { at: "2026-11-27T22:39:00.000Z", entered: 2 }, crewLink: "https://app.example.test/checks/hw-code/inventory" },
      { id: VN, name: "Van Nuys", state: "none", entered: 0, at: null, by: null, last: null, crewLink: null },
    ])
  })

  it("a store with this week's sent is finished whatever is still open there", async () => {
    open = [{ storeId: HW, startedAt: new Date("2026-12-07T18:00:00Z"), lines: lines("a") }]
    finished = [{ storeId: HW, countedAt: new Date("2026-12-07T17:41:00Z"), countedByCrewMember: null, countedByUser: { name: "Owner" }, lines: lines("a", "b", "c") }]
    const hw = (await loadWeekBoard(ACCOUNT, NOW))!.stores.find((s) => s.id === HW)!
    expect(hw).toMatchObject({ state: "finished", entered: 3, by: "Owner" })
  })

  it("Sunday is the last day of the week", async () => {
    // Sunday 13 Dec, noon in Los Angeles.
    expect((await loadWeekBoard(ACCOUNT, new Date("2026-12-13T20:00:00Z").getTime()))!.weekday).toBe(6)
    // 2 am on Monday still belongs to Sunday: the week turns over at 4 am.
    expect((await loadWeekBoard(ACCOUNT, new Date("2026-12-14T10:00:00Z").getTime()))!.weekday).toBe(6)
  })
})

describe("to order", () => {
  // loadOrderBoard reads the clock (the week it trusts), so pin it to the
  // test's Monday: from 2026-12-15 the 12-07 inventory was "last week" and
  // this went red on main with no code change.
  beforeEach(() => { vi.useFakeTimers({ now: NOW, toFake: ["Date"] }) })
  afterEach(() => { vi.useRealTimers() })

  it("is every store's own draft, with the inventory it reads from and whether one is waiting", async () => {
    open = [{ storeId: GL, startedAt: new Date("2026-12-07T03:00:00Z"), lines: lines("a") }]
    finished = [{ storeId: HW, countedAt: new Date("2026-12-07T17:41:00Z"), countedByCrewMember: null, countedByUser: null, lines: lines("a", "b", "c") }]
    const row = (name: string, dollars: number | null) => ({ id: name, name, dollars, urgent: false, daysLeft: 3 })
    draft.loadStoreDraft.mockImplementation(async (_account: string, storeId: string) => ({
      vendors: storeId === HW ? [{ vendor: "IFS", rows: [row("x", 5)], dollars: 5 }, { vendor: "Sysco", rows: [row("y", 10), row("z", null)], dollars: 10 }] : [],
      // "a" is on the inventory list; "Ketchup" is only in a recipe, so it is not the list's business.
      covered: 2, notCounted: storeId === GL ? [plainName("a"), "Ketchup"] : [], notCountedIds: storeId === GL ? ["a", "ketchup"] : [],
      belowZero: storeId === GL ? ["Ketchup"] : [], outRows: [],
    }))
    const board = (await loadOrderBoard(ACCOUNT))!
    expect(draft.loadStoreDraft.mock.calls.map((c) => c.slice(0, 3))).toEqual([[ACCOUNT, GL, 4], [ACCOUNT, HW, 4], [ACCOUNT, VN, 4]])
    expect(board.stores.map((s) => [s.name, s.lines, s.dollars, s.open, s.from?.entered ?? null, s.neverEntered])).toEqual([
      ["Glendale", 0, null, true, null, [plainName("a")]],
      ["Hollywood", 3, 15, false, 3, []],
      ["Van Nuys", 0, null, false, null, []],
    ])
    // The biggest order first.
    expect(board.stores[1].vendors.map((v) => v.vendor)).toEqual(["Sysco", "IFS"])
    expect(board.stores[0].belowZero).toEqual([])
  })

  it("puts a trusted store's below-zero items on its list, and says which entered items have a box with no size", async () => {
    open = [{ storeId: GL, startedAt: new Date("2026-12-07T03:00:00Z"), lines: lines("a") }]
    finished = [{
      storeId: HW, countedAt: new Date("2026-12-07T17:41:00Z"), countedByCrewMember: null, countedByUser: null,
      lines: [{ canonicalIngredientId: "a", nativeUnit: null }, { canonicalIngredientId: "b", nativeUnit: null }, { canonicalIngredientId: "c", nativeUnit: "partial" }],
    }]
    const out = { id: "b", name: plainName("b"), dollars: 28, urgent: true, daysLeft: 0, out: true }
    draft.loadStoreDraft.mockImplementation(async (_account: string, storeId: string) => ({
      vendors: storeId === HW ? [{ vendor: "Sysco", rows: [{ id: "a", name: plainName("a"), dollars: 10, urgent: false, daysLeft: 2 }], dollars: 10 }] : [],
      covered: 0, notCounted: storeId === HW ? [plainName("c")] : [], notCountedIds: storeId === HW ? ["c"] : [],
      belowZero: [plainName("b")], outRows: [{ vendor: "SYSCO", vendorKey: normalizeVendorName("SYSCO"), lead: "", row: out }],
    }))
    const board = (await loadOrderBoard(ACCOUNT))!
    const hw = board.stores.find((s) => s.id === HW)!
    expect(hw.vendors.map((v) => v.rows.map((r) => r.id))).toEqual([["b", "a"]])
    expect([hw.lines, hw.dollars, hw.belowZero, hw.unsized, hw.neverEntered]).toEqual([2, 38, [], [plainName("c")], []])
    // A store that can't be trusted keeps them in its warning, off the list.
    const gl = board.stores.find((s) => s.id === GL)!
    expect([gl.lines, gl.belowZero]).toEqual([0, [plainName("b")]])
  })

  it("reads the stores, the list and the inventories once where nothing is cached (To order is a server action)", async () => {
    draft.loadStoreDraft.mockResolvedValue({ vendors: [], covered: 0, notCounted: [], notCountedIds: [], belowZero: [], outRows: [] })
    const one = (await loadStoreOrderBoard(ACCOUNT, HW))!
    expect(one.stores.map((s) => s.id)).toEqual([HW])
    // Outside a render `cache()` keeps nothing: the week board is built from the
    // order board's own reads, not read a second time.
    expect(asMock(prisma.store.findMany)).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.countItem.findMany)).toHaveBeenCalledTimes(1)
    // The open and the finished inventories: one read each.
    expect(asMock(prisma.stockCount.findMany)).toHaveBeenCalledTimes(2)
    for (const [args] of asMock(prisma.stockCount.findMany).mock.calls) expect(args.where.store).toEqual({ accountId: ACCOUNT })
    expect(asMock(prisma.countItem.findMany).mock.calls[0][0].where).toMatchObject({ accountId: ACCOUNT, canonicalIngredient: { accountId: ACCOUNT } })
    expect(draft.loadStoreDraft.mock.calls.map((c) => c.slice(0, 2))).toEqual([[ACCOUNT, HW]])
  })

  it("gives a store the same entry alone as on every store's board", async () => {
    open = [{ storeId: GL, startedAt: new Date("2026-12-07T03:00:00Z"), lines: lines("a") }]
    finished = [{ storeId: HW, countedAt: new Date("2026-12-07T17:41:00Z"), countedByCrewMember: null, countedByUser: null, lines: lines("a", "b", "c") }]
    draft.loadStoreDraft.mockImplementation(async (_account: string, storeId: string) => ({
      vendors: storeId === HW ? [{ vendor: "Sysco", rows: [{ id: "a", name: plainName("a"), dollars: 10, urgent: false, daysLeft: 2 }], dollars: 10 }] : [],
      covered: 1, notCounted: [], notCountedIds: storeId === GL ? ["a"] : [], belowZero: [], outRows: [],
    }))
    const all = (await loadOrderBoard(ACCOUNT))!
    for (const id of [GL, HW, VN]) {
      const alone = (await loadStoreOrderBoard(ACCOUNT, id))!
      expect(alone.stores).toEqual(all.stores.filter((s) => s.id === id))
      expect([alone.list, alone.today]).toEqual([all.list, all.today])
    }
  })

})

describe("not accounted for", () => {
  const FROM = { id: "hw_prev", countedAt: new Date("2026-11-30T17:00:00Z"), flowAt: new Date("2026-11-30T17:00:00Z") }
  const TO = { id: "hw_cur", countedAt: new Date("2026-12-07T17:41:00Z"), flowAt: new Date("2026-12-07T17:41:00Z") }
  const NOT_MEASURED = { factor: 1, measuredAt: null, spread: null, note: null }
  const MEASURED = new Date("2026-12-01T00:00:00Z")
  /** A loaded flow, worked out by the one function that owns short, as `loadItemFlows` does. */
  const flowOf = (over: Partial<ItemFlowInput>, enough: LoadedItemFlow["enough"] = null): LoadedItemFlow => {
    const i: ItemFlowInput = { start: 10, cameIn: 0, end: 10, sold: 0, trim: NOT_MEASURED, logged: [], cost: 1, ...over }
    return {
      ...itemFlow(i), start: i.start, cameIn: i.cameIn, rough: false, end: i.end, onHandNow: onHand(i), enough,
      spread: i.trim.spread, trimNote: i.trim.note, thrownEntries: i.logged.filter((e) => THROWN_OUT_REASONS.has(e.reason)).length,
    }
  }
  const onHollywood = (flows: Record<string, LoadedItemFlow>) => {
    pair.latestTwoCounts.mockImplementation(async (_account: string, storeId: string) => (storeId === HW ? { cur: TO, prev: FROM } : null))
    flow.loadItemFlows.mockImplementation(async () => new Map(Object.entries(flows)))
  }
  const listOf = (...items: Array<ReturnType<typeof item>>) => asMock(prisma.countItem.findMany).mockResolvedValue(items)

  it("a tomato row splits sold, trim, thrown out and short", async () => {
    listOf(item("tomato", "lb"), item("a"), item("b"))
    // The mock-up week at Hollywood: 25 lb on the shelf, 75 lb came in, 30 lb found. 46 lb sold,
    // trim measured at 0.77, 3 lb dropped. Each Chris's Way burger takes 0.039 lb, 0.039 ÷ 0.77 off the shelf.
    const per = 0.039 / 0.77
    const trim = { factor: 0.77, measuredAt: MEASURED, spread: 0.1, note: "one tomato, 8 or 9 slices and two ends" }
    const tomato = flowOf({ start: 25, cameIn: 75, end: 30, sold: 46, trim, logged: [{ reason: "DROPPED", qty: 3 }], cost: 1.5 }, { dish: "Chris's Way", per, n: 143 })
    onHollywood({ tomato })
    const board = (await loadMissingBoard(ACCOUNT))!
    // Each store with two inventories gets one flow read between them, nothing for the others.
    expect(flow.loadItemFlows.mock.calls).toEqual([[{ accountId: ACCOUNT, storeId: HW, from: { countId: "hw_prev", at: FROM.countedAt }, to: { countId: "hw_cur", at: TO.countedAt }, known: expect.any(Promise) }]])
    // The flow is handed that store's own rows (the draft's read), not another store's.
    await expect(flow.loadItemFlows.mock.calls[0]![0].known).resolves.toMatchObject({ accountId: ACCOUNT, storeId: HW })
    const p = board.stores.find((s) => s.id === HW)!.pair!
    expect(p).toMatchObject({ fromAt: FROM.countedAt.toISOString(), toAt: TO.countedAt.toISOString(), shortItems: 1, compared: 1, leftOut: 0 })
    const r = p.rows[0]
    expect(r).toMatchObject({ ingredientId: "tomato", unit: "lb", start: 25, cameIn: 75, sold: 46, found: 30, thrownOut: 3, otherLogged: 0, linked: true, untold: false, spread: 0.1, trimNote: trim.note })
    expect(r.trim.state).toBe("measured")
    // 46 × (1/0.77 − 1) ≈ 13.74 lb cut off; 25 + 75 − 46 − 13.74 − 3 ≈ 37.26 should be there; 30 found: 7.26 short.
    expect(r.trim.state === "measured" && r.trim.qty).toBeCloseTo(13.74, 2)
    expect(r.expected).toBeCloseTo(37.26, 2)
    expect(r.expected! - r.found).toBeCloseTo(7.26, 2)
    expect(r.dollars).toBeCloseTo(7.26 * 1.5, 2)
    expect(r.enough).toEqual({ dish: "Chris's Way", per, n: 143 })
    expect(Math.round((r.expected! - r.found) / r.enough!.per)).toBe(143)
    expect(rowWorking(r)).toBe("expected 37 lb after trim, found 30 lb")
  })

  it("an unmeasured item says trim not measured and counts none", async () => {
    listOf(item("onion", "lb"))
    // A factor of 0.8 typed in and never measured is a guess: nothing is taken off for it.
    const guess = { factor: 0.8, measuredAt: null, spread: null, note: null }
    onHollywood({ onion: flowOf({ start: 20, cameIn: 40, end: 12, sold: 40, trim: guess, cost: 2 }) })
    const r = (await loadMissingBoard(ACCOUNT))!.stores.find((s) => s.id === HW)!.pair!.rows[0]
    expect(r.trim).toEqual({ state: "not_measured" })
    // 20 + 40 − 40 = 20 should be there, 12 found: 8 lb short, all of it.
    expect([r.expected, r.found, r.dollars, r.spread, r.trimNote]).toEqual([20, 12, 16, null, null])
  })

  it("a store with one inventory has no pair", async () => {
    open = [{ storeId: GL, startedAt: new Date("2026-12-07T03:00:00Z"), lines: lines("a") }]
    onHollywood({ a: flowOf({}) })
    const board = (await loadMissingBoard(ACCOUNT))!
    expect(pair.latestTwoCounts.mock.calls).toEqual([[ACCOUNT, GL], [ACCOUNT, HW], [ACCOUNT, VN]])
    expect(flow.loadItemFlows.mock.calls.map(([o]) => o.storeId)).toEqual([HW])
    expect(board.stores.map((s) => [s.name, s.open, s.pair === null])).toEqual([["Glendale", true, true], ["Hollywood", false, false], ["Van Nuys", false, true]])
    // In words, never a row of zeros.
    expect(missingLine(board, VN)).toEqual({ answer: "Can't tell yet", sub: "Needs two finished inventories at a store", sure: "cant" })
    expect(missingLine(board, GL).sub).toBe("One inventory waiting to be finished")
  })

  it("the totals equal the sum of the rows, short and more-than-expected apart", async () => {
    listOf(item("a"), item("b"), item("c"), item("d"), item("e"), item("f"), item("g"))
    onHollywood({
      a: flowOf({ start: 10, cameIn: 5, end: 4, sold: 1, cost: 3, logged: [{ reason: "BURNT", qty: 1 }, { reason: "THEFT", qty: 1 }] }), // 15 − 1 − 2 = 12 expected, 4 found: $24 short
      b: flowOf({ start: 4, cameIn: 0, end: 10, sold: 0, cost: 2 }), // 4 expected, 10 found: $12 more
      c: flowOf({ start: 3, cameIn: 0, end: 2, sold: 0, cost: null }), // short, no price
      d: flowOf({ start: 0, cameIn: 0, end: 900, sold: 1303, cost: 0.04 }), // expected 0 − 1,303 = −1,303, 900 found: in neither
      e: flowOf({ start: 5, cameIn: 5, end: 2, sold: null, cost: 1 }), // no recipe: nothing sold to take off
      f: flowOf({ start: 5, cameIn: null, end: 2, sold: 1, cost: 1 }), // what came in isn't known
      g: flowOf({ start: 5, cameIn: 5, end: null, sold: 1, cost: 1 }), // not on the second inventory whole: not a row
    })
    const p = (await loadMissingBoard(ACCOUNT))!.stores.find((s) => s.id === HW)!.pair!
    expect(p.rows.map((r) => r.ingredientId).sort()).toEqual(["a", "b", "c", "d", "e", "f"])
    const kept = p.rows.filter((r) => !r.untold)
    const priced = kept.filter((r) => r.dollars !== null)
    expect(p.shortDollars).toBe(priced.reduce((t, r) => t + Math.max(0, r.dollars!), 0))
    expect(p.extraDollars).toBe(priced.reduce((t, r) => t + Math.max(0, -r.dollars!), 0))
    expect(p).toMatchObject({ shortDollars: 24, shortItems: 1, extraDollars: 12, compared: 3, leftOut: 3, wasteEntries: 1 })
    const by = new Map(p.rows.map((r) => [r.ingredientId, r]))
    expect([by.get("a")!.expected, by.get("a")!.found, by.get("a")!.thrownOut, by.get("a")!.otherLogged]).toEqual([12, 4, 1, 1])
    expect(by.get("b")!.linked).toBe(false)
    // Each can't-tell row says why, and none quotes an amount it doesn't have.
    expect(["d", "e", "f"].map((id) => [by.get(id)!.untold, by.get(id)!.dollars, rowWorking(by.get(id)!)])).toEqual([
      [true, -2203 * 0.04, rowCantTellSay({ expected: -1303, sold: 1303, cameIn: 0 })],
      [true, null, "can't tell: no recipe uses it yet, so nothing sold can be taken off"],
      [true, null, "can't tell: what came in isn't known from the invoices"],
    ])
    expect(rowWorking(by.get("d")!)).toBe("can't tell: more was used than the app knows came in")
    expect([by.get("d")!.expected, by.get("e")!.expected, by.get("f")!.expected]).toEqual([-1303, null, null])
  })

  it("a row whose came in rests on an invoice not checked yet is rough, and so is the store's figure", async () => {
    listOf(item("a"), item("b"))
    onHollywood({ a: { ...flowOf({ start: 10, cameIn: 5, end: 4, sold: 1, cost: 3 }), rough: true }, b: flowOf({ start: 4, cameIn: 0, end: 4, sold: 0 }) })
    const board = (await loadMissingBoard(ACCOUNT))!
    const p = board.stores.find((s) => s.id === HW)!.pair!
    expect(p.rows.map((r) => [r.ingredientId, r.rough])).toEqual([["a", true], ["b", false]])
    // Every item on the list compared, nothing more than expected: rough only because of the invoice.
    expect(missingLine({ ...board, list: 2 }, HW).sure).toBe("rough")
    const sure = { ...board, list: 2, stores: board.stores.map((s) => (s.pair ? { ...s, pair: { ...s.pair, rows: s.pair.rows.map((r) => ({ ...r, rough: false })) } } : s)) }
    expect(missingLine(sure, HW).sure).toBe("sure")
  })

  it("shows an item the recipes count in oz in lb, every amount", async () => {
    listOf({ ...item("sauce", "oz"), layers: [{ label: "Loose (lb)", qty: 1, of: "lb", per: 16 }] })
    const trim = { factor: 0.8, measuredAt: MEASURED, spread: null, note: null }
    onHollywood({ sauce: flowOf({ start: 160, cameIn: 320, end: 96, sold: 256, trim, logged: [{ reason: "DROPPED", qty: 16 }, { reason: "SUPPLIER_RETURN", qty: 8 }], cost: 0.25 }, { dish: "Side of sauce", per: 2.5, n: 8 }) })
    const r = (await loadMissingBoard(ACCOUNT))!.stores.find((s) => s.id === HW)!.pair!.rows[0]
    // 160 + 320 − 256 − 64 trim − 16 − 8 = 136 oz should be there, 96 oz found: 40 oz short at $0.25 an oz.
    expect(r).toMatchObject({ unit: "lb", start: 10, cameIn: 20, sold: 16, trim: { state: "measured", qty: 4 }, thrownOut: 1, otherLogged: 0.5, expected: 8.5, found: 6, dollars: 10 })
    expect(r.enough).toEqual({ dish: "Side of sauce", per: 2.5 / 16, n: 8 })
  })
})

describe("waste", () => {
  const logged = (id: string, storeId: string, reason: string, at: string, cost: number | null) => ({
    id, storeId, qty: 2, reason, note: null, occurredAt: new Date(at), canonicalIngredient: { name: "fries", recipeUnit: "lb", costPerRecipeUnit: cost },
  })

  it("with nothing ever logged says so, and reads no sales", async () => {
    const board = (await loadWasteBoard(ACCOUNT, NOW))!
    expect(board.ever).toBe(false)
    expect(board.list).toEqual([])
    expect(board.days).toEqual(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"])
    expect(board.stores.map((s) => s.sales)).toEqual([null, null, null])
    expect(board.items.map((i) => i.ingredientId)).toEqual(["a", "b", "c"])
    expect(prisma.otterDailySummary.findMany).not.toHaveBeenCalled()
  })

  it("lists what was thrown out at every store, theft kept out, with each store's sales for the share", async () => {
    const recent = new Date(Date.now() - 3_600_000).toISOString()
    asMock(prisma.inventoryAdjustment.findFirst).mockResolvedValue({ id: "w1" })
    asMock(prisma.inventoryAdjustment.findMany).mockResolvedValue([
      logged("w1", HW, "DROPPED", recent, 1.5),
      logged("w2", HW, "THEFT", recent, 1.5),
      logged("w3", GL, "EXPIRY", recent, null),
    ])
    asMock(prisma.otterDailySummary.findMany).mockResolvedValue([
      { storeId: HW, platform: "css-pos", fpGrossSales: 900, tpGrossSales: 0, fpDiscounts: -100, tpDiscounts: 0, fpServiceCharges: 0, tpServiceCharges: 0, tpRefundsAdjustments: 0, fpTaxCollected: 80, tpTaxCollected: 0 },
    ])
    const board = (await loadWasteBoard(ACCOUNT))!
    expect(board.ever).toBe(true)
    expect(board.list.map((e) => [e.id, e.storeId, e.reasonId, e.dollars]).sort()).toEqual([["w1", HW, "DROPPED", 3], ["w3", GL, "EXPIRY", null]])
    expect(board.stores.find((s) => s.id === HW)!.sales).toBe(800)
    expect(board.stores.find((s) => s.id === GL)!.sales).toBeNull()
  })
})

describe("tenancy", () => {
  it("every read carries the account, and nothing is asked for one store at a time by its id alone", async () => {
    asMock(prisma.inventoryAdjustment.findMany).mockResolvedValue([{
      id: "w1", storeId: HW, qty: 1, reason: "DROPPED", note: null, occurredAt: new Date(), canonicalIngredient: { name: "fries", recipeUnit: "lb", costPerRecipeUnit: 1 },
    }])
    await loadWeekBoard(ACCOUNT, NOW)
    await loadWasteBoard(ACCOUNT)
    expect(asMock(prisma.store.findMany).mock.calls.every(([a]) => a.where.accountId === ACCOUNT)).toBe(true)
    expect(asMock(prisma.countItem.findMany).mock.calls.every(([a]) => a.where.accountId === ACCOUNT && a.where.canonicalIngredient.accountId === ACCOUNT)).toBe(true)
    for (const model of [prisma.stockCount.findMany, prisma.inventoryAdjustment.findMany, prisma.inventoryAdjustment.findFirst, prisma.otterDailySummary.findMany]) {
      const calls = asMock(model).mock.calls
      expect(calls.length).toBeGreaterThan(0)
      expect(calls.every(([a]) => a.where.store.accountId === ACCOUNT)).toBe(true)
    }
  })

  it("an account with no stores gets no board, not another account's", async () => {
    stores = []
    const all = await Promise.all([loadWeekBoard("acc_none", NOW), loadOrderBoard("acc_none"), loadMissingBoard("acc_none"), loadWasteBoard("acc_none")])
    expect(all).toEqual([null, null, null, null])
    expect(draft.loadStoreDraft).not.toHaveBeenCalled()
    expect(pair.latestTwoCounts).not.toHaveBeenCalled()
    expect(flow.loadItemFlows).not.toHaveBeenCalled()
  })
})
