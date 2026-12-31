// The packs the 2026-12-30 Matcher check found wrong (#577), on their real lines.
import { describe, expect, it } from "vitest"
import type { InvoiceExtraction, InvoiceExtractionLineItem } from "@/types/invoice"
import { normalizeCountPackLines } from "@/lib/invoice-sanity"
import { buildPackShapePriors, groupPackHistory, packDoubt, type PriorShapeRow } from "@/lib/invoice-pack-prior"
import { disputedLineNumbers, isLinePriceable, verifyInvoice } from "@/lib/invoice-verify"

const line = (o: Partial<InvoiceExtractionLineItem>): InvoiceExtractionLineItem => ({
  lineNumber: 1, sku: "7419954", productName: "GRAPHIC PAPER TRAY FOOD PLAIN 1/2LB KRAFT", description: null, category: "Paper/Supplies",
  quantity: 1, unit: "CS", packSize: 4, unitSize: 250, unitSizeUom: "CT", unitPrice: 30, extendedPrice: 30, ...o,
})
const bill = (o: Partial<PriorShapeRow> = {}): PriorShapeRow => ({
  vendorName: "Sysco", sku: "7419954", productName: "GRAPHIC PAPER TRAY FOOD PLAIN 1/2LB KRAFT", category: "Paper/Supplies",
  unit: "CS", packSize: 4, unitSize: 250, unitSizeUom: "CT", unitPrice: 30, ...o,
})
const doubt = (l: Partial<InvoiceExtractionLineItem>, bills: PriorShapeRow[]) => packDoubt("Sysco Los Angeles, Inc.", line(l), groupPackHistory(bills))
const normal = (o: Partial<InvoiceExtractionLineItem>) => {
  const { packSize, unitSize, unitSizeUom } = normalizeCountPackLines({ lineItems: [line(o)] } as unknown as InvoiceExtraction).lineItems[0]
  return { packSize, unitSize, unitSizeUom }
}

describe("a pack one earlier bill disagrees with", () => {
  it("is doubted at the same case price, and prices nothing", () => {
    const history = groupPackHistory([bill()])
    const verdict = verifyInvoice({
      extraction: { lineItems: [line({ packSize: 1, unitSize: 425 })], subtotal: 30, taxAmount: 0, totalAmount: 30 },
      dateSuspect: false,
      match: { confidence: 1 },
      packDoubt: (l) => packDoubt("Sysco", l, history),
    })
    expect(verdict).toMatchObject({ status: "MATCHED", unpricedLines: [1], reviewReasons: [{ kind: "pack_shape", disputed: true }] })
    expect(verdict.reviewReasons[0].message).toContain("4 × 250 CT")
    expect(isLinePriceable(verdict, 1)).toBe(false)
    expect([...disputedLineNumbers(verdict.reviewReasons)]).toEqual([1])
  })
  it("leaves the real pack alone, however it is written", () => {
    expect(doubt({}, [bill()])).toBeNull()
    expect(doubt({ packSize: 1, unitSize: 1000, unitSizeUom: "EA" }, [bill()])).toBeNull()
  })
  it("says nothing at another price, from another vendor, or with no pack read", () => {
    expect(doubt({ packSize: 1, unitSize: 425, unitPrice: 18 }, [bill()])).toBeNull()
    expect(packDoubt("KEVIDKO", line({ packSize: 1, unitSize: 425 }), groupPackHistory([bill()]))).toBeNull()
    expect(doubt({ packSize: null, unitSize: null, unitSizeUom: null }, [bill()])).toBeNull()
  })
  it("ends once a second bill reads the same, since the first may be the wrong one", () => {
    expect(doubt({}, [bill({ packSize: 1, unitSize: 425 })])).not.toBeNull()
    expect(doubt({}, [bill({ packSize: 1, unitSize: 425 }), bill({ disputed: true })])).toBeNull()
    // A disputed read casts no vote and starts no doubt of its own.
    expect(buildPackShapePriors([bill({ disputed: true }), bill({ disputed: true }), bill({ disputed: true })]).size).toBe(0)
    expect(doubt({ packSize: 1, unitSize: 425 }, [bill({ disputed: true })])).toBeNull()
  })
  it("never doubts goods sold by weight, nor sizes it cannot compare", () => {
    expect(doubt({ unit: "LB", packSize: 6, unitSize: 80, unitSizeUom: "LB" }, [bill({ unit: "LB", packSize: 4, unitSize: 79, unitSizeUom: "LB" })])).toBeNull()
    const water = { productName: "SPRING WATER", category: "Beverages" }
    expect(doubt({ ...water, packSize: 24, unitSize: 500, unitSizeUom: "ML" }, [bill({ ...water, packSize: 24, unitSize: 16.9, unitSizeUom: "FL OZ" })])).toBeNull()
    expect(doubt({ ...water, packSize: 40, unitSize: 1.69, unitSizeUom: "OZ" }, [bill({ ...water, packSize: 40, unitSize: 16.9, unitSizeUom: "OZ" })])).not.toBeNull()
  })
})

