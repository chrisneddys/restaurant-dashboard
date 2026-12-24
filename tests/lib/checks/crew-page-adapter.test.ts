// Crew & PINs: everyone in one round of reads, and one person at two stores shown once.
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/account-stores", () => ({ getAccountStores: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { crewMember: { findMany: vi.fn() }, $queryRaw: vi.fn() } }))

import { getAccountStores } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"
import { getChecksCrewPageSectionPromises } from "@/lib/counter/adapters/checks-crew"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const now = new Date("2026-12-24T20:00:00Z") // noon in Los Angeles
const day = (d: string) => new Date(`${d}T00:00:00Z`)
const row = (o: Record<string, unknown>) => ({
  id: "c1", storeId: "g", source: "HARRI", harriUserId: 1, firstName: "Kevin", lastName: "Brown", email: null, phone: null,
  pin: "4829", active: true, canCount: false, inactiveReason: null, pinEmailedAt: null, createdAt: day("2026-10-01"), ...o,
})

beforeEach(() => {
  vi.clearAllMocks()
  m(getAccountStores).mockResolvedValue([
    { id: "g", name: "Chris N Eddy's - Glendale", checkCode: "g-1" },
    { id: "h", name: "Chris N Eddy's - Hollywood", checkCode: null },
  ])
  m(prisma.crewMember.findMany).mockResolvedValue([])
  m(prisma.$queryRaw).mockResolvedValue([])
})

async function load() {
  const s = await getChecksCrewPageSectionPromises({ accountId: "acct", now }).crew
  if (s.status !== "ready") throw new Error(`section is ${s.status}`)
  return s.data
}

describe("getChecksCrewPageSectionPromises", () => {
  it("asks each question once for the whole account, every one scoped to it", async () => {
    await load()
    expect(getAccountStores).toHaveBeenCalledExactlyOnceWith("acct")
    expect(prisma.crewMember.findMany).toHaveBeenCalledTimes(1)
    expect(m(prisma.crewMember.findMany).mock.calls[0][0].where.store.accountId).toBe("acct")
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(2)
    for (const [sql, ...values] of m(prisma.$queryRaw).mock.calls) {
      expect(sql.join("?")).toContain('"accountId" = ?')
      expect(values).toContain("acct")
    }
  })

  it("shows one person at two stores once, with each PIN, and counts a check from either", async () => {
    m(prisma.crewMember.findMany).mockResolvedValue([
      row({}),
      row({ id: "c2", storeId: "h", pin: "7391", phone: "+13105550199" }),
      row({ id: "c3", harriUserId: null, source: "MANUAL" }),
    ])
    m(prisma.$queryRaw)
      .mockResolvedValueOnce([
        { id: "c1", kind: "MORNING", last: day("2026-12-20"), days: [day("2026-12-20")] },
        { id: "c2", kind: "EVENING", last: day("2026-12-23"), days: [day("2026-12-20"), day("2026-12-23")] },
      ])
      .mockResolvedValueOnce([])
    const d = await load()
    expect(d.people).toHaveLength(2)
    const [kevin, byHand] = d.people
    expect(kevin.spots.map((s) => [s.store, s.pin])).toEqual([["Glendale", "4829"], ["Hollywood", "7391"]])
    expect(kevin).toMatchObject({ phone: "+13105550199", last: "Last night", mornings: ["2026-12-20"], nights: ["2026-12-20", "2026-12-23"] })
    expect(byHand).toMatchObject({ fromHarri: false, last: null, longAgo: false })
    expect(d.days).toHaveLength(14)
    expect([d.days[0], d.days.at(-1)]).toEqual(["2026-12-11", "2026-12-24"])
  })

  it("marks someone Harri sent this week as new until their first check", async () => {
    m(prisma.crewMember.findMany).mockResolvedValue([
      row({ createdAt: day("2026-12-22") }),
      row({ id: "c2", harriUserId: 2, createdAt: day("2026-12-01") }),
      row({ id: "c3", harriUserId: 3, createdAt: day("2026-12-22") }),
    ])
    m(prisma.$queryRaw).mockResolvedValueOnce([{ id: "c3", kind: "MORNING", last: day("2026-12-23"), days: [day("2026-12-23")] }]).mockResolvedValueOnce([])
    expect((await load()).people.map((p) => p.isNew)).toEqual([true, false, false])
  })

  it("takes the later of the crew list change and the last good check as when Harri was asked", async () => {
    m(prisma.$queryRaw).mockResolvedValueOnce([]).mockResolvedValueOnce([
      { id: "g", linked: true, roster: new Date("2026-12-20T00:00:00Z"), run: new Date("2026-12-24T19:30:00Z") },
      { id: "h", linked: false, roster: null, run: null },
    ])
    expect((await load()).harri).toEqual([
      { storeId: "g", linked: true, checkedMinAgo: 30 },
      { storeId: "h", linked: false, checkedMinAgo: null },
    ])
  })
})
