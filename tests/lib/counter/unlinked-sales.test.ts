import { describe, expect, it } from "vitest"
import { isIgnoredUnlinked, unlinkedSales, type UnlinkedSaleRow } from "@/lib/counter/unlinked-sales"

const row = (o: Partial<UnlinkedSaleRow>): UnlinkedSaleRow => ({
  kind: "item", name: "X", store: "A", qty: 1, linked: false, ignored: false, ...o,
})

describe("unlinkedSales", () => {
  it("lists what reaches no recipe, biggest first", () => {
    const out = unlinkedSales([
      row({ name: "Shake", qty: 3 }),
      row({ name: "Soda", qty: 10, store: "A" }),
      row({ name: "Soda", qty: 5, store: "B" }),
      row({ kind: "addOn", name: "Extra Sauce", qty: 7 }),
      row({ name: "Burger", qty: 99, linked: true }),
    ])
    expect(out).toEqual([
      { name: "Soda", kind: "item", stores: ["A", "B"], qty: 15 },
      { name: "Extra Sauce", kind: "addOn", stores: ["A"], qty: 7 },
      { name: "Shake", kind: "item", stores: ["A"], qty: 3 },
    ])
  })

  it("the owner's skip list is left out", () => {
    expect(isIgnoredUnlinked("Light Salt")).toBe(true)
    expect(isIgnoredUnlinked("  cheese on the side ")).toBe(true)
    expect(isIgnoredUnlinked("Open item 12")).toBe(true)
    expect(isIgnoredUnlinked("Shake")).toBe(false)
    expect(unlinkedSales([row({ name: "Light Salt", qty: 9, ignored: true })])).toEqual([])
  })

  it("nothing unlinked → empty", () => {
    expect(unlinkedSales([])).toEqual([])
    expect(unlinkedSales([row({ linked: true })])).toEqual([])
  })

  it("drops skip-listed names itself, whatever the row's ignored flag says", () => {
    const out = unlinkedSales([
      row({ name: "Light Salt", qty: 9 }),
      row({ name: "Grilled Cheese Top Bun", qty: 8 }),
      row({ name: "open item 3", qty: 7 }),
      row({ name: "Open Item", qty: 6 }),
      row({ name: "Shake", qty: 1 }),
    ])
    expect(out.map((r) => r.name)).toEqual(["Shake"])
    expect(isIgnoredUnlinked("Grilled Cheese Top Bun")).toBe(true)
    expect(isIgnoredUnlinked("OPEN ITEM 1")).toBe(true)
  })

  it("breaks a quantity tie by name", () => {
    const out = unlinkedSales([row({ name: "Zed", qty: 2 }), row({ name: "Abe", qty: 2 })])
    expect(out.map((r) => r.name)).toEqual(["Abe", "Zed"])
  })

  it("keeps the same name as an item and as an add-on apart", () => {
    const out = unlinkedSales([row({ kind: "item", name: "Pickles", qty: 2 }), row({ kind: "addOn", name: "Pickles", qty: 3 })])
    expect(out).toEqual([
      { name: "Pickles", kind: "addOn", stores: ["A"], qty: 3 },
      { name: "Pickles", kind: "item", stores: ["A"], qty: 2 },
    ])
  })
})
