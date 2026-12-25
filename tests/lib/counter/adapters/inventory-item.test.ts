// Inventory one-item adapter — everything the other tabs say about one line
// of the count list, on one page.
//
// 1. It works nothing out: the lines are the Shelf tab's, the gap row is Not
//    accounted for's (each item's flow between the store's last two
//    inventories), the ordering facts are the Report's "How often you order".
// 2. The same item at every store is drawn in one unit, from the saved count:
//    a store that never counted it, or counted it with a box that has no
//    size, has no amount (never 0), and is left out of the total.
// 3. An id that is not on this account's count list shows nothing.
// 4. Tenancy: every read carries the account.

import { describe, it, expect, vi, beforeEach } from "vitest"

type Where = Record<string, unknown>
type Call = { model: string; method: string; args: { where?: Where; take?: number } }

const h = vi.hoisted(() => {
  const calls: Call[] = []
  const answers = new Map<string, (args: Call["args"]) => unknown>()
  const model = (name: string) =>
    new Proxy({}, {
      get: (_t, method: string) => async (args: Call["args"]) => {
        calls.push({ model: name, method, args })
        const answer = answers.get(`${name}.${method}`)
        if (answer) return answer(args)
        return method === "findMany" ? [] : method === "count" ? 0 : null
      },
    })
  const prisma = new Proxy({}, { get: (_t, name: string) => model(name) })
  return { calls, answers, prisma, loadStoreDraft: vi.fn(), loadCtx: vi.fn(), running: vi.fn(), loadItemFlows: vi.fn() }
})

vi.mock("@/lib/prisma", () => ({ prisma: h.prisma }))
vi.mock("@/lib/counter/adapters/draft-orders", () => ({ STALE_COUNT_DAYS: 7, loadStoreDraft: h.loadStoreDraft }))
vi.mock("@/lib/counter/adapters/item-flow", () => ({ loadItemFlows: h.loadItemFlows }))
vi.mock("@/lib/inventory/store-inventory-context", () => ({
  loadStoreInventoryContext: h.loadCtx,
  runningOnHandFromContext: h.running,
  // Not accounted for hands the flow the store's rows; the flow is mocked here.
  loadStoreRows: vi.fn(async () => ({ mappings: [], countLines: [], deliveryLines: [], adjustments: [] })),
}))

const over = vi.hoisted(() => ({ by: new Map<string, Array<{ id: string; name: string }>>() }))
vi.mock("@/lib/counter/adapters/inventory-plain", () => ({ loadOverOrdered: async () => over.by }))

import { getInventoryItemSectionPromises, type ItemView } from "@/lib/counter/adapters/inventory-item"
import type { StockRow, StoreDraft } from "@/lib/counter/adapters/draft-orders"
import { DEFAULT_COVER_DAYS } from "@/lib/counter/draft-orders"
import { ALL_STORES } from "@/lib/counter/shelf-state"
import { itemFlow, onHand, THROWN_OUT_REASONS, type ItemFlowInput, type LoggedEntry } from "@/lib/counter/item-flow"
import type { LoadedItemFlow } from "@/lib/counter/adapters/item-flow"

const CASES = [{ label: "Cases", qty: 30, of: "lb", quarters: false, per: 30 }]
const TRAYS_UNSIZED = { label: "Trays", qty: 0, of: "", quarters: false, unsized: true, per: 0 }

const LAST = new Date("2026-11-08T20:00:00Z")
const OLDER = new Date("2026-11-03T20:00:00Z")

type LineRow = {
  id: string
  storeId: string
  countId: string
  canonicalIngredientId: string
  qtyInRecipeUnit: number
  nativeUnit: string | null
  breakdown: unknown
  stockCount: { countedAt: Date; storeId: string }
}
let lines: LineRow[] = []
let counts: Record<string, Array<{ id: string; countedAt: Date }>> = {}
/** Each item's flow between the store's last two counts, by `${storeId}:${ingredientId}`. */
let flows: Record<string, Partial<ItemFlowInput>> = {}

