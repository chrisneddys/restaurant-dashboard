// The gap between two counts — the Report tab's "missing" and the Inventory
// overview's "Went missing".
//
// 1. Its figures are the item flow's (`loadItemFlows`), the ones Inventory
//    shows. What the flow cannot tell (a box with no size, a bill that won't
//    convert) is left out of the comparison, never read as counted 0.
// 2. When nothing could be compared, or nothing compared has a price, the
//    figure is an unknown (null), never $0.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    store: { findMany: vi.fn() },
    stockCount: { findMany: vi.fn() },
    countItem: { findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
    stockCountLine: { findMany: vi.fn() },
    canonicalIngredient: { findMany: vi.fn() },
    inventoryAdjustment: { findMany: vi.fn() },
  },
}))
vi.mock("@/lib/counter/adapters/item-flow", () => ({ loadItemFlows: vi.fn() }))

import { prisma } from "@/lib/prisma"
import { loadItemFlows } from "@/lib/counter/adapters/item-flow"
import { getCountReportSectionPromises, loadLatestGap } from "@/lib/counter/adapters/count"
import { hasData } from "@/lib/counter/section-data"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

const PREV = new Date("2026-10-20T15:00:00Z")
const CUR = new Date("2026-10-27T15:00:00Z")

/** An item's flow between the two counts, as `loadItemFlows` gives it. */
const flow = (over: object) => ({
  start: 0, cameIn: 0, end: 0, sold: 0, trim: { state: "not_measured" }, movedIn: 0, movedOut: 0, short: 0, shortDollars: 0, rough: false, ...over,
})
let flows: Record<string, ReturnType<typeof flow>> = {}
let buns = { cost: 0.5 as number | null }

beforeEach(() => {
  vi.clearAllMocks()
  buns = { cost: 0.5 }
  flows = {
    // Beef was counted as 1 case (80 lb) + 2 trays with no size: the flow has no end for it.
    ci_beef: flow({ start: 100, sold: 8, end: null, short: null, shortDollars: null }),
    // buns: should have 50, counted 40 → 10 short.
    ci_buns: flow({ start: 50, end: 40, short: 10, shortDollars: 5 }),
  }
  asMock(prisma.store.findMany).mockResolvedValue([{ id: "store_a", name: "Hollywood", isActive: true }])
  asMock(prisma.stockCount.findMany).mockResolvedValue([
    { id: "sc_cur", countedAt: CUR },
    { id: "sc_prev", countedAt: PREV },
  ])
  asMock(prisma.countItem.findMany).mockImplementation(async () => [
    { id: "i1", area: "walk_in", layers: [], canonicalIngredientId: "ci_beef", canonicalIngredient: { name: "beef", recipeUnit: "lb", costPerRecipeUnit: 5 } },
    { id: "i2", area: "dry", layers: [], canonicalIngredientId: "ci_buns", canonicalIngredient: { name: "buns", recipeUnit: "each", costPerRecipeUnit: buns.cost } },
  ])
  asMock(loadItemFlows).mockImplementation(async () => new Map(Object.entries(flows)))
  asMock(prisma.invoiceLineItem.findMany).mockResolvedValue([])
  const at = new Date("2026-10-24T12:00:00Z")
  asMock(prisma.inventoryAdjustment.findMany).mockResolvedValue([
    { canonicalIngredientId: "ci_beef", reason: "DROPPED", qty: 2, occurredAt: at, canonicalIngredient: { costPerRecipeUnit: 5 } },
  ])
})

async function report() {
  const s = await getCountReportSectionPromises({ accountId: "acct_ours" }).report
  if (!hasData(s) || s.data === null) throw new Error("report did not load")
  return s.data
}

describe("the gap between two counts", () => {
  it("leaves out an item whose line on this count has a box with no size", async () => {
    const d = await report()
    // Before: beef read as counted 80 against 90 → 10 lb, $50 "missing" that is sitting in two trays.
    expect(d.rows.map((r) => r.name)).toEqual(["Buns"])
    expect(d.missingDollars).toBe(5) // 10 buns × $0.50, and nothing for beef
    // Beef's waste entry is still reported, apart from the rows.
    expect(d.wasteEntries).toBe(0)
    expect(d.offReportEntries).toBe(1)
    expect(d.offReportDollars).toBe(10)
  })

  it("does not read that item as counted at zero either", async () => {
    const d = await report()
    expect(d.rows.find((r) => r.name === "Beef")).toBeUndefined()
    // A zero would have been 90 lb × $5 = $450 missing.
    expect(d.missingDollars).toBeLessThan(50)
  })

  it("asks the flow for this account's two counts, cut where Inventory cuts them", async () => {
    await report()
    expect(asMock(loadItemFlows).mock.calls[0][0]).toMatchObject({
      accountId: "acct_ours", storeId: "store_a", from: { countId: "sc_prev", at: PREV }, to: { countId: "sc_cur", at: CUR },
    })
    expect(asMock(prisma.inventoryAdjustment.findMany).mock.calls[0][0].where).toMatchObject({ store: { accountId: "acct_ours" }, occurredAt: { gte: PREV, lt: CUR } })
  })

  it("compares an item whose line is whole", async () => {
    flows.ci_beef = flow({ start: 100, sold: 8, end: 80, short: 10, shortDollars: 50 })
    const d = await report()
    expect(d.rows.map((r) => r.name).sort()).toEqual(["Beef", "Buns"])
    expect(d.missingDollars).toBe(55) // 10 lb beef × $5 + 10 buns × $0.50
  })

  it("leaves out an item whose deliveries can't be told, instead of calling it over", async () => {
    flows.ci_beef = flow({ start: 100, cameIn: null, end: 80, short: null, shortDollars: null })
    expect((await report()).rows.map((r) => r.name)).toEqual(["Buns"])
  })
})

describe("Went missing on the Inventory overview", () => {
  it("is the Report tab's figure and says what it covers", async () => {
    expect(await loadLatestGap("acct_ours", "store_a")).toEqual({ from: "Tue Oct 20", to: "Tue Oct 27", items: 1, missingDollars: 5, unpriced: 0 })
  })

  it("is an unknown, not $0, when no compared item has a price", async () => {
    buns.cost = null
    flows.ci_buns = flow({ start: 50, end: 40, short: 10, shortDollars: null })
    expect(await loadLatestGap("acct_ours", "store_a")).toMatchObject({ items: 1, unpriced: 1, missingDollars: null })
  })

  it("is an unknown, not $0, when nothing was counted both times", async () => {
    delete flows.ci_buns // only the line with a box that has no size
    expect(await loadLatestGap("acct_ours", "store_a")).toMatchObject({ items: 0, unpriced: 0, missingDollars: null })
  })

  it("is null until the store has two finished counts", async () => {
    asMock(prisma.stockCount.findMany).mockResolvedValue([{ id: "sc_cur", countedAt: CUR }])
    expect(await loadLatestGap("acct_ours", "store_a")).toBeNull()
  })

  it("is a real $0.00 when items were compared, priced, and nothing is short", async () => {
    flows.ci_buns = flow({ start: 50, end: 50 })
    expect(await loadLatestGap("acct_ours", "store_a")).toMatchObject({ items: 1, missingDollars: 0 })
  })
})
