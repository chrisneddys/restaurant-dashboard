import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { resetAskWarm, warmAskRoute } from "@/lib/counter/ask-warm"

describe("warmAskRoute — one empty GET to the answer route, at most every few minutes", () => {
  const fetchMock = vi.fn(async () => new Response(null, { status: 204 }))
  beforeEach(() => {
    resetAskWarm()
    fetchMock.mockClear()
    vi.stubGlobal("fetch", fetchMock)
  })
  afterEach(() => vi.unstubAllGlobals())

  it("calls GET /api/chat once, and not again inside the window", () => {
    warmAskRoute(1_000_000)
    warmAskRoute(1_000_000 + 60_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe("/api/chat")
    expect(init.method).toBe("GET")
  })

  it("warms again once the window has passed", () => {
    warmAskRoute(1_000_000)
    warmAskRoute(1_000_000 + 5 * 60_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it("a failed warm-up is swallowed", async () => {
    fetchMock.mockRejectedValueOnce(new Error("offline"))
    expect(() => warmAskRoute(1_000_000)).not.toThrow()
    await Promise.resolve()
  })
})
