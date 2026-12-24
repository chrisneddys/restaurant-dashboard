// Links & email: two reads when every store is set up, and the example email is the real one.
import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("@/lib/checks/setup", () => ({ ensureCheckSetup: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { store: { findMany: vi.fn() }, account: { findUnique: vi.fn() } } }))

import { prisma } from "@/lib/prisma"
import { DEFAULT_TEMPLATES } from "@/lib/checks/defaults"
import { ensureCheckSetup } from "@/lib/checks/setup"
import { getChecksLinksSectionPromises } from "@/lib/counter/adapters/checks-links"

const m = (fn: unknown) => fn as ReturnType<typeof vi.fn>
const now = new Date("2026-12-24T20:00:00Z")
const store = {
  id: "g", name: "Chris N Eddy's - Glendale", checkCode: "g-1",
  checkTemplates: DEFAULT_TEMPLATES.map((t) => ({ kind: t.kind, opensAtMin: 540, startMin: 990, dueAtMin: 1050, dueOverrides: null })),
}

beforeEach(() => {
  vi.clearAllMocks()
  m(prisma.store.findMany).mockResolvedValue([store])
  m(prisma.account.findUnique).mockResolvedValue({ checkReportEmails: ["a@x.com"], checkPhotoKeepDays: 90 })
})

describe("getChecksLinksSectionPromises", () => {
  it("reads the account's stores once and sets nothing up when they are ready", async () => {
    const s = await getChecksLinksSectionPromises({ accountId: "acct", now }).links
    expect(s.status).toBe("ready")
    expect(prisma.store.findMany).toHaveBeenCalledTimes(1)
    expect(m(prisma.store.findMany).mock.calls[0][0].where).toEqual({ accountId: "acct", isActive: true })
    expect(m(prisma.account.findUnique).mock.calls[0][0].where).toEqual({ id: "acct" })
    expect(ensureCheckSetup).not.toHaveBeenCalled()
    if (s.status !== "ready") return
    expect(s.data).toMatchObject({ reportEmails: ["a@x.com"], photoKeepDays: 90, today: "2026-12-24" })
    expect(s.data.stores[0].link).toMatch(/\/checks\/g-1$/)
    expect(s.data.stores[0].qr.cells).toHaveLength(s.data.stores[0].qr.size ** 2)
    expect(s.data.stores[0].windows).toHaveLength(2)
    expect(s.data.example.subject).toContain("Glendale")
    expect(s.data.example.html).toContain("We are low on degreaser")
  })

  it("sets up only the store that is missing its code, then reads again", async () => {
    m(prisma.store.findMany).mockResolvedValueOnce([store, { ...store, id: "h", checkCode: null }])
    await getChecksLinksSectionPromises({ accountId: "acct", now }).links
    expect(m(ensureCheckSetup).mock.calls).toEqual([["h"]])
    expect(prisma.store.findMany).toHaveBeenCalledTimes(2)
  })
})
