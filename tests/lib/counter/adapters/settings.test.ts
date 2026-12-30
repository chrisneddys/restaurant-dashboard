// Settings' loginEvent reads shipped with no tenant filter at all — every
// account's sign-in IPs and user agents in one list. LoginEvent has no
// relation to User, so the boundary is userId ∈ (this account's users).
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findMany: vi.fn() },
    store: { findMany: vi.fn() },
    alertPreference: { count: vi.fn() },
    loginEvent: { findMany: vi.fn(), count: vi.fn() },
    invite: { findMany: vi.fn() },
    $queryRaw: vi.fn(),
  },
}))

import { prisma } from "@/lib/prisma"
import { getSettingsSectionPromises } from "@/lib/counter/adapters/settings"

const asMock = (fn: unknown) => fn as ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  asMock(prisma.user.findMany).mockResolvedValue([
    { id: "u1", email: "a@x", name: "A", role: "OWNER", timezone: "UTC",
      notifyInvoices: false, notifyWeeklyReport: false, notifyAnomaly: false,
      ownedStores: [] },
  ])
  asMock(prisma.store.findMany).mockResolvedValue([])
  asMock(prisma.alertPreference.count).mockResolvedValue(0)
  asMock(prisma.loginEvent.findMany).mockResolvedValue([])
  asMock(prisma.loginEvent.count).mockResolvedValue(0)
  asMock(prisma.invite.findMany).mockResolvedValue([])
  asMock(prisma.$queryRaw).mockResolvedValue([{ role: "OWNER" }])
})

describe("loadSettings tenancy", () => {
  it("filters loginEvent reads to this account's users", async () => {
    const sections = getSettingsSectionPromises({ userId: "u1", accountId: "acct_ours" })
    await Promise.all(Object.values(sections))

    const findWhere = asMock(prisma.loginEvent.findMany).mock.calls[0][0].where
    expect(findWhere.userId).toEqual({ in: ["u1"] })

    // A removed person keeps their row, and is not one of the people who can sign in.
    expect(asMock(prisma.user.findMany).mock.calls[0][0].where).toEqual({ accountId: "acct_ours", removedAt: null })

    const countWhere = asMock(prisma.loginEvent.count).mock.calls[0][0].where
    expect(countWhere.userId).toEqual({ in: ["u1"] })
  })

  it("reads each person's stores off the one store read, not an `ownedStores` relation", async () => {
    asMock(prisma.store.findMany).mockResolvedValue([
      { id: "s1", name: "Hollywood", ownerId: "u1", isActive: true },
      { id: "s2", name: "Van Nuys", ownerId: "u2", isActive: true },
    ])
    const sections = getSettingsSectionPromises({ userId: "u1", accountId: "acct_ours" })
    await Promise.all(Object.values(sections))
    expect(asMock(prisma.store.findMany)).toHaveBeenCalledTimes(1)
    expect(asMock(prisma.store.findMany).mock.calls[0][0].where).toEqual({ accountId: "acct_ours" })
    expect(JSON.stringify(asMock(prisma.user.findMany).mock.calls[0][0].select)).not.toContain("ownedStores")
    const people = await sections.account
    if (people.status !== "ready") throw new Error("account")
    expect(people.data.rows.find((r) => r.label === "Stores you own")?.value).toBe("Hollywood")
  })
})