/** A loaded flow, worked out by the one function that owns short, as `loadItemFlows` does. */
function flowOf(over: Partial<ItemFlowInput>): LoadedItemFlow {
  const i: ItemFlowInput = { start: 0, cameIn: 0, end: 0, sold: 0, trim: { factor: 1, measuredAt: null, spread: null, note: null }, logged: [], cost: 1.5, ...over }
  return {
    ...itemFlow(i), start: i.start, cameIn: i.cameIn, rough: false, end: i.end, onHandNow: onHand(i), enough: null,
    spread: i.trim.spread, trimNote: i.trim.note, thrownEntries: i.logged.filter((e: LoggedEntry) => THROWN_OUT_REASONS.has(e.reason)).length,
  }
}

function line(id: string, storeId: string, ing: string, at: Date, qty: number, breakdown: unknown, nativeUnit: string | null = "lb"): LineRow {
  return { id, storeId, countId: `${storeId}_${at === LAST ? "cur" : "prev"}`, canonicalIngredientId: ing, qtyInRecipeUnit: qty, nativeUnit, breakdown, stockCount: { countedAt: at, storeId } }
}

const emptyDraft = (over: Partial<StoreDraft> = {}): StoreDraft => ({
  vendors: [], covered: 0, notCounted: [], notCountedIds: [], belowZero: [], outRows: [], stock: [], reads: new Map(), skip: false, countsBefore: null, ...over,
})

function stockRow(id: string, over: Partial<StockRow> = {}): StockRow {
  return { id, name: id, onHand: "", perDay: "12 lb", daysLeft: 6, orderAt: 3, runsOut: "Runs out Sat Nov 14", status: "ok", statusText: "", counted: "", stale: false, ...over }
}

