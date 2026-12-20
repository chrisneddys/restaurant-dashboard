import { describe, it, expect, vi } from "vitest"
import { BargeInGate, levelFromSamples, BARGE_CONFIRM_MS } from "@/lib/chat/voice/barge-in"
import { SpeechQueue, MAX_CHUNK_CHARS } from "@/lib/chat/voice/speech-queue"
import { deriveVoiceState, micErrorMessage, sessionErrorMessage, VOICE_ERRORS } from "@/lib/chat/voice/state"

describe("BargeInGate", () => {
  it("barges at once when nothing is playing", () => {
    const g = new BargeInGate()
    expect(g.speechStarted("i1", 0, false)).toBe("barge")
  })

  it("barges during playback when the mic was loud just before the server event", () => {
    const g = new BargeInGate()
    for (let t = 0; t < 1000; t += 66) g.sample(0.05, t, false)
    g.sample(0.6, 1100, true)
    expect(g.speechStarted("i1", 1200, true)).toBe("barge")
  })

  it("waits, then calls it echo when the local level never rises", () => {
    const g = new BargeInGate()
    for (let t = 0; t < 1000; t += 66) g.sample(0.05, t, true)
    expect(g.speechStarted("i1", 1000, true)).toBe("wait")
    expect(g.pendingItem()).toBe("i1")
    let verdict = null
    for (let t = 1066; t <= 1000 + BARGE_CONFIRM_MS + 100 && !verdict; t += 66) verdict = g.sample(0.1, t, true)
    expect(verdict).toBe("echo")
    expect(g.pendingItem()).toBeNull()
  })

  it("confirms a pending event when the owner gets louder", () => {
    const g = new BargeInGate()
    expect(g.speechStarted("i1", 0, true)).toBe("wait")
    expect(g.sample(0.1, 66, true)).toBeNull()
    expect(g.sample(0.7, 132, true)).toBe("barge")
  })

  it("demands more over a loud room's floor", () => {
    const g = new BargeInGate()
    for (let t = 0; t < 30000; t += 66) g.sample(0.3, t, false) // loud kitchen, not talking
    expect(g.noiseFloor).toBeGreaterThan(0.25)
    g.sample(0.35, 30100, true) // above BARGE_MIN_LEVEL but not above floor + margin
    expect(g.speechStarted("i", 30150, true)).toBe("wait")
  })

  it("maps RMS to a 0..1 level", () => {
    expect(levelFromSamples(new Float32Array(128))).toBe(0)
    expect(levelFromSamples(new Float32Array(128).fill(0.3))).toBeCloseTo(1, 5)
    expect(levelFromSamples(new Float32Array(128).fill(0.075))).toBeCloseTo(0.5, 5)
    expect(levelFromSamples(new Float32Array(128).fill(1))).toBe(1)
  })
})

describe("SpeechQueue", () => {
  it("sends the first sentence at once and batches the rest behind it, in order", () => {
    const send = vi.fn()
    const q = new SpeechQueue(send)
    q.enqueue("One.")
    q.enqueue("Two.")
    q.enqueue("Three.")
    expect(send.mock.calls).toEqual([["One.", 1, ["One."]]])
    q.responseDone()
    expect(send.mock.calls[1]).toEqual(["Two. Three.", 2, ["Two.", "Three."]])
    expect(q.busy).toBe(true)
    q.responseDone()
    expect(q.busy).toBe(false)
  })

  it("caps a batch", () => {
    const send = vi.fn()
    const q = new SpeechQueue(send)
    q.enqueue("first")
    const big = "x".repeat(MAX_CHUNK_CHARS - 2)
    q.enqueue(big)
    q.enqueue("tail")
    q.responseDone()
    expect(send.mock.calls[1][0]).toBe(big)
    q.responseDone()
    expect(send.mock.calls[2][0]).toBe("tail")
  })

  it("cancel drops everything and goes idle", () => {
    const send = vi.fn()
    const q = new SpeechQueue(send)
    q.enqueue("a")
    q.enqueue("b")
    q.cancel()
    expect(q.busy).toBe(false)
    q.enqueue("c")
    expect(send.mock.calls.at(-1)).toEqual(["c", 2, ["c"]])
  })
})

describe("deriveVoiceState", () => {
  it("orders error > off > connecting > speaking > hearing > listening", () => {
    expect(deriveVoiceState({ phase: "error", hearing: true, speaking: true })).toBe("error")
    expect(deriveVoiceState({ phase: "off", hearing: true, speaking: true })).toBe("off")
    expect(deriveVoiceState({ phase: "connecting", hearing: true, speaking: true })).toBe("connecting")
    expect(deriveVoiceState({ phase: "ready", hearing: true, speaking: true })).toBe("speaking")
    expect(deriveVoiceState({ phase: "ready", hearing: true, speaking: false })).toBe("hearing")
    expect(deriveVoiceState({ phase: "ready", hearing: false, speaking: false })).toBe("listening")
  })

  it("explains mic and session failures in plain words", () => {
    expect(micErrorMessage({ name: "NotAllowedError" })).toBe(VOICE_ERRORS.micDenied)
    expect(micErrorMessage({ name: "NotFoundError" })).toBe(VOICE_ERRORS.noMic)
    expect(micErrorMessage({ name: "NotReadableError" })).toBe(VOICE_ERRORS.micBusy)
    expect(sessionErrorMessage(401)).toBe(VOICE_ERRORS.signedOut)
    expect(sessionErrorMessage(429, { error: "daily_budget_reached" })).toBe(VOICE_ERRORS.budget)
    expect(sessionErrorMessage(429)).toBe(VOICE_ERRORS.tooMany)
    expect(sessionErrorMessage(502)).toBe(VOICE_ERRORS.failed)
  })
})
