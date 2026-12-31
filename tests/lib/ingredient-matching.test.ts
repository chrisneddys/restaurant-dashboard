import { describe, it, expect, vi, beforeEach } from "vitest"

const db = vi.hoisted(() => ({
  invoice: { findMany: vi.fn() },
  ingredientSkuMatch: { findMany: vi.fn() },
  ingredientAlias: { findMany: vi.fn() },
  invoiceLineItem: { groupBy: vi.fn(), update: vi.fn(), findMany: vi.fn() },
  ingredientMatchDecision: { findMany: vi.fn(async (): Promise<unknown[]> => []) },
  $executeRaw: vi.fn(),
}))
vi.mock("@/lib/prisma", () => ({ prisma: db }))
vi.mock("@/lib/ingredient-cost", () => ({
  recomputeCanonicalCost: vi.fn().mockResolvedValue({ status: "unchanged", reason: "same-value" }),
}))

import { Prisma } from "@/generated/prisma/client"
import { linkEarlierLines, matchNewLineItems, productNameKey } from "@/lib/ingredient-matching"
import { vendorMatchKey } from "@/lib/vendor-normalize"

/** The bound values of the n-th bulk UPDATE, flattened. */
function rawValues(n = 0): unknown[] {
  const [strings, ...vals] = db.$executeRaw.mock.calls[n] as [TemplateStringsArray, ...unknown[]]
  return Prisma.sql(strings, ...(vals as Prisma.Sql[])).values
}

function invoiceWith(lines: Array<{ id: string; sku: string | null; productName: string; unit?: string | null }>) {
  return [
    {
      id: "inv_1",
      vendorName: "Brand New Vendor",
      storeId: "store_1",
      lineItems: lines.map((l) => ({ unit: "CS", ...l })),
    },
  ]
}

