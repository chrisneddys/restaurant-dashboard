/*
 * The voice reserve: a fixed amount priced from pricing.ts for a whole
 * session, drawn down (never added to) by the usage the browser reports.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

const executeRaw = vi.fn()
vi.mock("@/lib/prisma", () => ({ prisma: { $executeRaw: (...a: unknown[]) => executeRaw(...a) } }))
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn() } }))
const recordAiUsage = vi.fn(async (_a: unknown) => "ev-reserve")
vi.mock("@/lib/monitoring/ai-usage", () => ({ recordAiUsage: (a: unknown) => recordAiUsage(a) }))

import { VOICE_MAX_SESSION_MS, voiceCostUsd, voiceSessionReserveUsd, emptyVoiceUsage } from "@/lib/chat/voice/pricing"
import { bookVoiceReserve, drawDownVoiceReserve, settleVoiceReserve, VOICE_RESERVE_FEATURE } from "@/lib/chat/voice/reserve"

beforeEach(() => vi.clearAllMocks())

describe("voiceSessionReserveUsd", () => {
  it("prices ten minutes at the per-minute ceiling, and scales with the cap", () => {
    const ten = voiceSessionReserveUsd("gpt-realtime-2.1-mini", "gpt-transcribe")
    // 40k text in, 6k audio in, 2k text out, 12k audio out, 10 min transcribed.
    const expected = (40_000 * 0.6 + 6_000 * 10 + 2_000 * 2.4 + 12_000 * 20) / 1e6 + 10 * 0.0045
    expect(ten).toBeCloseTo(expected, 9)
    expect(voiceSessionReserveUsd("gpt-realtime-2.1-mini", "gpt-transcribe", VOICE_MAX_SESSION_MS / 2)).toBeCloseTo(ten / 2, 9)
    // An unpriced model is reserved at the dearest row, never $0.
    expect(voiceSessionReserveUsd("gpt-realtime-next", "unknown-stt")).toBeGreaterThanOrEqual(ten)
  })
})

describe("the reserve ledger", () => {
  it("books the reserve as its own row the spend cap sums", async () => {
    expect(await bookVoiceReserve({ userId: "u1", model: "m", costUsd: 0.37 })).toBe("ev-reserve")
    expect(recordAiUsage).toHaveBeenCalledWith(
      expect.objectContaining({ feature: VOICE_RESERVE_FEATURE, userId: "u1", costUsd: 0.37, inputTokens: 0, outputTokens: 0 }),
    )
  })

  it("draws down one statement, floored at zero, scoped to the user and the reserve row", async () => {
    executeRaw.mockResolvedValue(1)
    const u = emptyVoiceUsage()
    u.audioOutTokens = 2_000
    const cost = voiceCostUsd(u, "gpt-realtime-2.1-mini", "gpt-transcribe")
    expect(await drawDownVoiceReserve({ reserveId: "ev-reserve", userId: "u1", costUsd: cost })).toBe(true)
    expect(executeRaw).toHaveBeenCalledTimes(1)
    const [strings, ...values] = executeRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]]
    const sql = strings.join("?")
    expect(sql).toContain('GREATEST("estimatedCostUsd" - ?::numeric, 0)')
    expect(sql).toContain('"userId" = ?')
    expect(values).toEqual(expect.arrayContaining([cost, "ev-reserve", "u1", VOICE_RESERVE_FEATURE]))
  })

  it("is false for a reserve that is not this user's (the full booking stands)", async () => {
    executeRaw.mockResolvedValue(0)
    expect(await drawDownVoiceReserve({ reserveId: "someone-else", userId: "u1", costUsd: 0.01 })).toBe(false)
    expect(await drawDownVoiceReserve({ reserveId: "x", userId: "u1", costUsd: 0 })).toBe(false)
  })

  it("settles to zero in one statement, scoped to the user and the reserve row", async () => {
    executeRaw.mockResolvedValue(1)
    expect(await settleVoiceReserve({ reserveId: "ev-reserve", userId: "u1" })).toBe(true)
    const [strings, ...values] = executeRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]]
    const sql = strings.join("?")
    expect(sql).toContain('"estimatedCostUsd" = 0')
    expect(sql).toContain('"userId" = ?')
    expect(values).toEqual(expect.arrayContaining(["ev-reserve", "u1", VOICE_RESERVE_FEATURE]))
    executeRaw.mockResolvedValue(0)
    expect(await settleVoiceReserve({ reserveId: "someone-else", userId: "u1" })).toBe(false)
  })
})