beforeEach(() => {
  h.calls.length = 0
  h.answers.clear()
  h.loadStoreDraft.mockReset()
  h.loadCtx.mockReset()
  h.running.mockReset()
  h.loadItemFlows.mockReset()

  h.answers.set("store.findMany", () => [
    { id: "store_a", name: "Glendale", isActive: true },
    { id: "store_b", name: "Hollywood", isActive: true },
    { id: "store_c", name: "Van Nuys", isActive: true },
  ])
  // Fries sits on two shelves; beef has a tray nobody has sized; syrup has no unit to be counted in.
  h.answers.set("countItem.findMany", () => [
    { id: "stop_fries", area: "frozen", layers: CASES, canonicalIngredientId: "fries", canonicalIngredient: { name: "FRIES 3/8 STRAIGHT CUT", recipeUnit: "lb", costPerRecipeUnit: 1.5 } },
    { id: "stop_fries_2", area: "fridge", layers: CASES, canonicalIngredientId: "fries", canonicalIngredient: { name: "FRIES 3/8 STRAIGHT CUT", recipeUnit: "lb", costPerRecipeUnit: 1.5 } },
    { id: "stop_beef", area: "fridge", layers: [...CASES, TRAYS_UNSIZED], canonicalIngredientId: "beef", canonicalIngredient: { name: "Beef", recipeUnit: "lb", costPerRecipeUnit: 5 } },
    { id: "stop_syrup", area: "dry", layers: [], canonicalIngredientId: "syrup", canonicalIngredient: { name: "Syrup", recipeUnit: null, costPerRecipeUnit: null } },
  ])
  lines = [
    line("a_fries", "store_a", "fries", LAST, 90, { stop_fries: [2], stop_fries_2: [1] }),
    line("a_fries_old", "store_a", "fries", OLDER, 150, { stop_fries: [4], stop_fries_2: [1] }),
    // One case and two trays with no size: the saved 30 lb is only part of the shelf.
    line("a_beef", "store_a", "beef", LAST, 30, { stop_beef: [1, 2] }, "partial"),
    line("b_fries", "store_b", "fries", LAST, 60, { stop_fries: [2], stop_fries_2: [0] }),
    // Van Nuys has never counted fries.
    line("c_beef", "store_c", "beef", LAST, 60, { stop_beef: [2, 0] }),
  ]
  counts = {
    store_a: [{ id: "store_a_cur", countedAt: LAST }, { id: "store_a_prev", countedAt: OLDER }],
    store_b: [{ id: "store_b_cur", countedAt: LAST }],
    store_c: [{ id: "store_c_cur", countedAt: LAST }],
  }
  // Fries at Glendale: 150 lb at the first count, 40 came in, 90 sold, 90 found: 10 lb short.
  // Beef was counted there with a box of no size, so it has no end to compare.
  flows = { "store_a:fries": { start: 150, cameIn: 40, sold: 90, end: 90 }, "store_a:beef": { start: 60, cameIn: 0, sold: 10, end: null } }

  h.answers.set("stockCountLine.findMany", (args) => {
    const w = args.where ?? {}
    const sorted = [...lines].sort((a, b) => b.stockCount.countedAt.getTime() - a.stockCount.countedAt.getTime())
    // The gap's read: one count's whole lines.
    if (typeof w.stockCountId === "string") return sorted.filter((l) => l.countId === w.stockCountId && (!w.OR || l.nativeUnit !== "partial"))
    const ids = (w.id as { in?: string[] } | undefined)?.in
    if (ids) return sorted.filter((l) => ids.includes(l.id))
    // The shelf's scan: every store asked, in one read.
    const storeId = (w.stockCount as { storeId?: string | { in: string[] } } | undefined)?.storeId
    const asked = typeof storeId === "string" ? [storeId] : (storeId?.in ?? [])
    return sorted.filter((l) => asked.includes(l.storeId))
  })
  h.answers.set("stockCount.findMany", (args) => (counts[args.where?.storeId as string] ?? []).slice(0, args.take ?? 99))
  h.answers.set("canonicalIngredient.findMany", (args) => {
    const countId = (args.where?.stockCountLines as { some: { stockCountId: string } }).some.stockCountId
    const on = new Set(lines.filter((l) => l.countId === countId).map((l) => l.canonicalIngredientId))
    return [
      { id: "fries", name: "FRIES 3/8 STRAIGHT CUT", recipeUnit: "lb", costPerRecipeUnit: 1.5 },
      { id: "beef", name: "Beef", recipeUnit: "lb", costPerRecipeUnit: 5 },
    ].filter((i) => on.has(i.id))
  })
  const invoiced = (day: string, quantity: number) => ({
    canonicalIngredientId: "fries", quantity, unit: "CS", extendedPrice: quantity * 40,
    canonicalIngredient: { name: "FRIES 3/8 STRAIGHT CUT" },
    invoice: { invoiceDate: new Date(`${day}T12:00:00Z`), vendorName: "Sysco" },
  })
  h.answers.set("invoiceLineItem.findMany", (args) =>
    (args.where?.invoice as { storeId: string }).storeId === "store_a" ? [invoiced("2026-10-27", 4), invoiced("2026-11-03", 4), invoiced("2026-11-10", 6)] : [],
  )

  h.loadStoreDraft.mockImplementation(async (_acct: string, storeId: string) =>
    storeId === "store_a"
      ? emptyDraft({ stock: [stockRow("fries")], reads: new Map([["fries", { onHand: 72, countedAt: LAST, vendor: "Sysco", perDay: null }], ["beef", { onHand: null, countedAt: null, vendor: null, perDay: null }]]) })
      : emptyDraft({ reads: new Map([["fries", { onHand: 60, countedAt: LAST, vendor: null, perDay: null }]]) }),
  )
  h.loadCtx.mockImplementation(async (o: { storeId: string }) => ({ storeId: o.storeId }))
  h.running.mockImplementation(() => ({ baseAt: null, baseQty: 0, deliveriesQty: 0, depletionQty: 0, adjustmentsQty: 0, onHand: 0, partial: false }))
  h.loadItemFlows.mockImplementation(async (o: { storeId: string }) =>
    new Map(Object.entries(flows).filter(([k]) => k.startsWith(`${o.storeId}:`)).map(([k, f]) => [k.split(":")[1], flowOf(f)])),
  )
})

