// @vitest-environment jsdom
/**
 * An item whose expected amount works out below zero (more was used than the
 * app knows came in) is "can't tell" everywhere: the one-item page and the
 * Ask tool say what Not accounted for says, from the one rule in
 * `gap-picture.ts` (`gapCantTell` / `gapTotals`).
 *
 * Hollywood, Mon 30 Nov → Mon 7 Dec, as it was on 2026-12-07: 20 oz cups were
 * expected at −1,303 and 2,100 were found, which the old totals read as
 * $135.45 "more than the numbers say", and the Ask tool's "extra" was the
 * $1,468 that still had such items in it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, render } from "@testing-library/react"

const nav = vi.hoisted(() => ({ search: "", path: "/dashboard/count" }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => nav.path,
  useSearchParams: () => new URLSearchParams(nav.search),
}))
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
vi.mock("@/lib/inventory/store-inventory-context", () => ({
  loadStoreInventoryContext: vi.fn(),
  runningOnHandFromContext: vi.fn(),
}))
// The owner-scope check is its own test's; here the store is the account's.
vi.mock("@/lib/account-stores", () => ({ getAccountStores: async () => [{ id: "s_hw", name: "Hollywood", isActive: true }] }))
vi.mock("@/lib/chat/tools/_shared", () => ({ resolveStoreIds: async (_ctx: unknown, ids: string[]) => ids }))

import { prisma } from "@/lib/prisma"
import { runningOnHandFromContext } from "@/lib/inventory/store-inventory-context"
import { StoreBarStores } from "@/components/counter"
import { ready } from "@/lib/counter/section-data"
import { ItemClient } from "@/app/dashboard/(counter)/count/item/[id]/item-client"
import { getCountAndWaste } from "@/lib/chat/tools/count-waste"
import * as fx from "./fixtures/inventory-screens"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const stores = [{ id: "s_gl", name: "Glendale", stage: "trading" }, { id: "s_hw", name: "Hollywood", stage: "trading" }]
const arrived = Object.assign(Promise.resolve(stores), { status: "fulfilled", value: stores }) as never

afterEach(cleanup)

describe("the one-item page, for an item the app cannot do the sum for", () => {
  const draw = () => {
    nav.path = "/dashboard/count/item/i_cups"
    nav.search = "store=s_hw"
    render(<StoreBarStores stores={arrived}><ItemClient sections={{ item: ready(fx.item("untold")) }} /></StoreBarStores>)
    return (document.body.textContent ?? "").replace(/\s+/g, " ")
  }

  it("says can't tell, as Not accounted for does", () => {
    expect(draw()).toMatch(/can't tell: more was used than the app knows came in/i)
  })

  it("never shows the negative expected amount, nor a dollar figure or verdict built on it", () => {
    const t = draw()
    expect(t).not.toMatch(/−\s?1,303|-1,303/)
    expect(t).not.toContain("Should have")
    expect(t).not.toContain("Should be there")
    expect(t).not.toContain("more than the numbers say")
    expect(t).not.toContain("$135")
    expect(t).not.toMatch(/extra/i)
    // What it does know stays: what was found.
    expect(t).toContain("2,100 each")
  })

  it("gives no order-by day: that day comes from an assumed delivery time", () => {
    const t = draw()
    expect(t).not.toMatch(/Order by/)
    expect(t).not.toContain("Dec 10")
    expect(t).toContain("3 days left")
  })
})

describe("the Ask tool's figures for Hollywood", () => {
  const PREV = new Date("2026-11-30T15:00:00Z")
  const CUR = new Date("2026-12-07T15:00:00Z")
  // Three items, each counted both times. Prices per each / lb.
  const ings = [
    { id: "ci_buns", name: "buns", recipeUnit: "each", costPerRecipeUnit: 0.5 }, // 50 expected, 40 found: $5 short
    { id: "ci_sauce", name: "sauce", recipeUnit: "each", costPerRecipeUnit: 2 }, // 10 expected, 30 found: $40 more
    { id: "ci_cups", name: "cups 20 oz", recipeUnit: "each", costPerRecipeUnit: 0.0398 }, // −1,303 expected, 2,100 found
  ]
  const counted: Record<string, number> = { ci_buns: 40, ci_sauce: 30, ci_cups: 2100 }
  const onHand: Record<string, number> = { ci_buns: 50, ci_sauce: 10, ci_cups: -1303 }

  beforeEach(() => {
    vi.clearAllMocks()
    asMock(prisma.stockCount.findMany).mockResolvedValue([{ id: "sc_cur", countedAt: CUR }, { id: "sc_prev", countedAt: PREV }])
    asMock(prisma.countItem.findMany).mockResolvedValue([])
    asMock(prisma.invoiceLineItem.findMany).mockResolvedValue([])
    asMock(prisma.inventoryAdjustment.findMany).mockResolvedValue([])
    asMock(prisma.stockCountLine.findMany).mockResolvedValue(Object.entries(counted).map(([id, q]) => ({ canonicalIngredientId: id, qtyInRecipeUnit: q, nativeUnit: "each" })))
    asMock(prisma.canonicalIngredient.findMany).mockResolvedValue(ings)
    asMock(runningOnHandFromContext).mockImplementation((_c: unknown, ing: { id: string }) => ({
      baseAt: PREV, baseQty: 0, deliveriesQty: 0, depletionQty: 0, adjustmentsQty: 0, onHand: onHand[ing.id], partial: false,
    }))
  })

  async function ask() {
    const ctx = {
      accountId: "acct_ours",
      prisma: { store: { findMany: vi.fn(async () => [{ id: "s_hw", name: "Hollywood" }]) } },
      storeIds: ["s_hw"],
    }
    const out = await getCountAndWaste.execute({ storeIds: ["s_hw"] }, ctx as never)
    return out.stores[0].report!
  }

  it("leaves the cups out of both figures, as Not accounted for does", async () => {
    const r = await ask()
    expect(r.missingDollars).toBe(5)
    // The old totals put the cups' $135.45 in here: 175.45.
    expect(r.extraDollars).toBe(40)
    expect(r.itemsCompared).toBe(2)
    expect(r.itemsLeftOut).toBe(1)
  })

  it("lists the cups as can't tell, with no expected amount or dollars to quote", async () => {
    const cups = (await ask()).items.find((i) => /cup/i.test(i.name))!
    expect(cups).toMatchObject({ cantTell: true, shouldHave: null, missing: null, missingDollars: null, counted: 2100 })
  })
})
