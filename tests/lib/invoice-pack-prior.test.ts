import { describe, expect, it } from "vitest"
import type { InvoiceExtraction, InvoiceExtractionLineItem } from "@/types/invoice"
import {
  PRIOR_MIN_SUPPORT,
  applyPackShapePriors,
  buildPackShapePriors,
  derivePackShapePrior,
  priorKey,
  type PriorShapeRow,
} from "@/lib/invoice-pack-prior"

function row(overrides: Partial<PriorShapeRow> = {}): PriorShapeRow {
  return {
    vendorName: "Sysco",
    sku: "7370699",
    productName: "GREENO CUP PET 20 OZ C&D PET",
    category: "Paper/Supplies",
    unit: "CS",
    packSize: 1,
    unitSize: 1000,
    unitSizeUom: "CT",
    ...overrides,
  }
}

function lineItem(
  overrides: Partial<InvoiceExtractionLineItem> = {}
): InvoiceExtractionLineItem {
  return {
    lineNumber: 1,
    sku: "7370699",
    productName: "GREENO CUP PET 20 OZ C&D PET",
    description: null,
    category: "Paper/Supplies",
    quantity: 1,
    unit: "CS",
    packSize: 100,
    unitSize: 20,
    unitSizeUom: "OZ",
    unitPrice: 96.55,
    extendedPrice: 96.55,
    ...overrides,
  }
}

function extraction(lineItems: InvoiceExtractionLineItem[]): InvoiceExtraction {
  return {
    vendorName: "Sysco",
    invoiceNumber: "145137147",
    invoiceDate: "2026-07-23",
    dueDate: null,
    deliveryAddress: null,
    lineItems,
    subtotal: null,
    taxAmount: null,
    totalAmount: 96.55,
    isReturn: false,
  }
}

describe("derivePackShapePrior", () => {
  it("derives the modal shape from consistent history", () => {
    const prior = derivePackShapePrior([row(), row(), row()])
    expect(prior).toEqual({
      unit: "CS",
      packSize: 1,
      unitSize: 1000,
      unitSizeUom: "CT",
      support: 3,
      eligible: 3,
    })
  })

  it("trusts one line from an approved invoice as a full prior (IFS 61250CS)", () => {
    const prior = derivePackShapePrior([
      row({ vendorName: "Individual FoodService", sku: "61250CS", productName: "Cup Portion Plastic Clear", packSize: 20, unitSize: 125, approved: true }),
    ])
    expect(prior).toMatchObject({ unit: "CS", packSize: 20, unitSize: 125, unitSizeUom: "CT" })
  })

  it("does not let one approved line outvote a longer accepted history", () => {
    const prior = derivePackShapePrior([
      row({ packSize: 20, unitSize: 125, approved: true }),
      row(), row(), row(), row(),
    ])
    expect(prior).toMatchObject({ packSize: 1, unitSize: 1000 })
  })

  it("returns null below the minimum support threshold", () => {
    const rows = Array.from({ length: PRIOR_MIN_SUPPORT - 1 }, () => row())
    expect(derivePackShapePrior(rows)).toBeNull()
  })

  it("treats CT / EA / null unitSizeUom as the same count class when voting", () => {
    const prior = derivePackShapePrior([
      row({ packSize: 2, unitSize: 100, unitSizeUom: "CT", productName: "CONT FOAM 1-COMP BAGGED" }),
      row({ packSize: 2, unitSize: 100, unitSizeUom: "CT", productName: "CONT FOAM 1-COMP BAGGED" }),
      row({ packSize: 2, unitSize: 100, unitSizeUom: "EA", productName: "CONT FOAM 1-COMP BAGGED" }),
      row({ packSize: 2, unitSize: 100, unitSizeUom: null, productName: "CONT FOAM 1-COMP BAGGED" }),
    ])
    expect(prior).not.toBeNull()
    expect(prior!.packSize).toBe(2)
    expect(prior!.unitSize).toBe(100)
    // Modal raw uom among the winning group.
    expect(prior!.unitSizeUom).toBe("CT")
    expect(prior!.support).toBe(4)
  })

  it("treats arithmetically equivalent splits (10×100 vs 1×1000) as agreeing votes", () => {
    const prior = derivePackShapePrior([
      row({ packSize: 1, unitSize: 1000 }),
      row({ packSize: 1, unitSize: 1000 }),
      row({ packSize: 10, unitSize: 100 }),
    ])
    expect(prior).not.toBeNull()
    expect(prior!.support).toBe(3)
    // Representative shape is the modal exact split.
    expect(prior!.packSize).toBe(1)
    expect(prior!.unitSize).toBe(1000)
  })

  it("excludes name-leaked volume shapes on count-pack paper goods from voting", () => {
    // The Greeno cup scenario: OZ shapes derived from "20 OZ" in the product
    // name must not out-vote the real CT count shapes.
    const prior = derivePackShapePrior([
      row({ packSize: 1, unitSize: 1000, unitSizeUom: "CT" }),
      row({ packSize: 1, unitSize: 1000, unitSizeUom: "CT" }),
      row({ packSize: 10, unitSize: 100, unitSizeUom: "CT" }),
      row({ packSize: 1, unitSize: 20, unitSizeUom: "OZ" }),
      row({ packSize: 10, unitSize: 20, unitSizeUom: "OZ" }),
      row({ packSize: 20, unitSize: 1, unitSizeUom: "OZ" }),
      row({ packSize: 100, unitSize: 20, unitSizeUom: "OZ" }),
    ])
    expect(prior).not.toBeNull()
    expect(prior!.unitSizeUom).toBe("CT")
    expect(prior!.packSize * prior!.unitSize).toBe(1000)
  })

  it("keeps volume shapes eligible for non-paper products", () => {
    const prior = derivePackShapePrior([
      row({ productName: "WATER CRYSTAL GEYSER SPRING", category: "Beverages", packSize: 35, unitSize: 16.9, unitSizeUom: "OZ" }),
      row({ productName: "WATER CRYSTAL GEYSER SPRING", category: "Beverages", packSize: 35, unitSize: 16.9, unitSizeUom: "OZ" }),
      row({ productName: "WATER CRYSTAL GEYSER SPRING", category: "Beverages", packSize: 35, unitSize: 16.9, unitSizeUom: "OZ" }),
    ])
    expect(prior).not.toBeNull()
    expect(prior!.unitSizeUom).toBe("OZ")
    expect(prior!.unitSize).toBe(16.9)
  })

  it("returns null when no shape reaches a majority", () => {
    const prior = derivePackShapePrior([
      row({ packSize: 1, unitSize: 1000 }),
      row({ packSize: 1, unitSize: 1000 }),
      row({ packSize: 1, unitSize: 500 }),
      row({ packSize: 1, unitSize: 500 }),
    ])
    expect(prior).toBeNull()
  })

  it("never derives a prior from catch-weight lines (unit === unitSizeUom class)", () => {
    const prior = derivePackShapePrior([
      row({ productName: "GROUND BEEF FINE GRND", category: "Meat", unit: "LB", packSize: 6, unitSize: 70.45, unitSizeUom: "LB" }),
      row({ productName: "GROUND BEEF FINE GRND", category: "Meat", unit: "LB", packSize: 6, unitSize: 70.45, unitSizeUom: "LB" }),
      row({ productName: "GROUND BEEF FINE GRND", category: "Meat", unit: "LB", packSize: 6, unitSize: 70.45, unitSizeUom: "LB" }),
    ])
    expect(prior).toBeNull()
  })

  it("ignores rows with missing pack fields", () => {
    const prior = derivePackShapePrior([
      row({ packSize: null, unitSize: null, unitSizeUom: null }),
      row({ packSize: null, unitSize: null, unitSizeUom: null }),
      row({ packSize: null, unitSize: null, unitSizeUom: null }),
    ])
    expect(prior).toBeNull()
  })
})