describe("the goods' own size is not the case count", () => {
  const none = { packSize: null, unitSize: null, unitSizeUom: null }
  const liner = "SYS REL LINER REPRO 40X46 1.5 ML"
  it.each(["CT", "IN", null])("reads no count from a 40 × 46 liner (%s)", (unitSizeUom) => {
    expect(normal({ productName: liner, packSize: 40, unitSize: 46, unitSizeUom })).toEqual(none)
  })
  it("keeps every real pack", () => {
    expect(normal({ productName: liner, packSize: 1, unitSize: 100 })).toEqual({ packSize: 1, unitSize: 100, unitSizeUom: "CT" })
    expect(normal({})).toEqual({ packSize: 4, unitSize: 250, unitSizeUom: "CT" })
    expect(normal({ productName: "COCACOL SYRUP COKE CLASSIC 5X1 BIB", category: "Beverages", packSize: 5, unitSize: 1, unitSizeUom: "GAL" })).toEqual({ packSize: 5, unitSize: 1, unitSizeUom: "GAL" })
    expect(normal({ productName: "NAPKIN DINNER 2PLY 8X375", packSize: 8, unitSize: 375 })).toEqual({ packSize: 8, unitSize: 375, unitSizeUom: "CT" })
    expect(normal({ productName: "TOWEL ROLL 12X100", packSize: 12, unitSize: 100 })).toEqual({ packSize: 12, unitSize: 100, unitSizeUom: "CT" })
    expect(normal({ productName: "NAPKIN DISP 12X500CT", packSize: 12, unitSize: 500 })).toEqual({ packSize: 12, unitSize: 500, unitSizeUom: "CT" })
  })
  it("is not a history either", () => {
    const stored = bill({ sku: "1763853", productName: liner, packSize: 40, unitSize: 46 })
    expect(buildPackShapePriors([stored, stored, stored]).size).toBe(0)
    expect(doubt({ sku: "1763853", productName: liner, packSize: 1, unitSize: 100 }, [stored])).toBeNull()
  })
})

it("reads 1M to the pack as a thousand, on paper goods only", () => {
  const patty = { productName: '5.5x5.5" PATTY PAPER DRY WAX', unit: "PK" }
  expect(normal({ ...patty, packSize: 1_000_000, unitSize: 1, unitSizeUom: null })).toEqual({ packSize: 1, unitSize: 1000, unitSizeUom: "CT" })
  expect(normal({ ...patty, packSize: 1, unitSize: 1000 })).toEqual({ packSize: 1, unitSize: 1000, unitSizeUom: "CT" })
  // A bill stored as a million before this must not outvote the correction.
  const stored = bill({ ...patty, packSize: 1, unitSize: 1_000_000, approved: true })
  expect(buildPackShapePriors([stored, stored]).size).toBe(0)
  expect(doubt({ ...patty, packSize: 1, unitSize: 1000 }, [stored])).toBeNull()
  expect(normal({ productName: "Item", category: null, packSize: 1_000_000, unitSize: 1 }).packSize).toBe(1_000_000)
})