async function item(ingredientId: string, storeId?: string): Promise<ItemView> {
  const s = await getInventoryItemSectionPromises({ accountId: "acct_ours", ingredientId, storeId }).item
  if (s.status !== "ready" || !s.data) throw new Error("item did not load")
  return s.data
}

describe("one item at every store", () => {
  it("draws each store's saved count in the item's unit, and what was typed there", async () => {
    const d = await item("fries")
    expect(d.view).toBe(ALL_STORES)
    expect(d.one).toBeNull()
    expect(d.item).toMatchObject({ id: "fries", unit: "lb", fullName: "FRIES 3/8 STRAIGHT CUT", areas: "Frozen · Refrigeration" })
    expect(d.byStore.map((b) => [b.name, b.qty, b.amount, b.typed, b.day, b.why])).toEqual([
      ["Glendale", 90, "90 lb", "2 cases; 1 case", "Sun Nov 8", null],
      ["Hollywood", 60, "60 lb", "2 cases; 0 cases", "Sun Nov 8", null],
      ["Van Nuys", null, null, null, null, "not_counted"],
    ])
  })

  it("adds up only the stores with a whole count, and says how many that is", async () => {
    const d = await item("fries")
    expect(d.across).toEqual({ amount: "150 lb", stores: 2 })
    expect(d.byStore.reduce((t, b) => t + (b.qty ?? 0), 0)).toBe(150)
  })

  it("has no amount, never a part of one, where a box has no size", async () => {
    const d = await item("beef")
    expect(d.byStore.map((b) => [b.name, b.qty, b.why])).toEqual([
      ["Glendale", null, "no_size"],
      ["Hollywood", null, "not_counted"],
      ["Van Nuys", 60, null],
    ])
    // Glendale's 30 lb is one case of a shelf that also holds two unsized trays: it is not in the total.
    expect(d.across).toEqual({ amount: "60 lb", stores: 1 })
    expect(d.byStore[0]).toMatchObject({ amount: null, typed: "1 case + 2 trays", day: "Sun Nov 8" })
  })

  it("has no total when no store has a whole count", async () => {
    lines = lines.filter((l) => l.id !== "c_beef")
    expect((await item("beef")).across).toBeNull()
  })
})

