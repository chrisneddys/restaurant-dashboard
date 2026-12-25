import { beforeEach, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ role: "OWNER", upsert: vi.fn(), bill: vi.fn(), kept: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { invoice: { findMany: h.bill }, vendorLeadTime: { upsert: h.upsert, findMany: h.kept } } }))
vi.mock("@/lib/auth", () => ({ hasOwnerAccess: (r: string) => r === "OWNER" }))
vi.mock("@/lib/auth-scope", () => ({ getSession: vi.fn(async () => ({ user: { role: h.role, accountId: "a1" } })) }))
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }))

import { saveVendorDays } from "@/lib/counter/actions/vendor-days"

beforeEach(() => {
  vi.clearAllMocks()
  h.role = "OWNER"
  h.bill.mockResolvedValue([{ vendorName: "SYSCO LOS ANGELES" }, { vendorName: "VITCO FOOD SERVICE" }, { vendorName: "ACME FOODS" }])
  h.kept.mockResolvedValue([])
})

it("keeps the days under the vendor's one name, marked as typed", async () => {
  expect(await saveVendorDays({ vendor: "SYSCO LOS ANGELES", days: 2 })).toEqual({ ok: true })
  const call = h.upsert.mock.calls[0][0]
  expect(call.where).toEqual({ accountId_vendorNameNormalized: { accountId: "a1", vendorNameNormalized: "Sysco" } })
  expect(call.create).toMatchObject({ accountId: "a1", medianLeadDays: 2, sampleSize: 0 })
})

it("knows a vendor by any of its spellings, and keeps one row for it", async () => {
  expect(await saveVendorDays({ vendor: "Vitco Foodservice", days: 2 })).toEqual({ ok: true })
  h.kept.mockResolvedValueOnce([{ vendorNameNormalized: "ACME FOODS" }])
  expect(await saveVendorDays({ vendor: "Acme Foods", days: 1 })).toEqual({ ok: true })
  expect(h.upsert.mock.calls[1][0].where.accountId_vendorNameNormalized.vendorNameNormalized).toBe("ACME FOODS")
})

it("refuses a number that is not whole days, an unknown vendor, and a person who is not an owner", async () => {
  for (const days of [NaN, -1, 1.5, 31]) expect((await saveVendorDays({ vendor: "Sysco", days })).ok).toBe(false)
  expect((await saveVendorDays({ vendor: "Nobody", days: 2 })).ok).toBe(false)
  h.role = "MANAGER"
  expect((await saveVendorDays({ vendor: "Sysco", days: 2 })).ok).toBe(false)
  expect(h.upsert).not.toHaveBeenCalled()
})
