// computeCostUsd is pure (no Prisma), so it's exercised directly without
// mocking the DB. This file exists specifically to verify the pricing-miss
// warning path the ingredient-match-llm certification (2026-07-29) fixed
// for gpt-5.4-nano: before adding a PRICING_PER_MTOK row for it, every
// production adjudicator call would hit the `!p` branch below and silently
// record $0, making real spend invisible in AiUsageEvent.

import { describe, it, expect, vi, afterEach } from "vitest"

// computeCostUsd/PRICING_PER_MTOK don't touch Prisma, but ai-usage.ts
// imports @/lib/prisma at module scope, which throws at import time without
// DATABASE_URL. Mocked per the existing tests/lib/monitoring/ precedent
// (e.g. job-run.test.ts) rather than requiring a real DB connection just to
// exercise a pure pricing function.
vi.mock("@/lib/prisma", () => ({ prisma: {} }))

import { computeCostUsd, PRICING_PER_MTOK, UNKNOWN_MODEL_RATE } from "@/lib/monitoring/ai-usage"

describe("computeCostUsd", () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it("has a pricing row for gpt-5.4-nano (ADJUDICATOR_MODEL) matching the eval harness's rate", () => {
    // scripts/eval-ingredient-match/llm-pricing.ts#LLM_PRICING_PER_MTOK is
    // the source of truth these numbers were taken from — pinned here so
    // the two tables can't silently drift apart.
    expect(PRICING_PER_MTOK["gpt-5.4-nano"]).toEqual({ in: 0.2, cachedIn: 0.02, out: 1.25 })
  })

  it("computes a nonzero cost for gpt-5.4-nano and does not warn — the pricing-miss path is NOT hit", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {})

    const cost = computeCostUsd("gpt-5.4-nano", 1000, 500, 0)

    // (1000 * 0.20 + 0 * 0.02 + 500 * 1.25) / 1_000_000
    expect(cost).toBeCloseTo(0.000825)
    expect(cost).toBeGreaterThan(0)
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it("accounts for cached input tokens at the cached rate for gpt-5.4-nano", () => {
    const cost = computeCostUsd("gpt-5.4-nano", 1000, 500, 200)
    // uncachedIn = 800: (800*0.20 + 200*0.02 + 500*1.25) / 1_000_000
    expect(cost).toBeCloseTo(0.000789)
  })

  it("fails loudly for an unpriced model and books it at the dearest known rate, never $0", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {})

    const cost = computeCostUsd("some-unpriced-model", 1000, 500, 0)

    // $0 hid the call from the daily cap; the ceiling rate makes the cap see it.
    expect(cost).toBeCloseTo(
      (1000 * UNKNOWN_MODEL_RATE.in + 500 * UNKNOWN_MODEL_RATE.out) / 1_000_000,
    )
    expect(cost).toBeGreaterThan(0)
    for (const r of Object.values(PRICING_PER_MTOK)) {
      expect(UNKNOWN_MODEL_RATE.in).toBeGreaterThanOrEqual(r.in)
      expect(UNKNOWN_MODEL_RATE.out).toBeGreaterThanOrEqual(r.out)
    }
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('missing pricing for model "some-unpriced-model"')
    )
    errorSpy.mockRestore()
  })
})

describe("every chat model default has a price (#371)", () => {
  it("prices the embedding model and the routing, classifier and title defaults", async () => {
    vi.stubEnv("CHAT_ROUTING_MODEL", undefined as unknown as string)
    vi.stubEnv("CHAT_CLASSIFIER_MODEL", undefined as unknown as string)
    vi.stubEnv("CHAT_TITLE_MODEL", undefined as unknown as string)
    vi.resetModules()
    const chat = await import("@/lib/chat/openai-client")
    const priced = Object.keys(PRICING_PER_MTOK)
    for (const model of [
      chat.CHAT_EMBEDDING_MODEL,
      chat.CHAT_ROUTING_MODEL,
      chat.CHAT_CLASSIFIER_MODEL,
      chat.CHAT_TITLE_MODEL,
    ]) {
      expect(priced).toContain(model)
    }
    vi.unstubAllEnvs()
  })

  it("books text-embedding-3-small at $0.02 per million input tokens", () => {
    expect(PRICING_PER_MTOK["text-embedding-3-small"]).toEqual({ in: 0.02, cachedIn: 0.02, out: 0 })
  })
})
