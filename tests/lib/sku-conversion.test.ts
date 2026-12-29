// Two vendors, one ingredient, two conversions. On 2026-12-23 cheese had read
// $0 for a month because the newest link won whatever vendor the line was from.

import { describe, expect, it } from "vitest"
import { deriveCostFromLineItem } from "@/lib/invoice-line-shape"
import { conversionForLine, conversionForNewLink, packNeedsPerson, type SkuConversion } from "@/lib/sku-conversion"
import { vendorMatchKey } from "@/lib/vendor-normalize"

const line = (over: Record<string, unknown> = {}) => ({
  sku: "644",
  quantity: 10,
  unit: "LB",
  packSize: null,
  unitSize: null,
  unitSizeUom: null,
  unitPrice: 6.4,
  extendedPrice: 64,
  ...over,
})
const link = (vendorKey: string, sku: string, conversionFactor: number, fromUnit: string, toUnit: string): SkuConversion => ({
  vendorKey, sku, conversionFactor, fromUnit, toUnit,
})
const boars = link("boars head", "644", 1, "LB", "LB")
const premier = link("premier deli", "9001", 32, "LB", "slice")

describe("conversionForLine", () => {
  it("uses the line's own vendor link when it reaches the recipe unit", () => {
    const own = link("boars head", "644", 40, "LB", "slice")
    expect(conversionForLine(line(), "Boars Head", "slice", [premier, own])).toBe(own)
  })

  it("does not let a newer one-to-one link hide the one that converts", () => {
    const conv = conversionForLine(line(), "Boars Head", "slice", [boars, premier])
    expect(conv).toBe(premier)
    expect(deriveCostFromLineItem(line(), "slice", conv)).toBeCloseTo(0.2)
    expect(conversionForLine(line({ sku: "9001" }), "Premier Deli", "slice", [boars, premier])).toBe(premier)
  })

  it("never borrows another vendor's case count for a line with its own link", () => {
    const theirs = link("sysco", "77", 24, "CS", "slice")
    const mine = link("boars head", "644", 1, "CS", "CS")
    const conv = conversionForLine(line({ unit: "CS" }), "Boars Head", "slice", [theirs, mine])
    expect(conv).toBe(mine)
    expect(deriveCostFromLineItem(line({ unit: "CS" }), "slice", conv)).toBeNull()
  })

  it("is undefined with no links", () => {
    expect(conversionForLine(line(), "Boars Head", "slice", [])).toBeUndefined()
  })
})

describe("a new link", () => {
  it("starts with the conversion taught per pound", () => {
    expect(conversionForNewLink("lb", [boars, premier])).toEqual({ conversionFactor: 32, fromUnit: "LB", toUnit: "slice" })
  })

  it("does not copy a case count, and asks for a person instead", () => {
    const taught = [link("sysco", "77", 24, "CS", "slice")]
    expect(conversionForNewLink("CS", taught)).toEqual({ conversionFactor: 1, fromUnit: "CS", toUnit: "CS" })
    expect(packNeedsPerson("CS", taught)).toBe(true)
    expect(packNeedsPerson("LB", [premier])).toBe(false)
  })
})

it("keeps the taught link for a bottle size on an item kept in oz, not the plain one-to-one link (#567)", () => {
  const line = { sku: "OWN", quantity: 1, unit: "CS", packSize: 4, unitSize: 1, unitSizeUom: "L", unitPrice: 80, extendedPrice: 80 }
  const link = (sku: string, vendorName: string, conversionFactor: number, fromUnit: string, toUnit: string) =>
    ({ sku, vendorKey: vendorMatchKey(vendorName), conversionFactor, fromUnit, toUnit })
  const taught = link("T", "Vitco", 48, "L", "oz")
  expect(conversionForLine(line, "Sysco", "oz", [link("OWN", "Sysco", 1, "CS", "CS"), taught])).toEqual(taught)
})
