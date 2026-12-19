// The auto-match price gate: a link chosen by name is held when the line's
// price per unit is far from the item's usual (a misread pack), kept when it
// agrees or cannot be compared, and exact-name links are never checked.

import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    canonicalIngredient: { findMany: vi.fn() },
    invoiceLineItem: { findMany: vi.fn() },
  },
}))

import { prisma } from "@/lib/prisma"
import { holdPriceJumps } from "@/lib/ingredient-auto-match-price"
import type { ResolvedGroup } from "@/lib/ingredient-auto-match-core"

const TODAY = new Date("2026-12-19T20:00:00Z")

function line(id: string, price: number, opts: { item?: string | null; date?: string } = {}) {
  return {
    id,
    canonicalIngredientId: opts.item ?? null,
    sku: null,
    productName: "Ground Beef",
    quantity: 1,
    unit: "CS",
    packSize: 1,
    unitSize: 10,
    unitSizeUom: "LB",
    unitPrice: price,
    extendedPrice: price,
    invoice: { invoiceDate: new Date(opts.date ?? "2026-12-10T00:00:00Z"), vendorName: "Sysco", storeId: "s1" },
  }
}

function resolved(layer: ResolvedGroup["layer"], lineIds: string[]): ResolvedGroup {
  return {
    group: { groupKey: `g-${lineIds[0]}`, vendorName: "Sysco", productName: "Ground Beef", unit: "CS", sku: null, storeId: "s1", lineItemIds: lineIds },
    canonicalIngredientId: "beef",
    layer,
    confidence: 0.9,
    topScore: 0.9,
    margin: null,
    candidates: null,
    model: null,
    reasoning: null,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(prisma.canonicalIngredient.findMany).mockResolvedValue([
    { id: "beef", name: "ground beef", category: null, recipeUnit: "lb", skuMatches: [] },
  ] as never)
})

/** The item's history: $40 a 10 lb case, i.e. $4/lb, four times. */
const history = [
  line("h1", 40, { item: "beef", date: "2026-11-01T00:00:00Z" }),
  line("h2", 40, { item: "beef", date: "2026-11-15T00:00:00Z" }),
  line("h3", 41, { item: "beef", date: "2026-12-01T00:00:00Z" }),
  line("h4", 40, { item: "beef", date: "2026-12-08T00:00:00Z" }),
]

function lines(own: ReturnType<typeof line>[]) {
  vi.mocked(prisma.invoiceLineItem.findMany).mockImplementation((async (args: { where: { id?: unknown } }) =>
    args.where.id ? own : history) as never)
}

describe("holdPriceJumps", () => {
  it("keeps a link whose price agrees with the item's usual", async () => {
    lines([line("n1", 42)])
    const { kept, held } = await holdPriceJumps({ accountId: "acct", resolved: [resolved("auto-llm", ["n1"])], today: TODAY })
    expect(held).toHaveLength(0)
    expect(kept).toHaveLength(1)
  })

  it("holds a link that would book 3x the usual price (a misread pack)", async () => {
    lines([line("n1", 120)])
    const { kept, held } = await holdPriceJumps({ accountId: "acct", resolved: [resolved("auto-vector", ["n1"])], today: TODAY })
    expect(kept).toHaveLength(0)
    expect(held).toHaveLength(1)
    expect(held[0].problem).toMatch(/pack size was read wrong/)
  })

  it("never checks an exact-name link", async () => {
    lines([line("n1", 120)])
    const { kept, held } = await holdPriceJumps({ accountId: "acct", resolved: [resolved("auto-exact", ["n1"])], today: TODAY })
    expect(held).toHaveLength(0)
    expect(kept).toHaveLength(1)
    expect(prisma.invoiceLineItem.findMany).not.toHaveBeenCalled()
  })

  it("holds a pick for an item that is not on the account", async () => {
    vi.mocked(prisma.canonicalIngredient.findMany).mockResolvedValue([] as never)
    lines([line("n1", 40)])
    const { kept, held } = await holdPriceJumps({ accountId: "acct", resolved: [resolved("auto-llm", ["n1"])], today: TODAY })
    expect(kept).toHaveLength(0)
    expect(held).toHaveLength(1)
  })
})