describe("matchNewLineItems name fallback", () => {
  beforeEach(() => {
    for (const m of [db.invoice.findMany, db.ingredientSkuMatch.findMany, db.ingredientAlias.findMany, db.invoiceLineItem.groupBy, db.invoiceLineItem.update, db.$executeRaw]) m.mockReset()
    db.$executeRaw.mockResolvedValue(1)
    db.ingredientSkuMatch.findMany.mockResolvedValue([])
    db.ingredientAlias.findMany.mockResolvedValue([])
  })

  it("links a new vendor's line to the one ingredient that name has always meant", async () => {
    db.invoice.findMany.mockResolvedValue(
      invoiceWith([{ id: "li_1", sku: "99581COKEZERO", productName: "Syrup Coca Cola Zero Sugar" }])
    )
    db.invoiceLineItem.groupBy.mockResolvedValue([
      { productName: "SYRUP COCA COLA ZERO SUGAR", canonicalIngredientId: "ci_zero", unit: "CS" },
      { productName: "Syrup Coca-Cola Zero Sugar", canonicalIngredientId: "ci_zero", unit: "cs" },
    ])
    const res = await matchNewLineItems("acc_1", ["inv_1"])
    expect(res.matchedByName).toBe(1)
    expect(db.$executeRaw).toHaveBeenCalledTimes(1)
    expect(rawValues().slice(1, 4)).toEqual(["li_1", "ci_zero", "name"])
    expect(db.invoiceLineItem.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          invoice: { accountId: "acc_1" },
          // Only SKU and hand matches count as evidence, never an earlier guess.
          matchSource: { in: ["sku", "manual"] },
          productName: { in: ["Syrup Coca Cola Zero Sugar"], mode: "insensitive" },
        }),
      })
    )
  })

  it("never brings back a link a person undid, by name or by item number", async () => {
    db.invoice.findMany.mockResolvedValue(
      invoiceWith([
        { id: "li_code", sku: "16OZ", productName: "Cup" },
        { id: "li_other", sku: "20OZ", productName: "Cup" },
        { id: "li_plain", sku: null, productName: "Beef" },
      ])
    )
    db.ingredientAlias.findMany.mockResolvedValue([
      { storeId: "store_1", rawName: "Cup", canonicalIngredientId: "ci_lid" },
    ])
    db.invoiceLineItem.groupBy.mockResolvedValue([{ productName: "Beef", canonicalIngredientId: "ci_pork", unit: "CS", sku: null }])
    db.ingredientMatchDecision.findMany.mockResolvedValueOnce([
      { vendorName: "BRAND NEW VENDOR", sku: "16OZ", productName: "Cup", canonicalIngredientId: "ci_lid" },
      { vendorName: "Brand New Vendor", sku: null, productName: "Beef", canonicalIngredientId: "ci_pork" },
    ])
    const res = await matchNewLineItems("acc_1", ["inv_1"])
    // Only the other code under the same words still links.
    expect(res).toMatchObject({ matchedByAlias: 1, matchedByName: 0, unmatched: 2 })
    expect(rawValues().slice(1, 4)).toEqual(["li_other", "ci_lid", "alias"])
    expect(db.ingredientMatchDecision.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { accountId: "acc_1", status: "UNDONE" } }))
  })

  it("keeps a name taught by hand at one store when another store refused it", async () => {
    db.invoice.findMany.mockResolvedValue(invoiceWith([{ id: "li_1", sku: null, productName: "Beef" }]))
    db.ingredientAlias.findMany.mockResolvedValue([{ storeId: "store_1", rawName: "beef", canonicalIngredientId: "ci_beef" }])
    db.invoiceLineItem.groupBy.mockResolvedValue([])
    db.ingredientMatchDecision.findMany.mockResolvedValueOnce([{ vendorName: "Brand New Vendor", sku: null, productName: "Beef", canonicalIngredientId: "ci_beef" }])
    expect((await matchNewLineItems("acc_1", ["inv_1"])).matchedByAlias).toBe(1)
  })

  it("leaves a line billed in a different unit for review", async () => {
    db.invoice.findMany.mockResolvedValue(
      invoiceWith([{ id: "li_1", sku: null, productName: "Ground Beef", unit: "LB" }])
    )
    db.invoiceLineItem.groupBy.mockResolvedValue([
      { productName: "Ground Beef", canonicalIngredientId: "ci_beef", unit: "CS" },
    ])
    const res = await matchNewLineItems("acc_1", ["inv_1"])
    expect(res).toMatchObject({ matchedByName: 0, unmatched: 1 })
  })

  it("leaves a line for review when this vendor bills the same words under another code", async () => {
    // KEVIDKO prints one name on its 6x6 and 9x6 boxes; only the code tells them apart.
    db.invoice.findMany.mockResolvedValue(invoiceWith([{ id: "li_1", sku: "03557", productName: "Sugarcane Container" }]))
    db.ingredientSkuMatch.findMany.mockResolvedValue([
      { vendorKey: vendorMatchKey("Brand New Vendor"), sku: "03555", canonicalIngredientId: "ci_6x6" },
    ])
    db.invoiceLineItem.groupBy.mockResolvedValue([
      { productName: "Sugarcane Container", canonicalIngredientId: "ci_6x6", unit: "CS", sku: "03555" },
    ])
    const res = await matchNewLineItems("acc_1", ["inv_1"])
    expect(res).toMatchObject({ matchedByName: 0, unmatched: 1 })
  })

  it("leaves a name that two ingredients have shared for review", async () => {
    db.invoice.findMany.mockResolvedValue(invoiceWith([{ id: "li_1", sku: null, productName: "Fries" }]))
    db.invoiceLineItem.groupBy.mockResolvedValue([
      { productName: "Fries", canonicalIngredientId: "ci_fry", unit: "CS" },
      { productName: "FRIES", canonicalIngredientId: "ci_tray", unit: "CS" },
    ])
    const res = await matchNewLineItems("acc_1", ["inv_1"])
    expect(res).toMatchObject({ matchedByName: 0, unmatched: 1 })
    expect(db.invoiceLineItem.update).not.toHaveBeenCalled()
    expect(db.$executeRaw).not.toHaveBeenCalled()
  })

  it("leaves a bottle deposit alone even where an old link calls it a drink", async () => {
    db.invoice.findMany.mockResolvedValue(invoiceWith([{ id: "li_1", sku: "CRV5X24", productName: "CRV <25 OZ" }]))
    db.ingredientSkuMatch.findMany.mockResolvedValue([{ vendorKey: "brand new vendor", sku: "CRV5X24", canonicalIngredientId: "ci_water" }])
    db.invoiceLineItem.groupBy.mockResolvedValue([])
    expect(await matchNewLineItems("acc_1", ["inv_1"])).toMatchObject({ matchedBySku: 0, matchedByName: 0 })
  })

  it("still prefers a learned SKU match", async () => {
    db.invoice.findMany.mockResolvedValue(invoiceWith([{ id: "li_1", sku: "G299", productName: "Peppers Whole Yellow" }]))
    db.ingredientSkuMatch.findMany.mockResolvedValue([
      { vendorKey: "brand new vendor", sku: "G299", canonicalIngredientId: "ci_pepper" },
    ])
    db.invoiceLineItem.groupBy.mockResolvedValue([{ productName: "Peppers Whole Yellow", canonicalIngredientId: "ci_other" }])
    const res = await matchNewLineItems("acc_1", ["inv_1"])
    expect(res).toMatchObject({ matchedBySku: 1, matchedByName: 0 })
  })
})