describe("buildPackShapePriors / priorKey", () => {
  it("pools vendor-name variants under the same vendor stem", () => {
    const rows = [
      row({ vendorName: "Sysco" }),
      row({ vendorName: "Sysco Los Angeles, Inc." }),
      row({ vendorName: "Sysco Los Angeles, Inc." }),
    ]
    const priors = buildPackShapePriors(rows)
    const key = priorKey("Sysco", "7370699")
    expect(key).not.toBeNull()
    expect(priors.get(key!)).toMatchObject({ packSize: 1, unitSize: 1000, unitSizeUom: "CT" })
    // Both vendor-name variants resolve to the same key.
    expect(priorKey("Sysco Los Angeles, Inc.", "7370699")).toBe(key)
  })

  it("keeps different vendors with the same sku separate", () => {
    const rows = [
      row({ vendorName: "Sysco" }),
      row({ vendorName: "Sysco" }),
      row({ vendorName: "Sysco" }),
      row({ vendorName: "Individual FoodService", packSize: 4, unitSize: 250, unitSizeUom: "CT" }),
    ]
    const priors = buildPackShapePriors(rows)
    expect(priors.get(priorKey("Sysco", "7370699")!)).toMatchObject({ unitSize: 1000 })
    expect(priors.has(priorKey("Individual FoodService", "7370699")!)).toBe(false)
  })

  it("returns null keys for missing vendor or sku", () => {
    expect(priorKey(null, "7370699")).toBeNull()
    expect(priorKey("Sysco", null)).toBeNull()
  })
})