describe("one item at one store", () => {
  it("shows the Shelf tab's own lines, the saved amount and what it is worth", async () => {
    const d = await item("fries", "store_a")
    expect(d.one).toMatchObject({ store: { id: "store_a", name: "Glendale" }, counted: "Sun Nov 8", amount: "90 lb", worth: 135 })
    expect(d.one?.lines.map((l) => l.last)).toEqual([
      { day: "Tue Nov 3", typed: "4 cases" },
      { day: "Tue Nov 3", typed: "1 case" },
    ])
  })

  it("says how fast it goes only when the draft order has a use rate for it", async () => {
    expect((await item("fries", "store_a")).one?.perDay).toBe("12 lb")
    // Hollywood's draft has no stock row for fries: nothing on the menu uses it there.
    expect((await item("fries", "store_b")).one?.perDay).toBeNull()
  })

  it("names each box and what it holds, once", async () => {
    expect((await item("fries", "store_a")).one?.sizes).toEqual(["Cases: 30 lb"])
    expect((await item("beef", "store_a")).one?.sizes).toEqual(["Cases: 30 lb", "Trays: no size yet"])
  })

  it("shows Not accounted for's own row since the last count, and its verdict", async () => {
    const d = await item("fries", "store_a")
    expect(d.one?.gapWhy).toBeNull()
    expect(d.one?.gap).toMatchObject({ from: "Tue Nov 3", to: "Sun Nov 8", verdict: "short" })
    // The flow between the store's last two counts, read once for this store.
    expect(h.loadItemFlows.mock.calls).toEqual([[{ accountId: "acct_ours", storeId: "store_a", from: { countId: "store_a_prev", at: OLDER }, to: { countId: "store_a_cur", at: LAST }, known: expect.any(Promise) }]])
    // 150 + 40 − 90 sold = 100 should be there, 90 found: 10 lb at $1.50.
    expect(d.one?.gap?.row).toMatchObject({ ingredientId: "fries", unit: "lb", start: 150, cameIn: 40, sold: 90, expected: 100, found: 90, dollars: 15, untold: false, trim: { state: "not_measured" } })
  })

  it("says matches when the count is within 5% of what should be there", async () => {
    flows["store_a:fries"] = { start: 150, cameIn: 40, sold: 98, end: 90 }
    expect((await item("fries", "store_a")).one?.gap?.verdict).toBe("match")
    flows["store_a:fries"] = { start: 150, cameIn: 40, sold: 130, end: 90 }
    expect((await item("fries", "store_a")).one?.gap?.verdict).toBe("extra")
  })

  it("has no verdict when the sum can't be done, and says nothing it doesn't know", async () => {
    flows["store_a:fries"] = { start: 150, cameIn: 40, sold: null, end: 90 }
    const g = (await item("fries", "store_a")).one?.gap
    expect(g).toMatchObject({ verdict: null, row: { untold: true, expected: null, dollars: null, found: 90 } })
  })

  it("says why there is no comparison: one count, or not counted both times", async () => {
    expect((await item("fries", "store_b")).one).toMatchObject({ gap: null, gapWhy: "one_count" })
    // Beef at Glendale: two counts, but its line has a box with no size, so it is on no row.
    expect((await item("beef", "store_a")).one).toMatchObject({ gap: null, gapWhy: "not_compared" })
  })

  it("is not valued, and has no days left, while a box has no size", async () => {
    const d = await item("beef", "store_a")
    expect(d.one).toMatchObject({ amount: null, worth: null, perDay: null, counted: "Sun Nov 8" })
    expect(d.one?.lines[0]).toMatchObject({ state: "cant_tell", dollars: null, notValuedWhy: "size" })
  })

  it("is not counted, with nothing made up, at a store that never counted it", async () => {
    const d = await item("fries", "store_c")
    expect(d.one).toMatchObject({ counted: null, amount: null, worth: null, perDay: null, ordering: null })
    expect(d.one?.lines.map((l) => l.state)).toEqual(["not_counted", "not_counted"])
  })

  it("says a store is skipping this week's count, not that it never counted the item", async () => {
    // Hollywood's only count of fries is this week's, and Skip this week's count is on there.
    h.loadStoreDraft.mockImplementation(async (_acct: string, storeId: string) =>
      storeId === "store_b" ? emptyDraft({ skip: true, countsBefore: new Date("2026-11-05T00:00:00Z") }) : emptyDraft(),
    )
    const d = await item("fries", "store_b")
    expect(d.byStore.map((b) => [b.name, b.why, b.skip])).toEqual([
      ["Glendale", null, false],
      ["Hollywood", "not_counted", true],
      ["Van Nuys", "not_counted", false],
    ])
    expect(d.one).toMatchObject({ skip: true, counted: null, amount: null })
    // The shelf's own words for it.
    expect(d.one?.lines[0].note).toBe("Not on an inventory from before the last 7 days")
    expect((await item("fries", "store_a")).one?.skip).toBe(false)
  })

  it("carries what was thrown out and what else was logged, apart, for the working", async () => {
    const logged: LoggedEntry[] = [{ reason: "DROPPED", qty: 2 }, { reason: "DAMAGE", qty: 1 }, { reason: "OTHER", qty: 1 }, { reason: "THEFT", qty: 5 }]
    flows["store_a:fries"] = { start: 150, cameIn: 40, sold: 90, end: 90, logged }
    const row = (await item("fries", "store_a")).one?.gap?.row
    // 150 + 40 − 90 − 3 thrown out − 6 other = 91 should be there.
    expect(row).toMatchObject({ thrownOut: 3, otherLogged: 6, expected: 91, found: 90 })
  })

  it("reads how it is ordered from the store's invoices", async () => {
    const d = await item("fries", "store_a")
    expect(d.one?.ordering).toMatchObject({ ingredientId: "fries", vendor: "Sysco", orders: 3, usually: "Tue", amount: "4 CS", every: "7 days" })
    expect((await item("fries", "store_b")).one?.ordering).toBeNull()
  })
})

