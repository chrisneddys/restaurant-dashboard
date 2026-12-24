// @vitest-environment jsdom
/**
 * The page's queue: Stop clears the questions waiting behind the answer, and a
 * question spoken over the answer goes first. The chat engine is mocked; the
 * queue logic is the hook's own.
 */
import { describe, it, expect, vi, beforeEach } from "vitest"
import { act, renderHook } from "@testing-library/react"
import type { AskState } from "@/lib/counter/ask-state"

const eng = {
  state: { status: "idle" } as AskState,
  follow: vi.fn(),
  stop: vi.fn(),
  ask: vi.fn(),
  reset: vi.fn(),
}

// Stable, as the real ones are: the hook keys effects and memos on them.
const router = { push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }
const noTurns: never[] = []
vi.mock("next/navigation", () => ({ useRouter: () => router }))
vi.mock("@/lib/counter/actions/conversation", () => ({
  deleteAllAskThreads: vi.fn(),
  forkAskThread: vi.fn(),
  rateAskTurn: vi.fn(),
}))
vi.mock("@/lib/counter/use-ask-deferred", () => ({
  useAskDeferred: () => ({
    turns: noTurns,
    state: eng.state,
    conversationId: null,
    ask: eng.ask,
    follow: eng.follow,
    stop: eng.stop,
    askedAt: null,
    reset: eng.reset,
    lastTurnId: null,
    engineMount: null,
  }),
}))

const { useAskPage } = await import("@/components/counter/ask/use-ask-page")

const today = new Date(2026, 11, 20, 12)
const props = { params: "", pathname: "/m/ask", route: "/m/ask", stores: [], today }

beforeEach(() => {
  eng.state = { status: "asking", question: "First?", steps: [] }
  eng.follow.mockClear()
  eng.stop.mockClear()
})

describe("useAskPage — the waiting queue", () => {
  it("Stop stops the answer AND drops the questions waiting behind it", () => {
    const { result, rerender } = renderHook(() => useAskPage(props))
    act(() => result.current.submit("Typed while it answered?"))
    expect(result.current.waiting).toEqual(["Typed while it answered?"])
    act(() => result.current.stop())
    expect(eng.stop).toHaveBeenCalledTimes(1)
    expect(result.current.waiting).toEqual([])
    eng.state = { status: "stopped", question: "First?", steps: [], durationMs: 1400 }
    rerender()
    expect(eng.follow).not.toHaveBeenCalled()
  })

  it("a question spoken over the answer stops it and is sent first, ahead of anything typed", () => {
    const { result, rerender } = renderHook(() => useAskPage(props))
    act(() => result.current.submit("Typed earlier?"))
    act(() => result.current.interrupt("What about Hollywood?"))
    expect(eng.stop).toHaveBeenCalledTimes(1)
    expect(result.current.waiting).toEqual(["What about Hollywood?"])
    eng.state = { status: "stopped", question: "First?", steps: [], durationMs: 900 }
    rerender()
    expect(eng.follow).toHaveBeenCalledTimes(1)
    expect(eng.follow.mock.calls[0][0]).toBe("What about Hollywood?")
  })

  it("when nothing is in flight, a spoken question is simply sent", () => {
    eng.state = { status: "idle" }
    const { result } = renderHook(() => useAskPage(props))
    act(() => result.current.interrupt("How is today?"))
    expect(eng.stop).not.toHaveBeenCalled()
    expect(eng.follow.mock.calls[0][0]).toBe("How is today?")
  })
})

describe("useAskPage — a tap shows its thread before the server answers", () => {
  it("opening a past answer names it at once and marks it as not loaded yet", () => {
    eng.state = { status: "idle" }
    router.push.mockClear()
    const { result } = renderHook(() => useAskPage(props))
    expect(result.current.urlConversationId).toBeNull()
    expect(result.current.opening).toBe(false)
    act(() => result.current.openThread("conv-7"))
    expect(router.push).toHaveBeenCalledWith("/m/ask?range=d7&c=conv-7", { scroll: false })
  })

  it("a thread the server already sent is not 'opening'", () => {
    eng.state = { status: "idle" }
    const { result } = renderHook(() => useAskPage({ ...props, params: "c=conv-7" }))
    expect(result.current.urlConversationId).toBe("conv-7")
    expect(result.current.opening).toBe(false)
  })
})
