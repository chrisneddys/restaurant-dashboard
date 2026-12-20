// @vitest-environment jsdom
/**
 * Voice wiring on the Ask screens, with `useVoice` mocked: the mic toggles
 * listening, a finished utterance is sent like typing, the live transcript is
 * shown large, an error is said in plain words, and the newest answer is fed
 * to the voice — verdict first, then the paragraph a sentence at a time — and
 * finished with `speakEnd`. A browser without voice gets no mic at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { VoiceApi, VoiceState } from "@/components/counter/ask/voice"

const api = {
  current: null as null | VoiceApi,
  opts: null as null | { onUtterance(t: string): void; onBargeIn?(q: string): void },
}

vi.mock("@/components/counter/ask/voice", () => ({
  useVoice: (opts: { onUtterance(t: string): void; onBargeIn?(q: string): void }) => {
    api.opts = opts
    return api.current
  },
  useVoiceLevel: () => 0.5,
}))

const { AskVoiceBody } = await import("@/components/counter/ask/ask-voice-body")

function voice(state: VoiceState, over: Partial<VoiceApi> = {}): VoiceApi {
  return {
    supported: true,
    state,
    partial: "",
    level: 0,
    error: null,
    note: null,
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    speakDelta: vi.fn(),
    speakEnd: vi.fn(),
    cancelSpeech: vi.fn(),
    ...over,
  }
}

beforeEach(() => {
  api.current = voice("off")
})
afterEach(cleanup)

describe("AskVoice", () => {
  it("draws no mic when the browser cannot do voice", () => {
    api.current = voice("off", { supported: false })
    const { container } = render(<AskVoiceBody stage="desk" onUtterance={() => {}} />)
    expect(container.querySelector(".ath-mic")).toBeNull()
  })

  it("the mic starts and stops listening", () => {
    const { rerender } = render(<AskVoiceBody stage="desk" onUtterance={() => {}} />)
    fireEvent.click(screen.getByRole("button", { name: "Talk" }))
    expect(api.current!.start).toHaveBeenCalled()
    api.current = voice("listening")
    rerender(<AskVoiceBody stage="desk" onUtterance={() => {}} />)
    fireEvent.click(screen.getByRole("button", { name: "Stop listening" }))
    expect(api.current.stop).toHaveBeenCalled()
  })

  it("sends a finished utterance exactly as if it were typed, and barge-in stops the answer", () => {
    const onUtterance = vi.fn()
    const onBargeIn = vi.fn()
    render(<AskVoiceBody stage="desk" onUtterance={onUtterance} onBargeIn={onBargeIn} />)
    api.opts!.onUtterance("how is today going")
    expect(onUtterance).toHaveBeenCalledWith("how is today going")
    api.opts!.onBargeIn!("what about Hollywood")
    expect(onBargeIn).toHaveBeenCalledWith("what about Hollywood")
  })

  it("without onBargeIn, a question spoken over the answer is still asked", () => {
    const onUtterance = vi.fn()
    render(<AskVoiceBody stage="desk" onUtterance={onUtterance} />)
    api.opts!.onBargeIn!("what about Hollywood")
    expect(onUtterance).toHaveBeenCalledWith("what about Hollywood")
  })

  it("shows the voice's note even while it is reading, so nothing heard is dropped silently", () => {
    api.current = voice("speaking", { note: "Read the numbers on screen" })
    render(<AskVoiceBody stage="desk" onUtterance={() => {}} />)
    expect(screen.getByRole("status").textContent).toBe("Read the numbers on screen")
  })

  it("shows the live transcript large while hearing, with a level wave", () => {
    api.current = voice("hearing", { partial: "why did we keep" })
    const { container } = render(<AskVoiceBody stage="desk" onUtterance={() => {}} />)
    expect(container.querySelector(".ath-vstage__said")?.textContent).toBe("why did we keep")
    expect(container.querySelectorAll(".ath-wave i")).toHaveLength(5)
  })

  it("on the phone the transcript floats in its own token root over the page", () => {
    api.current = voice("listening")
    render(<AskVoiceBody stage="phone" onUtterance={() => {}} />)
    const host = document.body.querySelector(".ath-vhost")
    expect(host?.classList.contains("ct-root")).toBe(true)
    expect(host?.textContent).toContain("Listening")
  })

  it("says an error in plain words", () => {
    api.current = voice("error", { error: "NotAllowedError: permission denied" })
    render(<AskVoiceBody stage="desk" onUtterance={() => {}} />)
    expect(screen.getByRole("status").textContent).toMatch(/mic is blocked/i)
  })

  it("reports its coarse state to the page", () => {
    const onState = vi.fn()
    api.current = voice("speaking")
    render(<AskVoiceBody stage="desk" onUtterance={() => {}} onState={onState} />)
    expect(onState).toHaveBeenCalledWith("speaking")
  })

  it("reads a turn asked while voice is on: verdict first, then whole sentences, then speakEnd", () => {
    api.current = voice("listening")
    const v = api.current
    const { rerender } = render(
      <AskVoiceBody stage="desk" onUtterance={() => {}} speech={{ id: "1", verdict: "", prose: "", done: false }} />,
    )
    rerender(
      <AskVoiceBody stage="desk" onUtterance={() => {}} speech={{ id: "1", verdict: "Sales are up", prose: "First sentence. Sec", done: false }} />,
    )
    expect(v.speakDelta).toHaveBeenNthCalledWith(1, "Sales are up. ")
    expect(v.speakDelta).toHaveBeenNthCalledWith(2, "First sentence.")
    rerender(
      <AskVoiceBody stage="desk" onUtterance={() => {}} speech={{ id: "1", verdict: "Sales are up", prose: "First sentence. Second one.", done: true }} />,
    )
    expect(v.speakDelta).toHaveBeenLastCalledWith(" Second one.")
    expect(v.speakEnd).toHaveBeenCalledTimes(1)
    // A re-render of the same finished turn says nothing again.
    rerender(
      <AskVoiceBody stage="desk" onUtterance={() => {}} speech={{ id: "1", verdict: "Sales are up", prose: "First sentence. Second one.", done: true }} />,
    )
    expect(v.speakDelta).toHaveBeenCalledTimes(3)
    expect(v.speakEnd).toHaveBeenCalledTimes(1)
  })

  it("a stopped turn still ends speech; a turn replaced mid-read is cancelled AND ended so the next is heard", () => {
    api.current = voice("listening")
    const v = api.current
    const { rerender } = render(
      <AskVoiceBody stage="desk" onUtterance={() => {}} speech={{ id: "a", verdict: "Up", prose: "One. Tw", done: false }} />,
    )
    // Stopped: done with nothing more to say — speakEnd regardless.
    rerender(<AskVoiceBody stage="desk" onUtterance={() => {}} speech={{ id: "a", verdict: "", prose: "", done: true }} />)
    expect(v.speakEnd).toHaveBeenCalledTimes(1)

    rerender(<AskVoiceBody stage="desk" onUtterance={() => {}} speech={{ id: "b", verdict: "Down", prose: "", done: false }} />)
    rerender(<AskVoiceBody stage="desk" onUtterance={() => {}} speech={{ id: "c", verdict: "Flat", prose: "", done: false }} />)
    expect(v.cancelSpeech).toHaveBeenCalledTimes(1)
    expect(v.speakEnd).toHaveBeenCalledTimes(2)
    expect(v.speakDelta).toHaveBeenLastCalledWith("Flat. ")
  })

  it("does not read a turn that was typed while voice was off", () => {
    const v = api.current!
    render(
      <AskVoiceBody stage="desk" onUtterance={() => {}} speech={{ id: "2", verdict: "Up", prose: "Done.", done: true }} />,
    )
    expect(v.speakDelta).not.toHaveBeenCalled()
    expect(v.speakEnd).not.toHaveBeenCalled()
  })
})