describe("applyPackShapePriors", () => {
  const priors = buildPackShapePriors([row(), row(), row()])

  it("overrides a name-leaked shape with the historical prior and reports the correction", () => {
    const input = extraction([lineItem({ packSize: 100, unitSize: 20, unitSizeUom: "OZ" })])
    const { extraction: out, corrections } = applyPackShapePriors(input, priors)

    expect(out.lineItems[0]).toMatchObject({
      packSize: 1,
      unitSize: 1000,
      unitSizeUom: "CT",
    })
    expect(corrections).toHaveLength(1)
    expect(corrections[0]).toMatchObject({
      lineNumber: 1,
      sku: "7370699",
      from: { packSize: 100, unitSize: 20, unitSizeUom: "OZ" },
      to: { packSize: 1, unitSize: 1000, unitSizeUom: "CT" },
    })
    // Input is not mutated.
    expect(input.lineItems[0].packSize).toBe(100)
  })

  it("leaves an arithmetically equivalent split untouched", () => {
    const input = extraction([lineItem({ packSize: 10, unitSize: 100, unitSizeUom: "CT" })])
    const { extraction: out, corrections } = applyPackShapePriors(input, priors)
    expect(out).toBe(input)
    expect(corrections).toHaveLength(0)
  })

  it("skips lines whose order unit disagrees with the prior", () => {
    const input = extraction([lineItem({ unit: "EA" })])
    const { extraction: out, corrections } = applyPackShapePriors(input, priors)
    expect(out).toBe(input)
    expect(corrections).toHaveLength(0)
  })

  it("skips lines with no sku or no matching prior", () => {
    const input = extraction([
      lineItem({ sku: null }),
      lineItem({ lineNumber: 2, sku: "9999999" }),
    ])
    const { extraction: out, corrections } = applyPackShapePriors(input, priors)
    expect(out).toBe(input)
    expect(corrections).toHaveLength(0)
  })
})

describe("vendor aliases", () => {
  it("applies an IFS prior to a read that names the vendor Imperial Brady", () => {
    const priors = buildPackShapePriors([
      { vendorName: "Individual FoodService", sku: "61250CS", productName: "CUP PORTION PLAST", category: "Paper/Supplies", unit: "CS", packSize: 20, unitSize: 125, unitSizeUom: "CT", approved: true },
    ])
    const { corrections } = applyPackShapePriors(
      {
        vendorName: "Imperial Brady",
        invoiceNumber: "43704487",
        invoiceDate: null,
        dueDate: null,
        deliveryAddress: null,
        subtotal: null,
        taxAmount: null,
        totalAmount: 28.68,
        isReturn: false,
        lineItems: [
          { lineNumber: 5, sku: "61250CS", productName: "CUP PORTION PLAST 2 OZ CLEAR", description: null, category: "Paper/Supplies", quantity: 1, unit: "CS", packSize: 20, unitSize: 2, unitSizeUom: "OZ", unitPrice: 28.68, extendedPrice: 28.68 },
        ],
      },
      priors
    )
    expect(corrections).toHaveLength(1)
    expect(corrections[0].to).toEqual({ packSize: 20, unitSize: 125, unitSizeUom: "CT" })
  })
})

describe("derivePackShapePrior · a pack and size run together", () => {
  const row = (packSize: number, unitSize: number, approved = false): PriorShapeRow => ({
    vendorName: "Sysco", sku: "7064586", productName: "ERTHPLS CUP PLAS RPET CLR 20 OZ", category: null, unit: "CS", packSize, unitSize, unitSizeUom: "CT", approved,
  })
  it("counts 1 x 1260 as the 12 x 60 it was printed as, even when most bills read it that way", () => {
    expect(derivePackShapePrior([row(1, 1260), row(1, 1260), row(1, 1260), row(12, 60), row(12, 60)])).toMatchObject({ packSize: 12, unitSize: 60, support: 5 })
  })
  it("does not let one stray split rewrite good bills", () => {
    expect(derivePackShapePrior([...Array.from({ length: 9 }, () => row(1, 250)), row(2, 50)])).toMatchObject({ packSize: 1, unitSize: 250 })
  })
  it("leaves it alone with no split reading, or when the owner approved the one number", () => {
    expect(derivePackShapePrior([row(1, 1260), row(1, 1260), row(1, 1260)])).toMatchObject({ packSize: 1, unitSize: 1260 })
    expect(derivePackShapePrior([row(1, 1260, true), row(1, 1260), row(12, 60), row(12, 60)])).toMatchObject({ packSize: 1, unitSize: 1260 })
  })
})

describe("a history of two bills (#567)", () => {
  const syrup = (unitSize: number, unitPrice: number) => row({ sku: "S1", productName: "SYRUP COKE ZERO BIB", category: "Beverages", unitSize, unitSizeUom: "GAL", unitPrice })
  const read = (unitPrice: number) => extraction([lineItem({ sku: "S1", productName: "SYRUP COKE ZERO BIB", category: "Beverages", packSize: 1, unitSize: 15, unitSizeUom: "GAL", unitPrice, extendedPrice: unitPrice })])
  const size = (rows: PriorShapeRow[], price: number) => applyPackShapePriors(read(price), buildPackShapePriors(rows)).extraction.lineItems[0].unitSize

  it("corrects a pack when the case still costs the same", () => {
    expect(size([syrup(5, 100), syrup(5, 101)], 100)).toBe(5)
    expect(size([syrup(5, 100), syrup(5, 100), syrup(15, 100)], 100)).toBe(5)
  })

  it("says nothing when the price moved, on one bill, or when the bills disagree", () => {
    expect(size([syrup(5, 100), syrup(5, 100)], 140)).toBe(15)
    expect(size([syrup(5, 100)], 100)).toBe(15)
    expect(size([syrup(5, 100), syrup(5, 100), syrup(15, 100), syrup(15, 100)], 100)).toBe(15)
  })
})
