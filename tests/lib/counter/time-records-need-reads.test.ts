// Time records that need fixing read each alert's store name off the request's
// one store read, not through a `store` relation (a second Store query).
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    harriTimekeepingAlert: { findMany: vi.fn() },
    store: { findMany: vi.fn() },
  },
}))

import { prisma } from "@/lib/prisma"
import { loadTimeRecordsNeed } from "@/lib/counter/labor-leaks"
import { MISSED_CLOCK_IN_CODES } from "@/lib/counter/time-records"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  m(prisma.store.findMany).mockResolvedValue([
    { id: "s1", name: "Chris N Eddys - Hollywood", isActive: true },
    { id: "s2", name: "Chris N Eddys - Van Nuys", isActive: true },
  ])
})

describe("loadTimeRecordsNeed reads", () => {
  it("makes one alert read scoped to the account and one store read, and names stores from it", async () => {
    const code = [...MISSED_CLOCK_IN_CODES][0]
    m(prisma.harriTimekeepingAlert.findMany).mockResolvedValue([
      { alertCode: code, storeId: "s1" },
      { alertCode: code, storeId: "s1" },
      { alertCode: code, storeId: "s2" },
    ])
    const r = await loadTimeRecordsNeed({ accountId: "acct", storeId: null, today: new Date("2026-12-14T20:00:00Z") })
    expect(m(prisma.harriTimekeepingAlert.findMany)).toHaveBeenCalledTimes(1)
    const args = m(prisma.harriTimekeepingAlert.findMany).mock.calls[0][0]
    expect(args.where.store).toEqual({ accountId: "acct" })
    expect(JSON.stringify(args.select)).not.toContain("name")
    expect(m(prisma.store.findMany)).toHaveBeenCalledTimes(1)
    expect(m(prisma.store.findMany).mock.calls[0][0].where).toEqual({ accountId: "acct" })
    expect(JSON.stringify(r)).toContain("Hollywood")
    expect(JSON.stringify(r)).toContain("Van Nuys")
  })
})
