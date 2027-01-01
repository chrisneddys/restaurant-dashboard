import { describe, it, expect, vi, beforeEach } from "vitest"

const findMany = vi.fn()
vi.mock("@/lib/prisma", () => ({ prisma: { invoice: { findMany: (...a: unknown[]) => findMany(...a) } } }))

import { anyVendorIdentityKey, correctedOriginal, invoiceIdentityKey, loadBillsByNumber, loadInvoiceIdentities } from "@/lib/invoice-identity"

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

describe("junk mail", () => {
  it("is never an original a real bill could be a copy of", async () => {
    const row = { vendorName: "Sysco", invoiceNumber: "900100", totalAmount: 50, isReturn: false, storeId: "s", invoiceDate: new Date("2026-12-01T00:00:00Z"), status: "REJECTED" }
    findMany.mockResolvedValue([{ ...row, reviewReasons: [{ kind: "junk_mail", message: "" }] }])
    expect((await loadInvoiceIdentities("acc_1", ["900100"])).size).toBe(0)
    findMany.mockResolvedValue([{ ...row, reviewReasons: [{ kind: "duplicate_bill", message: "" }] }])
    expect((await loadInvoiceIdentities("acc_1", ["900100"])).size).toBeGreaterThan(0)
  })
})

describe("a bill held for its sender", () => {
  it("is no original either, until the owner approves it", async () => {
    const row = { id: "x", vendorName: "Sysco", invoiceNumber: "900100", totalAmount: 50, isReturn: false, storeId: "s", invoiceDate: new Date("2026-12-01T00:00:00Z"), lineItems: [], reviewReasons: [{ kind: "new_sender", message: "" }] }
    for (const [status, n] of [["REVIEW", 0], ["APPROVED", 1]] as const) {
      findMany.mockResolvedValue([{ ...row, status }])
      expect((await loadInvoiceIdentities("acc_1", ["900100"])).size > 0).toBe(n === 1)
      expect(await loadBillsByNumber("acc_1", ["900100"])).toHaveLength(n)
    }
  })
})

describe("correctedOriginal (#555)", () => {
  const lines = (...n: Array<number | null>) => n.map((extendedPrice) => ({ extendedPrice }))
  const first = {
    id: "inv_1", vendorName: "KEVIDKO", invoiceNumber: "382546", totalAmount: 100, isReturn: false,
    storeId: "store_vn", invoiceDate: new Date("2026-12-10T00:00:00Z"), lineItems: lines(40, 30, 20, 10),
  }
  const copy = { ...first, totalAmount: 90, lineItems: lines(40, 30, 20) }

  it("finds the bill a copy with another total corrects, vendor spelling aside", () => {
    expect(correctedOriginal({ ...copy, vendorName: "Kevidko" }, [first])?.id).toBe("inv_1")
  })

  it("leaves the same total to the duplicate check", () => {
    expect(correctedOriginal({ ...first }, [first])).toBeNull()
  })

  it("keeps bills that only share a number apart", () => {
    // Mostly different lines, counted against whichever copy has more.
    expect(correctedOriginal({ ...copy, lineItems: lines(40, 7, 8, 9) }, [first])).toBeNull()
    expect(correctedOriginal({ ...copy, lineItems: lines(40) }, [first])).toBeNull()
    expect(correctedOriginal({ ...copy, storeId: "store_gl" }, [first])).toBeNull()
    expect(correctedOriginal({ ...copy, invoiceDate: new Date("2026-12-17T00:00:00Z") }, [first])).toBeNull()
    expect(correctedOriginal({ ...copy, vendorName: "Sysco" }, [first])).toBeNull()
  })

  it("never takes a credit for a copy of its bill", () => {
    expect(correctedOriginal({ ...copy, isReturn: true }, [first])).toBeNull()
  })

  it("does not guess with no printed date, store, number or line amounts", () => {
    expect(correctedOriginal({ ...copy, invoiceDate: null }, [first])).toBeNull()
    expect(correctedOriginal({ ...copy, storeId: null }, [{ ...first, storeId: null }])).toBeNull()
    expect(correctedOriginal({ ...copy, invoiceNumber: "001" }, [{ ...first, invoiceNumber: "001" }])).toBeNull()
    expect(correctedOriginal({ ...copy, lineItems: lines(null, 0) }, [{ ...first, lineItems: lines(null, 0) }])).toBeNull()
  })

  it("only looks at this account's counted bills", async () => {
    findMany.mockResolvedValue([])
    await loadBillsByNumber("acc_1", ["382546", "382546", null, " "])
    expect(findMany.mock.calls.at(-1)![0].where).toEqual({ accountId: "acc_1", invoiceNumber: { in: ["382546"] }, status: { not: "REJECTED" } })
  })
})
