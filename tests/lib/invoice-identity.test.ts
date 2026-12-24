import { describe, it, expect, vi, beforeEach } from "vitest"

const findMany = vi.fn()
vi.mock("@/lib/prisma", () => ({ prisma: { invoice: { findMany: (...a: unknown[]) => findMany(...a) } } }))

import { anyVendorIdentityKey, invoiceIdentityKey, loadInvoiceIdentities } from "@/lib/invoice-identity"

describe("invoiceIdentityKey", () => {
  const bill = {
    vendorName: "KEVIDKO",
    invoiceNumber: "378460",
    totalAmount: 299.43,
    isReturn: false,
    storeId: "store_vn",
    invoiceDate: new Date("2026-10-12T00:00:00Z"),
  }

  it("is the same for the bill and its payment-receipt copy", () => {
    expect(invoiceIdentityKey(bill)).toBe(invoiceIdentityKey({ ...bill, vendorName: "Kevidko" }))
  })

  it("folds vendor spellings the way SKU matching does", () => {
    const a = invoiceIdentityKey({ ...bill, vendorName: "Sysco" })
    expect(a).toBe(invoiceIdentityKey({ ...bill, vendorName: "Sysco Los Angeles, Inc." }))
  })

  it("is the same for one Premier bill read under two spellings of the vendor", () => {
    // Premier 2357685 (2026-11-19, $2,199.31) was stored twice, 80 ms apart,
    // from two emails whose PDFs were read with different vendor names.
    const premier = { ...bill, invoiceNumber: "2357685", totalAmount: 2199.31 }
    const a = invoiceIdentityKey({ ...premier, vendorName: "Premier Meat Company" })
    expect(a).toBe(invoiceIdentityKey({ ...premier, vendorName: "Premier Meats & Crystal Bay" }))
    expect(a).toBe(invoiceIdentityKey({ ...premier, vendorName: "Wayne Provision Co. dba Premier" }))
    expect(a).not.toBe(invoiceIdentityKey({ ...premier, vendorName: "Premier Deli Services, Inc." }))
  })

  it("keeps a credit memo that reuses the bill's number apart", () => {
    expect(invoiceIdentityKey({ ...bill, totalAmount: -40 })).not.toBe(invoiceIdentityKey(bill))
    expect(invoiceIdentityKey({ ...bill, isReturn: true })).not.toBe(invoiceIdentityKey(bill))
  })

  it("keeps the same number and total at another store or on another day apart", () => {
    expect(invoiceIdentityKey({ ...bill, storeId: "store_gl" })).not.toBe(invoiceIdentityKey(bill))
    expect(invoiceIdentityKey({ ...bill, invoiceDate: new Date("2026-10-19T00:00:00Z") })).not.toBe(
      invoiceIdentityKey(bill)
    )
  })

  it("has nothing to go on without a real invoice number", () => {
    expect(invoiceIdentityKey({ ...bill, invoiceNumber: "  " })).toBeNull()
    expect(invoiceIdentityKey({ ...bill, invoiceNumber: null })).toBeNull()
    expect(invoiceIdentityKey({ ...bill, invoiceNumber: "001" })).toBeNull()
    expect(invoiceIdentityKey({ ...bill, invoiceNumber: "unknown" })).toBeNull()
  })
})

describe("loadInvoiceIdentities", () => {
  beforeEach(() => findMany.mockReset())

  it("reads only this account's invoices with those numbers", async () => {
    const stored = {
      vendorName: "KEVIDKO",
      invoiceNumber: "378460",
      totalAmount: 299.43,
      isReturn: false,
      storeId: "store_vn",
      invoiceDate: new Date("2026-10-12T00:00:00Z"),
    }
    findMany.mockResolvedValue([stored])
    const keys = await loadInvoiceIdentities("acc_1", ["378460", "378460", null, ""])
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { accountId: "acc_1", invoiceNumber: { in: ["378460"] } } })
    )
    expect(keys.has(invoiceIdentityKey({ ...stored, vendorName: "kevidko" })!)).toBe(true)
  })

  it("also matches an undated copy of a stored bill, dated by its own email", async () => {
    // Vitco credits print no date; the sync dates each copy by its email, so
    // two copies would carry two dates. The dateless key is what they share.
    const stored = {
      vendorName: "Vitco Foodservice",
      invoiceNumber: "323469-0A",
      totalAmount: -118.71,
      isReturn: false,
      storeId: "store_hw",
      invoiceDate: new Date("2026-09-03T00:00:00Z"),
    }
    findMany.mockResolvedValue([stored])
    const keys = await loadInvoiceIdentities("acc_1", ["323469-0A"])
    expect(keys.has(invoiceIdentityKey({ ...stored, invoiceDate: null })!)).toBe(true)
  })

  // Cheese bill 903818 (2026-12-22) was stored twice, read under two vendors.
  const cheese = {
    vendorName: "Boar's Head",
    invoiceNumber: "903818",
    totalAmount: 812.5,
    isReturn: false,
    storeId: "store_hw",
    invoiceDate: new Date("2026-12-22T00:00:00Z"),
    status: "MATCHED",
  }
  const copy = { ...cheese, vendorName: "Premier Deli Services, Inc." }

  it("knows one bill read under two vendor names", async () => {
    findMany.mockResolvedValue([cheese])
    const keys = await loadInvoiceIdentities("acc_1", ["903818"])
    expect(keys.has(invoiceIdentityKey(copy)!)).toBe(false)
    expect(keys.has(anyVendorIdentityKey(copy)!)).toBe(true)
    for (const other of [
      { ...copy, totalAmount: 812.51 },
      { ...copy, storeId: "store_gl" },
      { ...copy, isReturn: true },
      { ...copy, invoiceDate: new Date("2026-12-23T00:00:00Z") },
    ])
      expect(keys.has(anyVendorIdentityKey(other)!)).toBe(false)
  })

  it("needs a printed date, a store and a total before it ignores the vendor", () => {
    expect(anyVendorIdentityKey({ ...copy, invoiceDate: null })).toBeNull()
    expect(anyVendorIdentityKey({ ...copy, storeId: null })).toBeNull()
    expect(anyVendorIdentityKey({ ...copy, totalAmount: 0 })).toBeNull()
  })

  it("does not call a bill a copy of a rejected one under another vendor", async () => {
    findMany.mockResolvedValue([{ ...cheese, status: "REJECTED" }])
    const keys = await loadInvoiceIdentities("acc_1", ["903818"])
    expect(keys.has(anyVendorIdentityKey(copy)!)).toBe(false)
  })

  it("skips the query when no invoice has a number", async () => {
    expect((await loadInvoiceIdentities("acc_1", [null])).size).toBe(0)
    expect(findMany).not.toHaveBeenCalled()
  })
})
