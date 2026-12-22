import { describe, expect, it } from "vitest"
import { correctDrinkPack, correctDrinkPacks } from "@/lib/invoice-drink-packs"

const line = (productName: string, packSize: number | null, unitSize: number | null, unitSizeUom: string | null, unit = "CS") => ({ productName, unit, packSize, unitSize, unitSizeUom })
const COKE = "COCACOL SODA COKE MEXICO GLASS NON RE"
const SPRITE = "SPRITE SODA SPRITE GLASS BTL MEX"

describe("a case of 24 half-litre glass bottles", () => {
  it.each([[1, 24.5, "GAL"], [24, 0.5, "GAL"], [1, 24500, "ML"], [6, 2450, "ML"], [2, 4500, "ML"], [1, 24, "500"], [1, 24, "500 ML"]])(
    "%s × %s %s is put right", (p, u, uom) => {
      for (const n of [COKE, SPRITE, "Fanta Soda Orange Mexico Glass Non-Returnable"])
        expect(correctDrinkPack(line(n, p, u, uom))).toEqual({ packSize: 24, unitSize: 500, unitSizeUom: "ML" })
    })
  it("leaves a right reading, another bottle size and another product alone", () => {
    expect(correctDrinkPack(line(COKE, 24, 500, "ML"))).toBeNull()
    expect(correctDrinkPack(line(COKE, 24, 0.5, "L"))).toBeNull()
    expect(correctDrinkPack(line("FANTA ORANGE MEX GLASS", 24, 355, "ML"))).toBeNull()
    expect(correctDrinkPack(line("KETCHUP", 1, 24.5, "GAL"))).toBeNull()
    expect(correctDrinkPack(line(COKE, 1, 24.5, "GAL", "EA"))).toBeNull()
  })
})

describe("a 5-gallon bag-in-box syrup", () => {
  it("reads 15 gallons as one box of 5", () => {
    for (const [p, u] of [[1, 15], [15, 1]]) expect(correctDrinkPack(line("SYRUP COKE DIET 5X1 BIB", p, u, "GAL"))).toEqual({ packSize: 1, unitSize: 5, unitSizeUom: "GAL" })
    expect(correctDrinkPack(line("Syrup Fruit Punch Bag In Box Flash", 15, 1, "GAL"))).not.toBeNull()
  })
  it("leaves 5 gallons and the 2.5-gallon box alone", () => {
    expect(correctDrinkPack(line("SYRUP COKE DIET 5X1 BIB", 5, 1, "GAL"))).toBeNull()
    expect(correctDrinkPack(line("SYRUP COKE DIET 5X1 BIB", 5, 0.5, "GAL"))).toBeNull()
  })
})

it("returns the same invoice when nothing needs fixing, and only changes the pack when it does", () => {
  const fine = { lineItems: [line(COKE, 24, 500, "ML")] }
  expect(correctDrinkPacks(fine)).toBe(fine)
  const fixed = correctDrinkPacks({ lineItems: [{ ...line(COKE, 1, 24.5, "GAL"), unitPrice: 39.43 }, line("LETTUCE", 1, 12, "CT")] })
  expect(fixed.lineItems[0]).toMatchObject({ packSize: 24, unitSize: 500, unitSizeUom: "ML", unitPrice: 39.43 })
  expect(fixed.lineItems[1]).toMatchObject({ packSize: 1, unitSize: 12 })
})
