// @vitest-environment jsdom
/*
 * The hook's contract: shape, `supported: false` where the browser lacks
 * WebRTC (jsdom), level read without re-rendering, cleanup on unmount.
 */
import { describe, it, expect, vi } from "vitest"
import { renderHook, act } from "@testing-library/react"
import { useVoice, useVoiceLevel } from "@/components/counter/ask/voice"
import { setVoiceLevel } from "@/components/counter/ask/voice/level-store"
import { VOICE_ERRORS } from "@/lib/chat/voice/state"

describe("useVoice", () => {
  it("exposes the agreed shape and reports an unsupported browser in plain words", async () => {
    let renders = 0
    const { result, unmount } = renderHook(() => {
      renders++
      return useVoice({ onUtterance: vi.fn() })
    })
    const v = result.current
    expect(v).toMatchObject({ supported: false, state: "off", partial: "", error: null, level: 0 })
    for (const fn of ["start", "stop", "speakDelta", "speakEnd", "cancelSpeech"] as const) {
      expect(typeof v[fn]).toBe("function")
    }

    const before = renders
    act(() => setVoiceLevel(0.42))
    expect(renders).toBe(before) // level never re-renders the chat
    expect(result.current.level).toBe(0.42)

    await act(() => result.current.start())
    expect(result.current).toMatchObject({ state: "error", error: VOICE_ERRORS.unsupported })
    act(() => setVoiceLevel(0))
    unmount()
  })

  it("useVoiceLevel re-renders only its own component", () => {
    const { result } = renderHook(() => useVoiceLevel())
    expect(result.current).toBe(0)
    act(() => setVoiceLevel(0.7))
    expect(result.current).toBe(0.7)
    act(() => setVoiceLevel(0))
  })
})
