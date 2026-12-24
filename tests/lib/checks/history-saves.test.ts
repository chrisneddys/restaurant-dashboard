import { beforeEach, describe, expect, it, vi } from "vitest"

const h = vi.hoisted(() => ({ session: vi.fn(), count: vi.fn(), updateMany: vi.fn(), part: vi.fn() }))
vi.mock("@/lib/prisma", () => ({ prisma: { checkMark: { count: h.count, updateMany: h.updateMany } } }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: (r: string) => r === "OWNER" }))
vi.mock("@/lib/auth-scope", () => ({ getSession: h.session }))
vi.mock("next-auth", () => ({ getServerSession: h.session }))
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn() } }))
vi.mock("@/lib/rate-limit", () => ({ rateLimit: async () => null, RATE_LIMIT_TIERS: {} }))
vi.mock("@/lib/counter/adapters/checks-history", () => ({ loadHistoryPart: h.part }))

import { NextRequest } from "next/server"
import { GET } from "@/app/api/checks/history/[part]/route"
import { setNoteFixed } from "@/lib/counter/actions/checks-history"

const owner = { user: { accountId: "acct", role: "OWNER", name: "Chris" } }
beforeEach(() => {
  vi.clearAllMocks()
  h.session.mockResolvedValue(owner)
})

describe("Fixed on a crew note", () => {
  it("marks every tick with those words, in the caller's account only", async () => {
    h.count.mockResolvedValue(2)
    expect(await setNoteFixed({ markIds: ["a", "b", "a"], fixed: true })).toEqual({ ok: true })
    const { where, data } = h.updateMany.mock.calls[0][0]
    expect(where).toMatchObject({ id: { in: ["a", "b"] }, store: { accountId: "acct" } })
    expect(data).toEqual({ fixedAt: expect.any(Date), fixedBy: "Chris" })
  })
  it("undo clears it", async () => {
    h.count.mockResolvedValue(1)
    await setNoteFixed({ markIds: ["a"], fixed: false })
    expect(h.updateMany.mock.calls[0][0].data).toEqual({ fixedAt: null, fixedBy: null })
  })
  it("saves nothing when one tick is not the account's, or for anyone but an owner", async () => {
    h.count.mockResolvedValue(1)
    expect((await setNoteFixed({ markIds: ["a", "theirs"], fixed: true })).ok).toBe(false)
    h.session.mockResolvedValue({ user: { ...owner.user, role: "MANAGER" } })
    expect((await setNoteFixed({ markIds: ["a"], fixed: true })).ok).toBe(false)
    h.session.mockResolvedValue(null)
    expect((await setNoteFixed({ markIds: ["a"], fixed: true })).ok).toBe(false)
    expect(h.updateMany).not.toHaveBeenCalled()
  })
})

describe("GET /api/checks/history/<part>", () => {
  const get = (part: string) => GET(new NextRequest(`http://x/api/checks/history/${part}?month=2026-12`), { params: Promise.resolve({ part }) })
  it("is for signed-in owners", async () => {
    h.session.mockResolvedValue(null)
    expect((await get("month")).status).toBe(401)
    h.session.mockResolvedValue({ user: { ...owner.user, role: "MANAGER" } })
    expect((await get("month")).status).toBe(403)
    expect(h.part).not.toHaveBeenCalled()
  })
  it("reads the caller's account and is never stored on the way", async () => {
    h.part.mockResolvedValue({ month: "2026-12" })
    const r = await get("month")
    expect(r.status).toBe(200)
    expect(r.headers.get("cache-control")).toBe("no-store")
    expect(h.part).toHaveBeenCalledWith("month", expect.any(URLSearchParams), expect.objectContaining({ accountId: "acct" }))
  })
  it("answers plainly when there is nothing or it breaks", async () => {
    h.part.mockResolvedValue(null)
    expect((await get("nope")).status).toBe(404)
    h.part.mockRejectedValue(new Error("db"))
    expect((await get("month")).status).toBe(500)
  })
})
