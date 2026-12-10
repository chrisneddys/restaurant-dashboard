import { normalizeVendorName } from "@/lib/vendor-normalize"
// Inventory home adapter — what the home list and its five screens load.
//
// 1. This week: a store's inventory is finished, entered and not sent, or not
//    started, with how many of the list's items it holds and the one before.
// 2. Each board is every store at once, built from the loaders the old tabs
//    used, so a picked store is a slice and never a second load.
// 3. Waste: "ever" is its own question; sales are not read with nothing logged.
// 4. Tenancy: every read carries the account. No stores is an empty section.

import { describe, it, expect, vi, beforeEach } from "vitest"
import { gapCantTell } from "@/lib/counter/gap-picture"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    countItem: { findMany: vi.fn() },
    stockCount: { findMany: vi.fn() },
    inventoryAdjustment: { findMany: vi.fn(), findFirst: vi.fn() },
    otterDailySummary: { findMany: vi.fn() },
  },
}))
const draft = vi.hoisted(() => ({ loadStoreDraft: vi.fn() }))
vi.mock("@/lib/counter/adapters/draft-orders", () => draft)
const pair = vi.hoisted(() => ({ loadLatestPair: vi.fn() }))
vi.mock("@/lib/counter/adapters/count", async (actual) => ({ ...(await actual<typeof import("@/lib/counter/adapters/count")>()), loadLatestPair: pair.loadLatestPair }))
vi.mock("@/lib/counter/adapters/bought-vs-sold", () => ({ loadBoughtVsSold: vi.fn(async () => null), viewOf: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { plainName } from "@/lib/counter/plain-names"
import {
  getInventoryHomeSectionPromises, loadMissingBoard, loadOrderBoard, loadWasteBoard, loadWeekBoard,
} from "@/lib/counter/adapters/inventory-home"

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
  asMock(prisma.stockCount.findMany).mockImplementation(async (args: { where: { status: string } }) => (args.where.status === "IN_PROGRESS" ? open : finished))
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
    expect(board).toMatchObject({ list: 3, today: "2026-12-07", todaySay: "Mon 7 Dec", weekday: 0 })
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

})

describe("not accounted for", () => {
  it("gives a store a figure only from two inventories, short and more-than-expected apart", async () => {
    open = [{ storeId: GL, startedAt: new Date("2026-12-07T03:00:00Z"), lines: lines("a") }]
    const r = (id: string, should: number, counted: number, dollars: number | null, used = 5) => ({ ingredientId: id, name: id, rawName: id, unit: "each", should, counted, missingDollars: dollars, used, untold: gapCantTell({ should }) })
    pair.loadLatestPair.mockImplementation(async (_account: string, storeId: string) => (storeId === HW
      ? { fromAt: "2026-11-27T22:39:00.000Z", toAt: "2026-12-07T17:41:00.000Z", missingDollars: 30, extraDollars: 12, thrownEntries: 1, rows: [r("a", 10, 4, 30), r("b", 4, 10, -12), r("c", 3, 3, null, 0)] }
      : null))
    const board = (await loadMissingBoard(ACCOUNT))!
    expect(pair.loadLatestPair.mock.calls).toEqual([[ACCOUNT, GL], [ACCOUNT, HW], [ACCOUNT, VN]])
    expect(board.list).toBe(3)
    expect(board.stores.map((s) => [s.name, s.open, s.pair === null])).toEqual([["Glendale", true, true], ["Hollywood", false, false], ["Van Nuys", false, true]])
    expect(board.stores[1].pair).toMatchObject({ shortDollars: 30, shortItems: 1, extraDollars: 12, compared: 3, leftOut: 0, wasteEntries: 1 })
    expect(board.stores[1].pair!.rows.map((x) => [x.expected, x.found, x.dollars, x.linked, x.untold])).toEqual([[10, 4, 30, true, false], [4, 10, -12, true, false], [3, 3, null, false, false]])
  })

  it("leaves a row whose expected amount is below zero out of both figures", async () => {
    const r = (id: string, should: number, counted: number, dollars: number | null) => ({ ingredientId: id, name: id, rawName: id, unit: "each", should, counted, missingDollars: dollars, used: 5, untold: gapCantTell({ should }) })
    pair.loadLatestPair.mockImplementation(async (_account: string, storeId: string) => (storeId === HW
      ? { fromAt: "2026-11-27T22:39:00.000Z", toAt: "2026-12-07T17:41:00.000Z", missingDollars: 30, extraDollars: 512, thrownEntries: 0, rows: [r("a", 10, 4, 30), r("b", 4, 10, -12), r("c", -1303, 900, -500)] }
      : null))
    const p = (await loadMissingBoard(ACCOUNT))!.stores[1].pair!
    expect(p).toMatchObject({ shortDollars: 30, extraDollars: 12, compared: 2, leftOut: 1 })
    expect(p.rows[2].untold).toBe(true)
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

  it("an account with no stores gets empty sections, not another account's", async () => {
    stores = []
    const sections = getInventoryHomeSectionPromises({ accountId: "acc_none" })
    const all = await Promise.all(Object.values(sections))
    expect(all.map((s) => s.status)).toEqual(["empty", "empty", "empty", "empty", "empty"])
    expect(draft.loadStoreDraft).not.toHaveBeenCalled()
    expect(pair.loadLatestPair).not.toHaveBeenCalled()
  })
})
