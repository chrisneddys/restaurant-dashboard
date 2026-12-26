import { beforeEach, describe, expect, it, vi } from "vitest"

const m = vi.hoisted(() => ({ group: vi.fn(), invoices: vi.fn(), items: vi.fn(), crew: vi.fn(), orders: vi.fn(), layers: vi.fn(), dishes: vi.fn(), recipes: vi.fn() }))
vi.mock("@/lib/prisma", () => ({
  prisma: {
    invoice: { groupBy: m.group, findMany: m.invoices },
    canonicalIngredient: { findMany: m.items },
    crewMember: { findMany: m.crew },
    otterOrder: { findMany: m.orders },
    countItem: { findMany: m.layers },
    otterMenuItem: { groupBy: m.dishes },
    recipe: { findMany: m.recipes },
  },
}))
import { findRecords } from "@/lib/counter/adapters/find"

describe("findRecords", () => {
  beforeEach(() => {
    for (const f of Object.values(m)) f.mockReset().mockResolvedValue([])
  })

  it("keeps every read inside the account, and bounded", async () => {
    await findRecords("acc", "D2121")
    for (const f of [m.group, m.invoices, m.items, m.layers, m.recipes]) expect(f.mock.calls[0][0].where.accountId).toBe("acc")
    for (const f of [m.crew, m.orders, m.dishes]) expect(f.mock.calls[0][0].where.store).toEqual({ accountId: "acc" })
    // The layers are the account's count list (about 80 rows, saved), not matches to a search.
    // Ingredients are matched by the name on screen, which is not stored, so that short list is read whole.
    for (const f of Object.values(m).filter((f) => f !== m.layers && f !== m.items)) expect(f.mock.calls[0][0].take).toBeLessThanOrEqual(60)
  })

  it("asks nothing for one letter, and leaves orders alone unless it looks like a ticket", async () => {
    expect(await findRecords("acc", " s ")).toEqual([])
    expect(m.invoices).not.toHaveBeenCalled()
    await findRecords("acc", "sysco")
    expect(m.orders).not.toHaveBeenCalled()
  })

  it("finds an ingredient by the name on screen or the one on the bill, and dishes and recipes", async () => {
    const item = (id: string, name: string) => ({ id, name, category: null, recipeUnit: null, costPerRecipeUnit: null })
    m.items.mockResolvedValue([item("i1", "lamb potato fry ss 1/4 stealth"), item("i2", "shortening fry"), item("i3", "tomato")])
    m.dishes.mockResolvedValue([{ itemName: "Loaded Fries", _sum: { fpQuantitySold: 10, tpQuantitySold: 5 } }])
    m.recipes.mockResolvedValue([{ id: "r1", itemName: "Cheese Fries", category: "Fries" }])
    const groups = await findRecords("acc", "fries")
    expect(groups.map((g) => [g.title, g.rows[0].title, g.rows[0].href, g.rows.length])).toEqual([
      ["Items you buy", "Fries", "/dashboard/ingredients/i1", 1],
      ["On the menu", "Loaded Fries", expect.stringMatching(/^\/dashboard\/menu\/catalog\/loaded-fries\?range=custom&from=[\d-]{10}&to=[\d-]{10}$/), 1],
      ["Recipes", "Cheese Fries", "/dashboard/recipes/r1", 1],
    ])
    expect((await findRecords("acc", "stealth"))[0].rows[0]).toMatchObject({ title: "Fries", sub: "On the bill: lamb potato fry ss 1/4 stealth" })
  })

  it("opens the record itself, folding spellings and one person's stores", async () => {
    m.group.mockResolvedValue([
      { vendorName: "SYSCO", _count: { _all: 2 }, _max: { invoiceDate: new Date("2026-12-01") } },
      { vendorName: "Sysco", _count: { _all: 1 }, _max: { invoiceDate: new Date("2026-12-10") } },
    ])
    m.invoices.mockResolvedValue([{ id: "i1", vendorName: "Sysco", invoiceNumber: "9", invoiceDate: new Date("2026-12-10"), totalAmount: 5, status: "REVIEW", store: null }])
    const p = { harriUserId: 7, firstName: "Danny", lastName: "Kim", active: true }
    m.crew.mockResolvedValue([{ ...p, id: "c1", store: { name: "Hollywood" } }, { ...p, id: "c2", store: { name: "Glendale" } }])
    const groups = await findRecords("acc", "da")
    expect(groups.map((g) => [g.title, g.rows.length])).toEqual([["Vendors", 1], ["Invoices", 1], ["People", 1]])
    expect(groups[0].rows[0].sub).toBe("3 invoices, latest Dec 10, 2026")
    expect(groups[1].rows[0]).toMatchObject({ href: "/dashboard/invoices/i1", sub: "No store yet, Dec 10, 2026. Needs a look" })
    expect(groups[2].rows[0]).toMatchObject({ href: "/dashboard/labor/people/c1", sub: "Hollywood, Glendale" })
  })
})