describe("whose item it is", () => {
  it("shows nothing for an id that is not on this account's count list", async () => {
    const d = await item("someone_elses")
    expect(d).toMatchObject({ item: null, one: null, byStore: [], across: null })
    // Nor for one with no unit to be counted in.
    expect((await item("syrup", "store_a")).item).toBeNull()
  })

  it("sends no query without the account on it", async () => {
    await item("fries", "store_a")
    expect(h.calls.length).toBeGreaterThan(0)
    const scoped = (c: Call) => {
      const w = c.args?.where ?? {}
      const via = (k: string) => (w[k] as { accountId?: string; store?: { accountId?: string } } | undefined)
      return w.accountId === "acct_ours" || via("store")?.accountId === "acct_ours" || via("stockCount")?.store?.accountId === "acct_ours" || via("invoice")?.accountId === "acct_ours"
    }
    expect(h.calls.filter((c) => !scoped(c)).map((c) => `${c.model}.${c.method}`)).toEqual([])
    for (const [acct, , cover] of h.loadStoreDraft.mock.calls) {
      expect(acct).toBe("acct_ours")
      expect(cover).toBe(DEFAULT_COVER_DAYS)
    }
    for (const [o] of h.loadCtx.mock.calls) expect(o.accountId).toBe("acct_ours")
    // The ordering read is this store's invoices for this one item.
    const inv = h.calls.find((c) => c.model === "invoiceLineItem")
    expect(inv?.args.where).toMatchObject({ canonicalIngredientId: { in: ["fries"] }, invoice: { accountId: "acct_ours", storeId: "store_a" } })
  })

  it("reads every store's shelf lines in one scan and one read of the lines, not two per store (docs/query-rules.md 2)", async () => {
    await item("fries")
    const reads = h.calls.filter((c) => c.model === "stockCountLine" && c.method === "findMany")
    // The scan and the latest lines; the gap's own one-count reads only open with a store.
    expect(reads).toHaveLength(2)
    const [scan, full] = reads
    expect(scan.args.where).toEqual({ stockCount: { storeId: { in: ["store_a", "store_b", "store_c"] }, store: { accountId: "acct_ours" }, status: "COMPLETED" } })
    expect(full.args.where).toMatchObject({ stockCount: { store: { accountId: "acct_ours" }, status: "COMPLETED" } })
    // Only each store's own latest and the one before it, every store at once.
    expect(((full.args.where as Where).id as { in: string[] }).in.sort()).toEqual(["a_beef", "a_fries", "a_fries_old", "b_fries", "c_beef"])
  })

  it("opens every store, never the one named, for a store that is not ours", async () => {
    const d = await item("fries", "store_theirs")
    expect(d.view).toBe(ALL_STORES)
    expect(d.one).toBeNull()
    expect(h.loadStoreDraft.mock.calls.map((c) => c[1]).sort()).toEqual(["store_a", "store_b", "store_c"])
  })

  it("is empty for an account with no store", async () => {
    h.answers.set("store.findMany", () => [])
    const s = await getInventoryItemSectionPromises({ accountId: "acct_ours", ingredientId: "fries" }).item
    expect(s.status).toBe("empty")
  })
})

describe("an item tagged Over-ordered", () => {
  it("is not on To order here either, and says why", async () => {
    over.by = new Map([["store_a", [{ id: "fries", name: "Fries" }]]])
    const one = (await item("fries", "store_a")).one
    over.by = new Map()
    expect(one?.order).toBeNull()
    expect(one?.lines.some((l) => l.state === "order_now" || l.state === "order_soon")).toBe(false)
  })
})
