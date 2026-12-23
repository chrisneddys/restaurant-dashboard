import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/counter/adapters/person-read", () => ({
  resolvePerson: async (_: string, id: string) => (id === "harri-7" ? { id, name: "Ana Maria Lopez", first: "Ana" } : null),
}))
// The vendor adapter opens the database when it loads, and CI has none.
vi.mock("@/lib/counter/adapters/vendor", () => ({
  getVendorName: async (id: string) => (id === "sysco" ? { name: "Sysco" } : null),
}))

import { describeOpenRecord, openRecordRef, pointsAtRecord, recordKey } from "@/lib/chat/open-record"

const stores = [{ id: "s1", name: "Glendale" }]

describe("openRecordRef", () => {
  it.each([
    ["/dashboard/invoices/inv_1", { kind: "invoice", id: "inv_1" }],
    ["/m/invoices/inv_1", { kind: "invoice", id: "inv_1" }],
    ["/dashboard/labor/people/harri-7", { kind: "person", id: "harri-7" }],
    ["/dashboard/operations/vendors/Sysco%20LA", { kind: "vendor", id: "Sysco LA" }],
    ["/dashboard/stores/s1/day?date=2026-12-20", { kind: "day", id: "s1", day: "2026-12-20" }],
    ["/dashboard/checks/task?store=s1&kind=OPENING&day=2026-12-20", { kind: "check", id: "s1", check: "OPENING", day: "2026-12-20" }],
  ])("reads %s", (at, want) => expect(openRecordRef(at)).toEqual(want))

  it.each([
    null,
    7,
    "",
    "https://x.test/dashboard/invoices/a",
    "/dashboard/invoices",
    "/dashboard/invoices/a/b",
    "/dashboard/invoices/all",
    "/dashboard/invoices/%E0%A4%A",
    "/dashboard/invoices/a'; drop",
    "/dashboard/stores/s1",
    "/dashboard/stores/s1/day",
  ])("is null for %s", (at) => expect(openRecordRef(at)).toBeNull())

  it("keys two records apart", () => {
    expect(recordKey(openRecordRef("/dashboard/invoices/a"))).not.toBe(recordKey(openRecordRef("/dashboard/invoices/b")))
  })
})

describe("describeOpenRecord", () => {
  it("looks the row up inside the account and names it", async () => {
    const findFirst = vi.fn(async () => ({
      vendorName: 'Vitco\n"Foods"',
      invoiceNumber: "123",
      invoiceDate: new Date("2026-12-22T00:00:00Z"),
      totalAmount: 952.71,
      storeId: "s1",
    }))
    const line = await describeOpenRecord({ kind: "invoice", id: "inv_1" }, { accountId: "acc", prisma: { invoice: { findFirst } } as never, stores })
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "inv_1", accountId: "acc" } }))
    expect(line).toContain("invoice 123 from Vitco 'Foods', dated 2026-12-22, total $952.71, Glendale")
    expect(line).not.toContain("\n")
  })

  it("gives a person as first name and last initial", async () => {
    const line = await describeOpenRecord({ kind: "person", id: "harri-7" }, { accountId: "acc", prisma: {} as never, stores })
    expect(line).toContain("Ana L")
    expect(line).not.toContain("Lopez")
  })

  it("names a vendor the way its page does, and only one it has", async () => {
    const look = { accountId: "acc", prisma: {} as never, stores }
    expect(await describeOpenRecord({ kind: "vendor", id: "sysco" }, look)).toContain("the vendor Sysco")
    expect(await describeOpenRecord({ kind: "vendor", id: "nobody" }, look)).toBeNull()
  })

  it("says nothing about a store or row that is not the account's", async () => {
    const look = { accountId: "acc", prisma: { invoice: { findFirst: async () => null } } as never, stores }
    expect(await describeOpenRecord({ kind: "invoice", id: "x" }, look)).toBeNull()
    expect(await describeOpenRecord({ kind: "day", id: "other", day: "2026-12-20" }, look)).toBeNull()
  })
})

it("knows a question that leans on the open record", () => {
  expect(pointsAtRecord("How much was this?")).toBe(true)
  expect(pointsAtRecord("what is the total")).toBe(true)
  expect(pointsAtRecord("how did we do this week")).toBe(false)
  expect(pointsAtRecord("sales at Glendale yesterday")).toBe(false)
})