describe("matchNewLineItems bulk write", () => {
  beforeEach(() => {
    for (const m of [db.invoice.findMany, db.ingredientSkuMatch.findMany, db.ingredientAlias.findMany, db.invoiceLineItem.groupBy, db.invoiceLineItem.update, db.$executeRaw]) m.mockReset()
    db.ingredientAlias.findMany.mockResolvedValue([])
    db.invoiceLineItem.groupBy.mockResolvedValue([])
    db.$executeRaw.mockResolvedValue(3)
  })

  it("links every matched line in one statement, not one UPDATE per line", async () => {
    db.invoice.findMany.mockResolvedValue(
      invoiceWith([
        { id: "li_1", sku: "A1", productName: "Buns" },
        { id: "li_2", sku: "B2", productName: "Beef" },
        { id: "li_3", sku: "C3", productName: "Cheese" },
        { id: "li_4", sku: "ZZ", productName: "Mystery" },
      ])
    )
    db.ingredientSkuMatch.findMany.mockResolvedValue([
      { vendorKey: "brand new vendor", sku: "A1", canonicalIngredientId: "ci_bun" },
      { vendorKey: "brand new vendor", sku: "B2", canonicalIngredientId: "ci_beef" },
      { vendorKey: "brand new vendor", sku: "C3", canonicalIngredientId: "ci_cheese" },
    ])
    const res = await matchNewLineItems("acc_1", ["inv_1"])
    expect(res).toMatchObject({ matchedBySku: 3, unmatched: 1 })
    expect(db.invoiceLineItem.update).not.toHaveBeenCalled()
    expect(db.$executeRaw).toHaveBeenCalledTimes(1)
    const values = rawValues()
    expect(values[0]).toBeInstanceOf(Date)
    expect(values.slice(1)).toEqual([
      "li_1", "ci_bun", "sku",
      "li_2", "ci_beef", "sku",
      "li_3", "ci_cheese", "sku",
    ])
    // Only still-unmatched lines are written: a hand match made meanwhile stands.
    const sqlText = (db.$executeRaw.mock.calls[0][0] as TemplateStringsArray).join("?")
    expect(sqlText).toContain(`"canonicalIngredientId" IS NULL`)
  })
})

describe("productNameKey", () => {
  it("ignores case, punctuation and spacing", () => {
    expect(productNameKey("  Syrup Coca-Cola  Zero ")).toBe("syrup coca cola zero")
  })
})

describe("linkEarlierLines (#577)", () => {
  const li = (id: string, o: Record<string, unknown> = {}) => ({
    id, lineNumber: 1, sku: "7790239", productName: "CUP PLAS PRTN TRANS 2OZ", unit: "CS", packSize: 12, unitSize: 200, unitSizeUom: "CT",
    canonicalIngredientId: null, invoice: { vendorName: "Sysco", status: "MATCHED", reviewReasons: null }, ...o,
  })
  const run = async (waiting: unknown[], linked: unknown[]) => {
    db.$executeRaw.mockReset().mockResolvedValue(1)
    db.invoiceLineItem.findMany.mockReset().mockResolvedValueOnce(waiting).mockResolvedValueOnce(linked)
    db.ingredientSkuMatch.findMany.mockReset().mockResolvedValue([{ vendorKey: vendorMatchKey("Sysco"), sku: "7790239", canonicalIngredientId: "ci_cup" }])
    return linkEarlierLines("acc_1")
  }
  const known = li("known", { canonicalIngredientId: "ci_cup", packSize: 1, unitSize: 2400 })

  it("links a line whose code was learned after its bill was read", async () => {
    expect(await run([li("early")], [known])).toBe(1)
    expect(rawValues().slice(1, 4)).toEqual(["early", "ci_cup", "sku"])
    for (const [q] of db.invoiceLineItem.findMany.mock.calls) expect(q.where.invoice.accountId).toBe("acc_1")
  })
  it("leaves a misread pack, another vendor's code and a doubted line alone", async () => {
    const doubted = { vendorName: "Sysco", status: "MATCHED", reviewReasons: [{ kind: "pack_shape", message: "", lineNumbers: [1] }] }
    const waiting = [li("a", { packSize: 40, unitSize: 46 }), li("b", { invoice: { vendorName: "KEVIDKO", status: "MATCHED", reviewReasons: null } }), li("c", { invoice: doubted }), li("d", { packSize: null, unitSize: null })]
    expect(await run(waiting, [known])).toBe(0)
    expect(db.$executeRaw).not.toHaveBeenCalled()
  })
})
