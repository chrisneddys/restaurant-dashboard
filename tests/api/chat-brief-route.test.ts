import { describe, it, expect, vi, beforeEach } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({ authOptions: {}, hasOwnerAccess: (r: string) => r === "OWNER" }))
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => null), RATE_LIMIT_TIERS: { moderate: {} } }))
vi.mock("@/lib/chat/prisma-chat", () => ({ chatPrisma: {} }))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }))
const getBusinessBrief = vi.fn()
vi.mock("@/lib/chat/brief", () => ({ getBusinessBrief: (...a: unknown[]) => getBusinessBrief(...a) }))

import { getServerSession } from "next-auth"
import { GET } from "@/app/api/chat/brief/route"

const card = (id: string, tone: string) => ({ id, value: "$1", label: "L", sub: "S", tone, question: "Q?" })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getServerSession).mockResolvedValue({ user: { id: "u1", accountId: "acct-A", role: "OWNER" } } as never)
  getBusinessBrief.mockResolvedValue({
    brief: { asOf: "2026-12-16T19:00:00.000Z", cards: [card("a", "good"), card("b", "bad"), card("c", "neutral"), card("d", "good")] },
    state: "fresh",
    waitedMs: 1,
  })
})

describe("GET /api/chat/brief", () => {
  it("returns exactly { asOf, items[3] } in the agreed shape, for the session's account", async () => {
    const res = await GET(new Request("http://x/api/chat/brief"))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(Object.keys(body).sort()).toEqual(["asOf", "items"])
    expect(body.asOf).toBe("2026-12-16T19:00:00.000Z")
    expect(body.items).toHaveLength(3)
    expect(body.items[0]).toEqual({ id: "a", value: "$1", label: "L", sub: "S", tone: "good", question: "Q?" })
    expect(getBusinessBrief.mock.calls[0][0]).toBe("acct-A")
    expect(res.headers.get("cache-control")).toBe("private, no-store")
  })

  it("401 without a session, 403 for a non-owner", async () => {
    vi.mocked(getServerSession).mockResolvedValueOnce(null as never)
    expect((await GET(new Request("http://x/api/chat/brief"))).status).toBe(401)
    vi.mocked(getServerSession).mockResolvedValueOnce({ user: { id: "u2", accountId: "acct-A", role: "STAFF" } } as never)
    expect((await GET(new Request("http://x/api/chat/brief"))).status).toBe(403)
    expect(getBusinessBrief).not.toHaveBeenCalled()
  })

  it("503 when the brief cannot be built", async () => {
    getBusinessBrief.mockRejectedValueOnce(new Error("db down"))
    expect((await GET(new Request("http://x/api/chat/brief"))).status).toBe(503)
  })
})
