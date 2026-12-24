import { describe, it, expect } from "vitest"
import { encodeTurnTiming, parseTurnTiming } from "@/lib/chat/turn-timing"

describe("turn timing in ChatTurn.finishReason", () => {
  it("round-trips lane, first token, first part and total", () => {
    const s = encodeTurnTiming("stop", { lane: "fast", firstTokenMs: 840.4, firstPartMs: 910, totalMs: 1380 })
    expect(s).toBe("stop;lane=fast;ttft=840;first=910;total=1380")
    expect(parseTurnTiming(s)).toEqual({
      finishReason: "stop",
      timing: { lane: "fast", firstTokenMs: 840, firstPartMs: 910, totalMs: 1380 },
    })
  })

  it("keeps the escalation reason readable and free of separators", () => {
    const s = encodeTurnTiming(null, {
      lane: "escalated",
      firstTokenMs: null,
      firstPartMs: null,
      totalMs: 9000,
      escalation: "needMore: a vendor; invoices=3",
    })
    expect(s).toBe("unknown;lane=escalated;total=9000;why=needMore:_a_vendor_invoices_3")
    expect(parseTurnTiming(s).timing.escalation).toBe("needMore:_a_vendor_invoices_3")
  })

  it("a tool-loop turn says why the fast lane was skipped, when its loop began and when each step ended", () => {
    const s = encodeTurnTiming("stop", {
      lane: "tools",
      firstTokenMs: 4100,
      firstPartMs: 4100,
      totalMs: 4600,
      skipped: "brief_wait",
      loopStartMs: 412.6,
      stepEndMs: [2210.2, 4590],
    })
    expect(s).toBe("stop;lane=tools;ttft=4100;first=4100;total=4600;skip=brief_wait;loop=413;steps=2210,4590")
    expect(parseTurnTiming(s).timing).toMatchObject({
      skipped: "brief_wait",
      loopStartMs: 413,
      stepEndMs: [2210, 4590],
    })
  })

  it("leaves a plain stored reason alone", () => {
    expect(parseTurnTiming("cached")).toEqual({ finishReason: "cached", timing: {} })
  })
})
