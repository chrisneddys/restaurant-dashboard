import { describe, expect, it, vi } from "vitest"
// Only the pure functions are tested; the client would ask for a database.
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { billLineWords, billReading, packWords } from "@/lib/counter/bill-line"

const line = (o: object) => ({
  sku: "1", productName: "GRND BEEF", quantity: 240, unit: "LB", packSize: 1, unitSize: 1, unitSizeUom: "LB", unitPrice: 3.65, extendedPrice: 876, ...o,
})
const lb = { noun: "lb", one: "lb", per: 1, whole: false }
const beefBox = { noun: "cases", one: "case", per: 30, whole: false }
const beef = { recipeUnit: "lb", skuMatches: [] }

describe("a bill line as a person says it", () => {
  it("reads in cases, with the bill's own figures beside it, and the money is the same", () => {
    const l = line({})
    const w = billLineWords(l, billReading(l, "Sysco", beef), { unit: lb, box: beefBox })
    expect(w).toEqual({ qty: "8 cases", price: "$109.50 a case", printed: { qty: "240 lb", price: "$3.65 a lb" } })
    expect(8 * 109.5).toBeCloseTo(l.extendedPrice)
  })

  it("converts through the vendor's own link: cheese billed by the lb is boxes of slices", () => {
    const l = line({ quantity: 60, unitPrice: 3.2, extendedPrice: 192 })
    const cheese = { recipeUnit: "each", skuMatches: [{ vendorKey: "sysco", sku: "1", conversionFactor: 32, fromUnit: "LB", toUnit: "each" }] }
    const w = billLineWords(l, billReading(l, "Sysco", cheese), {
      unit: { noun: "sleeves", one: "sleeve", per: 160, whole: false },
      box: { noun: "boxes", one: "box", per: 960, whole: false },
    })
    expect(w.qty).toBe("2 boxes")
    expect(w.price).toBe("$96.00 a box")
    expect(w.printed?.qty).toBe("60 lb")
  })

  it("keeps the bill's own count when it is already in cases, has no known box, can't be converted, or is less than a box", () => {
    const pack = { unit: lb, box: beefBox }
    const cs = line({ quantity: 8, unit: "CS", packSize: 1, unitSize: 40, unitPrice: 146, extendedPrice: 1168 })
    expect(billLineWords(cs, billReading(cs, "Sysco", beef), pack)).toEqual({ qty: "8 cases", price: "$146.00 a case", printed: null })
    const l = line({})
    expect(billLineWords(l, billReading(l, "Sysco", beef), { unit: lb, box: null })).toMatchObject({ qty: "240 lb", printed: null })
    expect(billLineWords(l, null, pack)).toMatchObject({ qty: "240 lb", price: "$3.65 a lb", printed: null })
    const small = line({ quantity: 10, extendedPrice: 36.5 })
    expect(billLineWords(small, billReading(small, "Sysco", beef), pack)).toMatchObject({ qty: "10 lb", printed: null })
  })

  it("says a printed pack size in words", () => {
    expect(packWords(24, 500, "ML")).toBe("24 × 500 ml")
    expect(packWords(4, 5, "LB")).toBe("4 × 5 lb")
    expect(packWords(1, 25, "LB")).toBe("25 lb")
    expect(packWords(null, null, null)).toBeNull()
  })
})
