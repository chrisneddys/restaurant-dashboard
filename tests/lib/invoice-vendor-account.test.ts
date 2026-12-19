import { describe, expect, it } from "vitest"
import {
  checkVendorAccount,
  learnAccountStores,
  parseVendorAccount,
} from "@/lib/invoice-vendor-account"

const HW = "store-hollywood"
const VN = "store-vannuys"
const names: Record<string, string> = { [HW]: "Hollywood", [VN]: "Van Nuys" }
const name = (id: string) => names[id] ?? id

const hollywoodHistory = [
  { attachmentName: "INV-OpCo045-194561-1.pdf", storeId: HW, status: "MATCHED" },
  { attachmentName: "INV-OpCo045-194561-2.pdf", storeId: HW, status: "MATCHED" },
  { attachmentName: "INV-OpCo045-194561-3.pdf", storeId: HW, status: "APPROVED" },
  { attachmentName: "INV-OpCo045-194561-4.pdf", storeId: HW, status: "REVIEW" },
]

describe("parseVendorAccount", () => {
  it("reads Sysco's OpCo and customer number from the file name or subject", () => {
    expect(parseVendorAccount("INV-OpCo045-202208-145606278.pdf")).toEqual({ opco: "045", account: "202208" })
    expect(parseVendorAccount(null, "Sysco - INV-OpCo045-194561-9")).toEqual({ opco: "045", account: "194561" })
    expect(parseVendorAccount("invoice.pdf", "Vitco order")).toBeNull()
  })
})

describe("checkVendorAccount (#411)", () => {
  it("holds the first invoice of a new account whose address lands on a store with another account", () => {
    // The live case: Van Nuys's first Sysco invoice read with Hollywood's address.
    const learned = learnAccountStores([
      ...hollywoodHistory,
      // the misread itself, MATCHED once: must not teach 202208 = Hollywood
      { attachmentName: "INV-OpCo045-202208-145606278.pdf", storeId: HW, status: "MATCHED" },
    ])
    const out = checkVendorAccount(parseVendorAccount("INV-OpCo045-202208-1.pdf"), HW, learned, name)
    expect(out.kind).toBe("hold")
    if (out.kind === "hold") {
      expect(out.storeId).toBe(HW)
      expect(out.message).toContain("202208")
      expect(out.message).toContain("194561")
    }
  })

  it("holds when a known account's address points at another store", () => {
    const learned = learnAccountStores([
      ...hollywoodHistory,
      { attachmentName: "INV-OpCo045-202208-1.pdf", storeId: VN, status: "APPROVED" },
    ])
    const out = checkVendorAccount(parseVendorAccount("INV-OpCo045-202208-2.pdf"), HW, learned, name)
    expect(out).toMatchObject({ kind: "hold", storeId: HW })
    if (out.kind === "hold") expect(out.message).toMatch(/only ever delivered to Van Nuys/)
  })

  it("passes when the account and the address agree", () => {
    const learned = learnAccountStores(hollywoodHistory)
    expect(checkVendorAccount(parseVendorAccount("INV-OpCo045-194561-9.pdf"), HW, learned, name)).toEqual({ kind: "none" })
  })

  it("uses the account's store when no address matched", () => {
    const learned = learnAccountStores(hollywoodHistory)
    expect(checkVendorAccount(parseVendorAccount("INV-OpCo045-194561-9.pdf"), null, learned, name)).toEqual({
      kind: "use-account",
      storeId: HW,
    })
  })

  it("prefers the owner's approvals over the sync's matches", () => {
    const learned = learnAccountStores([
      { attachmentName: "INV-OpCo045-202208-1.pdf", storeId: HW, status: "MATCHED" },
      { attachmentName: "INV-OpCo045-202208-2.pdf", storeId: HW, status: "MATCHED" },
      { attachmentName: "INV-OpCo045-202208-1.pdf", storeId: VN, status: "APPROVED" },
    ])
    expect(learned.storeOf.get("045-202208")).toBe(VN)
  })

  it("says nothing for an account found at two stores, or with no account on the file", () => {
    const learned = learnAccountStores([
      { attachmentName: "INV-OpCo045-555-1.pdf", storeId: HW, status: "APPROVED" },
      { attachmentName: "INV-OpCo045-555-2.pdf", storeId: VN, status: "APPROVED" },
    ])
    expect(checkVendorAccount(parseVendorAccount("INV-OpCo045-555-3.pdf"), HW, learned, name)).toEqual({ kind: "none" })
    expect(checkVendorAccount(null, HW, learned, name)).toEqual({ kind: "none" })
  })

  it("passes a new account at a store with no history for that vendor", () => {
    const learned = learnAccountStores(hollywoodHistory)
    expect(checkVendorAccount(parseVendorAccount("INV-OpCo045-777-1.pdf"), VN, learned, name)).toEqual({ kind: "none" })
  })
})
