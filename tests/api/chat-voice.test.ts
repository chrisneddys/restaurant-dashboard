/*
 * The voice routes: the session route mints an OpenAI client secret only for
 * a signed-in owner under the rate limit and spend cap, with the account's own
 * names as hints, and never leaks the API key; the usage route prices what
 * the browser reports itself.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"

vi.mock("next-auth", () => ({ getServerSession: vi.fn() }))
vi.mock("@/lib/auth", () => ({
  authOptions: {},
  hasOwnerAccess: (r: string) => r === "OWNER" || r === "DEVELOPER",
}))
vi.mock("@/lib/rate-limit", () => ({ rateLimit: vi.fn(async () => null), RATE_LIMIT_TIERS: { moderate: {} } }))
vi.mock("@/lib/prisma", () => ({ prisma: {} }))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock("@/lib/chat/spend-cap", () => ({ checkDailyBudget: vi.fn() }))
vi.mock("@/lib/chat/voice/vocabulary", () => ({ loadVoiceVocabulary: vi.fn() }))
vi.mock("@/lib/monitoring/ai-usage", () => ({ recordAiUsage: vi.fn(async () => "ev") }))

import { getServerSession } from "next-auth"
import { rateLimit } from "@/lib/rate-limit"
import { checkDailyBudget } from "@/lib/chat/spend-cap"
import { loadVoiceVocabulary } from "@/lib/chat/voice/vocabulary"
import { recordAiUsage } from "@/lib/monitoring/ai-usage"
import { POST as session } from "@/app/api/chat/voice/session/route"
import { POST as usage } from "@/app/api/chat/voice/usage/route"

const fetchMock = vi.fn()
const req = (url: string, body?: unknown) =>
  new Request(`http://x${url}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal("fetch", fetchMock)
  vi.stubEnv("OPENAI_API_KEY", "sk-test-secret")
  vi.mocked(getServerSession).mockResolvedValue({ user: { id: "u1", accountId: "acct-A", role: "OWNER" } } as never)
  vi.mocked(checkDailyBudget).mockResolvedValue({ overBudget: false, spentUsd: 0, budgetUsd: 25 })
  vi.mocked(loadVoiceVocabulary).mockResolvedValue(["Hollywood", "Glendale", "Carne Asada Burrito"])
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ value: "ek_123", expires_at: 1_900_000_000, session: {} }), { status: 200 }),
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe("POST /api/chat/voice/session", () => {
  it("401 when signed out, 403 for a non-owner, without calling OpenAI", async () => {
    vi.mocked(getServerSession).mockResolvedValueOnce(null as never)
    expect((await session(req("/api/chat/voice/session"))).status).toBe(401)
    vi.mocked(getServerSession).mockResolvedValueOnce({ user: { id: "u2", accountId: "a", role: "CREW" } } as never)
    expect((await session(req("/api/chat/voice/session"))).status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("returns the rate limiter's refusal", async () => {
    vi.mocked(rateLimit).mockResolvedValueOnce(new Response(null, { status: 429 }) as never)
    expect((await session(req("/api/chat/voice/session"))).status).toBe(429)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("refuses over the daily budget before minting anything", async () => {
    vi.mocked(checkDailyBudget).mockResolvedValue({ overBudget: true, spentUsd: 30, budgetUsd: 25 })
    const res = await session(req("/api/chat/voice/session"))
    expect(res.status).toBe(429)
    expect(((await res.json()) as { error: string }).error).toBe("daily_budget_reached")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(checkDailyBudget).toHaveBeenCalledWith("acct-A")
  })

  it("mints a secret scoped to this account's names, no-store, key never returned", async () => {
    const res = await session(req("/api/chat/voice/session"))
    expect(res.status).toBe(200)
    expect(res.headers.get("Cache-Control")).toBe("no-store")
    const body = (await res.json()) as Record<string, unknown>
    expect(body).toMatchObject({ value: "ek_123", expiresAt: 1_900_000_000 })
    expect(JSON.stringify(body)).not.toContain("sk-test-secret")

    expect(loadVoiceVocabulary).toHaveBeenCalledWith(expect.anything(), "acct-A")
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://api.openai.com/v1/realtime/client_secrets")
    expect(init.headers.Authorization).toBe("Bearer sk-test-secret")
    expect(init.headers["OpenAI-Safety-Identifier"]).toMatch(/^[0-9a-f]{64}$/)
    expect(init.headers["OpenAI-Safety-Identifier"]).not.toContain("u1")
    const sent = JSON.parse(init.body)
    expect(sent.session.type).toBe("realtime")
    expect(sent.session.audio.input.transcription.keywords).toEqual(["Hollywood", "Glendale", "Carne Asada Burrito"])
    expect(sent.session.audio.input.noise_reduction.type).toBe("near_field")
    expect(sent.session.audio.input.turn_detection.type).toBe("server_vad")
  })

  it("still mints when the vocabulary read fails", async () => {
    vi.mocked(loadVoiceVocabulary).mockRejectedValue(new Error("db down"))
    const res = await session(req("/api/chat/voice/session"))
    expect(res.status).toBe(200)
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(sent.session.audio.input.transcription.keywords).toBeUndefined()
  })

  it("502 when OpenAI refuses or is unreachable; 503 without a key", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{\"error\":{}}", { status: 400 }))
    expect((await session(req("/api/chat/voice/session"))).status).toBe(502)
    fetchMock.mockRejectedValueOnce(new Error("ENOTFOUND"))
    expect((await session(req("/api/chat/voice/session"))).status).toBe(502)
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 200 }))
    expect((await session(req("/api/chat/voice/session"))).status).toBe(502)
    vi.stubEnv("OPENAI_API_KEY", "")
    expect((await session(req("/api/chat/voice/session"))).status).toBe(503)
  })
})

describe("POST /api/chat/voice/usage", () => {
  it("401 when signed out", async () => {
    vi.mocked(getServerSession).mockResolvedValueOnce(null as never)
    expect((await usage(req("/api/chat/voice/usage", { audioOutTokens: 1 }))).status).toBe(401)
    expect(recordAiUsage).not.toHaveBeenCalled()
  })

  it("prices the reported tokens on the server and ignores a client cost", async () => {
    const res = await usage(
      req("/api/chat/voice/usage", { textInTokens: 1000, audioOutTokens: 2000, transcribeSeconds: 30, costUsd: 0 }),
    )
    expect(res.status).toBe(204)
    const rec = vi.mocked(recordAiUsage).mock.calls[0][0]
    expect(rec).toMatchObject({ feature: "ask-voice", provider: "openai", userId: "u1", inputTokens: 1000, outputTokens: 2000 })
    expect(rec.costUsd).toBeCloseTo((1000 * 0.6 + 2000 * 20) / 1e6 + 0.5 * 0.0045, 9)
  })

  it("records nothing for an empty or junk body", async () => {
    expect((await usage(req("/api/chat/voice/usage", { nope: 1 }))).status).toBe(204)
    expect((await usage(new Request("http://x/api/chat/voice/usage", { method: "POST", body: "not json" }))).status).toBe(204)
    expect(recordAiUsage).not.toHaveBeenCalled()
  })
})
