// @vitest-environment jsdom
/**
 * Every answer stays with its own question, through the real SDK.
 *
 * Until 2026-12-22 the hook gave the nth answer to the nth question. A turn
 * that failed or was stopped early has no answer, so one bad question left
 * the whole chat waiting for good, and pressing "+" mid-answer put the old
 * answer under the next question.
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import { act, renderHook, waitFor } from "@testing-library/react"
import { useAsk } from "@/lib/counter/use-ask"
import type { AskContext } from "@/lib/counter/ask-context"

const context = { sentence: "Answering about Overview · All stores · Yesterday", store: "All stores", range: "Yesterday", page: "Overview", pageId: "overview" } as unknown as AskContext
const enc = new TextEncoder()
const line = (o: unknown) => enc.encode(`data: ${JSON.stringify(o)}\n\n`)
const headers = { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" }

function answer(text: string, meta = true) {
  return () =>
    new Response(
      new ReadableStream({
        start(c) {
          c.enqueue(line({ type: "start" }))
          c.enqueue(line({ type: "text-start", id: "t" }))
          c.enqueue(line({ type: "text-delta", id: "t", delta: text }))
          c.enqueue(line({ type: "text-end", id: "t" }))
          if (meta) c.enqueue(line({ type: "message-metadata", messageMetadata: { chatTurnId: "x" } }))
          c.close()
        },
      }),
      { headers },
    )
}
/** Starts, says `text`, then stays open until aborted or `finish` is called. */
function slow(text: string) {
  let ctl: ReadableStreamDefaultController<Uint8Array>
  const start = (_: unknown, init?: RequestInit) => {
    const res = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          ctl = c
          c.enqueue(line({ type: "start" }))
          c.enqueue(line({ type: "text-start", id: "t" }))
          c.enqueue(line({ type: "text-delta", id: "t", delta: text }))
          init?.signal?.addEventListener("abort", () => {
            try { c.error(new DOMException("aborted", "AbortError")) } catch {}
          })
        },
      }),
      { headers },
    )
    return res
  }
  return { start, more: (t: string) => { try { ctl.enqueue(line({ type: "text-delta", id: "t", delta: t })) } catch {} } }
}

const serve = (...replies: Array<(i: unknown, init?: RequestInit) => Response | Promise<Response>>) => {
  const f = vi.fn(async (i: unknown, init?: RequestInit) => replies.shift()!(i, init))
  vi.stubGlobal("fetch", f)
  return f
}
const body = (s: ReturnType<typeof useAsk>["state"]) => (s.status === "answered" ? s.answer.body : s.status)
afterEach(() => vi.unstubAllGlobals())

describe("useAsk: each answer stays with its question", () => {
  it("answers the next question after one was refused, and keeps the refusal in plain words", async () => {
    serve(
      () => new Response(JSON.stringify({ error: "daily_budget_reached", message: "raise CHAT_DAILY_BUDGET_USD" }), { status: 429 }),
      answer("Second answer."),
    )
    const { result } = renderHook(() => useAsk())
    act(() => result.current.ask("first", context))
    await waitFor(() => expect(result.current.state.status).toBe("failed"))
    act(() => result.current.follow("second", context))
    await waitFor(() => expect(body(result.current.state)).toBe("Second answer."))
    expect(result.current.turns[0].state).toMatchObject({
      status: "failed",
      message: "Today's AI limit is used up. It works again after midnight.",
    })
  })

  it("answers the next question after one was stopped before its first word", async () => {
    serve(
      (_, init) => new Promise((_ok, no) => init?.signal?.addEventListener("abort", () => no(new DOMException("aborted", "AbortError")))),
      answer("Second answer."),
    )
    const { result } = renderHook(() => useAsk())
    act(() => result.current.ask("first", context))
    await waitFor(() => expect(fetch).toHaveBeenCalled())
    act(() => result.current.stop())
    await waitFor(() => expect(result.current.state.status).toBe("stopped"))
    act(() => result.current.follow("second", context))
    await waitFor(() => expect(body(result.current.state)).toBe("Second answer."))
    expect(result.current.turns.map((t) => t.state.status)).toEqual(["stopped", "answered"])
  })

  it("never shows an abandoned answer under the next question", async () => {
    const old = slow("Old answer")
    serve(old.start, answer("Fresh answer."))
    const { result } = renderHook(() => useAsk())
    act(() => result.current.ask("old", context))
    await waitFor(() => expect(result.current.state).toMatchObject({ status: "asking", text: "Old answer" }))
    act(() => result.current.reset())
    act(() => result.current.ask("fresh", context))
    await act(async () => old.more(" keeps going"))
    await waitFor(() => expect(body(result.current.state)).toBe("Fresh answer."))
    expect(result.current.turns).toHaveLength(1)
  })

  it("marks an answer whose ending never arrived as cut short", async () => {
    serve(answer("Half an ans", false))
    const { result } = renderHook(() => useAsk())
    act(() => result.current.ask("q", context))
    await waitFor(() => expect(result.current.state).toMatchObject({ status: "answered", answer: { cut: true } }))
  })
})
