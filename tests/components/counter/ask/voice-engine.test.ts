/*
 * The voice engine against fake browser APIs: connect, utterances, read-aloud
 * order, barge-in vs. echo, errors and cleanup. What this cannot cover (real
 * WebRTC, real audio, iOS) is listed in the engine's module comment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { VoiceEngine, type VoiceDeps } from "@/components/counter/ask/voice/engine"
import { VOICE_ERRORS } from "@/lib/chat/voice/state"
import { getVoiceLevel } from "@/components/counter/ask/voice/level-store"

interface Fake {
  deps: VoiceDeps
  sent: { type: string; response?: { input: { content: { text: string }[] }[]; metadata: { voice_seq: string } } }[]
  track: { stop: ReturnType<typeof vi.fn>; onended: unknown }
  pcClose: ReturnType<typeof vi.fn>
  beacon: ReturnType<typeof vi.fn>
  fetch: ReturnType<typeof vi.fn>
  gum: ReturnType<typeof vi.fn>
  audio: { muted: boolean; srcObject: unknown; play: () => Promise<void>; pause: () => void }
  clock: { t: number }
}

function fake(opts: { session?: Response; gumError?: unknown; supported?: boolean } = {}): Fake {
  const sent: Fake["sent"] = []
  const track = { stop: vi.fn(), onended: null as unknown, kind: "audio" }
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream
  const pcClose = vi.fn()
  const beacon = vi.fn()
  const clock = { t: 0 }
  const audio = { muted: false, srcObject: null as unknown, play: () => Promise.resolve(), pause: () => {} }
  const fetchMock = vi.fn(async (url: string) => {
    if (url === "/api/chat/voice/session")
      return opts.session ?? new Response(JSON.stringify({ value: "ek_1", expiresAt: Date.now() / 1000 + 600 }), { status: 200 })
    return new Response("answer-sdp", { status: 201 })
  })
  const gum = vi.fn(async () => {
    if (opts.gumError) throw opts.gumError
    return stream
  })
  const createPeer = () => {
    const dc = {
      readyState: "open",
      send: (s: string) => sent.push(JSON.parse(s)),
      close: vi.fn(),
      onopen: null as null | (() => void),
      onmessage: null,
      onclose: null,
    }
    return {
      addTrack: vi.fn(),
      createDataChannel: vi.fn((label: string) => {
        expect(label).toBe("oai-events")
        return dc
      }),
      createOffer: async () => ({ type: "offer", sdp: "offer-sdp" }),
      setLocalDescription: async () => {},
      setRemoteDescription: async () => {
        queueMicrotask(() => dc.onopen?.())
      },
      close: pcClose,
      connectionState: "connected",
    } as unknown as RTCPeerConnection
  }
  const deps: VoiceDeps = {
    supported: () => opts.supported ?? true,
    online: () => true,
    getUserMedia: gum,
    createPeer,
    fetch: fetchMock as unknown as typeof fetch,
    createAudioContext: () => null,
    createAudioElement: () => audio as unknown as HTMLAudioElement,
    beacon,
    now: () => clock.t,
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
  }
  return { deps, sent, track, pcClose, beacon, fetch: fetchMock, gum, audio, clock }
}

async function ready(f: Fake, events = { utterance: vi.fn(), bargeIn: vi.fn() }) {
  const e = new VoiceEngine(f.deps)
  e.setEvents(events)
  await e.start()
  return { e, events }
}

const spoken = (f: Fake) =>
  f.sent.filter((s) => s.type === "response.create").map((s) => s.response!.input[0].content[0].text)

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe("VoiceEngine", () => {
  it("opens the mic with echo cancellation, noise suppression and AGC, then connects", async () => {
    const f = fake()
    const { e } = await ready(f)
    expect(f.gum.mock.calls[0][0]).toEqual({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
    })
    const sdpCall = f.fetch.mock.calls.find((c) => c[0] === "https://api.openai.com/v1/realtime/calls")!
    expect(sdpCall[1].headers).toEqual({ Authorization: "Bearer ek_1", "Content-Type": "application/sdp" })
    expect(sdpCall[1].body).toBe("offer-sdp")
    expect(e.getSnapshot()).toMatchObject({ state: "listening", error: null, supported: true })
  })

  it("shows the live partial and hands over the final utterance; drops noise transcripts", async () => {
    const f = fake()
    const { e, events } = await ready(f)
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "i1" })
    expect(e.getSnapshot().state).toBe("hearing")
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.delta", item_id: "i1", delta: "Sales at " })
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.delta", item_id: "i1", delta: "Glendale" })
    expect(e.getSnapshot().partial).toBe("Sales at Glendale")
    e.handleServerEvent({ type: "input_audio_buffer.speech_stopped", item_id: "i1" })
    e.handleServerEvent({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "i1",
      transcript: " Sales at Glendale yesterday? ",
      usage: { type: "duration", seconds: 2 },
    })
    expect(events.utterance).toHaveBeenCalledWith("Sales at Glendale yesterday?")
    expect(e.getSnapshot()).toMatchObject({ state: "listening", partial: "" })
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "i2", transcript: "Thank you." })
    expect(events.utterance).toHaveBeenCalledTimes(1)
  })

  it("speaks the first sentence at once and the rest in order, one request at a time", async () => {
    const f = fake()
    const { e } = await ready(f)
    e.speakDelta("**Yesterday** Glendale sold $4,210.")
    expect(spoken(f)).toEqual([])
    e.speakDelta(" Labor was 28%. Food cost")
    expect(spoken(f)).toEqual(["Yesterday Glendale sold $4,210."])
    expect(e.getSnapshot().state).toBe("speaking")
    e.speakDelta(" was 31%.")
    e.speakEnd()
    expect(spoken(f)).toHaveLength(1)
    e.handleServerEvent({ type: "response.done", response: { metadata: { voice_seq: "1" }, usage: {} } })
    expect(spoken(f)).toEqual(["Yesterday Glendale sold $4,210.", "Labor was 28%. Food cost was 31%."])
    e.handleServerEvent({ type: "output_audio_buffer.started" })
    e.handleServerEvent({ type: "response.done", response: { metadata: { voice_seq: "2" } } })
    e.handleServerEvent({ type: "output_audio_buffer.stopped" })
    vi.advanceTimersByTime(400)
    expect(e.getSnapshot().state).toBe("listening")
  })

  it("barges in when the owner talks over the answer: audio cut, queue dropped, UI told", async () => {
    const f = fake()
    const { e, events } = await ready(f)
    e.speakDelta("One. Two. Three. ")
    e.handleServerEvent({ type: "output_audio_buffer.started" })
    f.clock.t = 1000
    e.tickLevel(0.8)
    f.clock.t = 1050
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "b1" })
    expect(events.bargeIn).toHaveBeenCalledTimes(1)
    expect(f.audio.muted).toBe(true)
    const types = f.sent.map((s) => s.type)
    expect(types.slice(-2)).toEqual(["response.cancel", "output_audio_buffer.clear"])
    expect(e.getSnapshot().state).toBe("hearing")
    // The rest of the interrupted answer is not spoken...
    const before = spoken(f).length
    e.speakDelta("Four. Five. ")
    e.handleServerEvent({ type: "response.done", response: { metadata: { voice_seq: "1" } } })
    expect(spoken(f)).toHaveLength(before)
    // ...the owner's new question goes through, and the next answer speaks.
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "b1", transcript: "Stop, what about Hollywood?" })
    expect(events.utterance).toHaveBeenCalledWith("Stop, what about Hollywood?")
    e.speakDelta("Hollywood sold $3,900. ")
    e.speakDelta("x")
    expect(spoken(f).at(-1)).toBe("Hollywood sold $3,900.")
    expect(f.audio.muted).toBe(false)
  })

  it("does not interrupt itself on speaker echo, and never answers its own words", async () => {
    const f = fake()
    const { e, events } = await ready(f)
    e.speakDelta("Sales were up. More soon. ")
    e.handleServerEvent({ type: "output_audio_buffer.started" })
    for (let t = 0; t <= 1000; t += 66) {
      f.clock.t = t
      e.tickLevel(0.08)
    }
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "echo1" })
    for (let t = 1066; t <= 1700; t += 66) {
      f.clock.t = t
      e.tickLevel(0.08)
    }
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.delta", item_id: "echo1", delta: "Sales were" })
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "echo1", transcript: "Sales were up." })
    expect(events.bargeIn).not.toHaveBeenCalled()
    expect(events.utterance).not.toHaveBeenCalled()
    expect(e.getSnapshot()).toMatchObject({ state: "speaking", partial: "" })
    expect(f.sent.some((s) => s.type === "response.cancel")).toBe(false)
  })

  it("plain-words errors: mic denied, unsupported, over budget — and the mic is released", async () => {
    const denied = fake({ gumError: Object.assign(new Error("no"), { name: "NotAllowedError" }) })
    const a = await ready(denied)
    expect(a.e.getSnapshot()).toMatchObject({ state: "error", error: VOICE_ERRORS.micDenied })

    const unsupported = fake({ supported: false })
    const b = await ready(unsupported)
    expect(b.e.getSnapshot()).toMatchObject({ supported: false, state: "error", error: VOICE_ERRORS.unsupported })
    expect(unsupported.gum).not.toHaveBeenCalled()

    const broke = fake({ session: new Response(JSON.stringify({ error: "daily_budget_reached" }), { status: 429 }) })
    const c = await ready(broke)
    expect(c.e.getSnapshot()).toMatchObject({ state: "error", error: VOICE_ERRORS.budget })
    expect(broke.track.stop).toHaveBeenCalled()
  })

  it("stop releases the mic and the call, zeroes the level, and flushes usage", async () => {
    const f = fake()
    const { e } = await ready(f)
    e.tickLevel(0.5)
    expect(getVoiceLevel()).toBe(0.5)
    e.handleServerEvent({ type: "response.done", response: { usage: { output_token_details: { audio_tokens: 900 } } } })
    e.stop()
    expect(f.track.stop).toHaveBeenCalled()
    expect(f.pcClose).toHaveBeenCalled()
    expect(getVoiceLevel()).toBe(0)
    expect(f.beacon).toHaveBeenCalledWith("/api/chat/voice/usage", expect.stringContaining('"audioOutTokens":900'))
    expect(e.getSnapshot()).toMatchObject({ state: "off", error: null })
  })

  it("reuses a still-valid secret on the next start", async () => {
    const f = fake()
    const { e } = await ready(f)
    e.stop()
    await e.start()
    expect(f.fetch.mock.calls.filter((c) => c[0] === "/api/chat/voice/session")).toHaveLength(1)
    expect(e.getSnapshot().state).toBe("listening")
  })
})
