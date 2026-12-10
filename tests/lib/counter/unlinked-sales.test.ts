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
})
