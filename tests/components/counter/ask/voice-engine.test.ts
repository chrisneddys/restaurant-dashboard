/*
 * The voice engine against fake browser APIs: connect, utterances, read-aloud
 * order, barge-in vs. echo, errors and cleanup. What this cannot cover (real
 * WebRTC, real audio, iOS) is listed in the engine's module comment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { VoiceEngine, type VoiceDeps } from "@/components/counter/ask/voice/engine"
import { VOICE_ERRORS, VOICE_NOTES } from "@/lib/chat/voice/state"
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

function fake(
  opts: {
    session?: Response
    gumError?: unknown
    supported?: boolean
    sdp?: () => Promise<Response>
    extra?: Partial<VoiceDeps>
    noOpen?: boolean
  } = {},
): Fake {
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
    if (opts.sdp) return opts.sdp()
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
        if (!opts.noOpen) queueMicrotask(() => dc.onopen?.())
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
    ...opts.extra,
  }
  return { deps, sent, track, pcClose, beacon, fetch: fetchMock, gum, audio, clock }
}

async function ready(f: Fake, events = { utterance: vi.fn(), bargeIn: vi.fn() }) {
  const e = new VoiceEngine(f.deps)
  e.setEvents(events)
  await e.start()
  return { e, events }
}

/** The chunk each read-aloud request carried, without its <read> wrapper. */
const spoken = (f: Fake) =>
  f.sent
    .filter((s) => s.type === "response.create")
    .map((s) => /<read>\n([\s\S]*)\n<\/read>/.exec(s.response!.input[0].content[0].text)![1])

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

  it("a question over the answer: the voice holds at once, the answer stops only when the words are a question", async () => {
    const f = fake()
    const { e, events } = await ready(f)
    e.speakDelta("One. Two. Three. ")
    e.handleServerEvent({ type: "output_audio_buffer.started" })
    f.clock.t = 1000
    e.tickLevel(0.8)
    f.clock.t = 1050
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "b1" })
    // Held: muted and cancelled at once, but the page is NOT told yet.
    expect(events.bargeIn).not.toHaveBeenCalled()
    expect(f.audio.muted).toBe(true)
    const types = f.sent.map((s) => s.type)
    expect(types.slice(-2)).toEqual(["response.cancel", "output_audio_buffer.clear"])
    expect(e.getSnapshot().state).toBe("hearing")
    // The rest of the answer keeps streaming in, but nothing is read while held...
    const before = spoken(f).length
    e.speakDelta("Four. Five. ")
    e.handleServerEvent({ type: "response.done", response: { metadata: { voice_seq: "1" } } })
    expect(spoken(f)).toHaveLength(before)
    // ...the owner's new question stops the answer and goes to the page first.
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "b1", transcript: "Stop, what about Hollywood?" })
    expect(events.bargeIn).toHaveBeenCalledTimes(1)
    expect(events.bargeIn).toHaveBeenCalledWith("Stop, what about Hollywood?")
    expect(events.utterance).not.toHaveBeenCalled()
    // The stopped answer's tail is not read; the next answer is.
    e.speakDelta("Six. ")
    e.speakEnd()
    e.speakDelta("Hollywood sold $3,900. ")
    e.speakDelta("x")
    expect(spoken(f).at(-1)).toBe("Hollywood sold $3,900.")
    expect(spoken(f)).not.toContain("Six.")
    expect(f.audio.muted).toBe(false)
  })

  it("noise over the answer never stops it: reading resumes from the first sentence not heard", async () => {
    const f = fake()
    const { e, events } = await ready(f)
    // VAD fires in the gap before any audio has played (the 0.5–1.5 s window).
    e.speakDelta("Glendale sold $4,210. Labor was 28%. ")
    expect(spoken(f)).toEqual(["Glendale sold $4,210."])
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "n1" })
    expect(f.audio.muted).toBe(true)
    e.speakDelta("Food cost was 31%. ")
    e.handleServerEvent({ type: "input_audio_buffer.speech_stopped", item_id: "n1" })
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "n1", transcript: "uh" })
    expect(events.bargeIn).not.toHaveBeenCalled()
    expect(events.utterance).not.toHaveBeenCalled()
    // Nothing had been heard, so the first sentence is read again, then the rest.
    expect(spoken(f).at(-1)).toBe("Glendale sold $4,210. Labor was 28%. Food cost was 31%.")
    expect(f.audio.muted).toBe(false)
    expect(e.getSnapshot()).toMatchObject({ state: "speaking", note: "Didn't catch that. Still reading." })
    vi.advanceTimersByTime(3000)
    expect(e.getSnapshot().note).toBeNull()
  })

  it("a single stray word mid-answer is noise; a hold that never gets a transcript resumes by itself", async () => {
    const f = fake()
    const { e, events } = await ready(f)
    e.speakDelta("One thing. Two things. ")
    e.handleServerEvent({ type: "response.done", response: { metadata: { voice_seq: "1" } } })
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "n2" })
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "n2", transcript: "Glendale." })
    expect(events.bargeIn).not.toHaveBeenCalled()
    expect(e.getSnapshot().state).toBe("speaking")

    const sentBefore = spoken(f).length
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "n3" })
    e.handleServerEvent({ type: "input_audio_buffer.speech_stopped", item_id: "n3" })
    expect(spoken(f)).toHaveLength(sentBefore)
    vi.advanceTimersByTime(3100)
    expect(spoken(f).length).toBeGreaterThan(sentBefore)
    expect(e.getSnapshot().state).toBe("speaking")
  })

  it("resumes from the sentence in progress, not from the start, when audio had been playing", async () => {
    const f = fake()
    const { e } = await ready(f)
    e.speakDelta("Short one. ")
    e.speakDelta("A second sentence that is a good deal longer than the first one was. Third. ")
    e.handleServerEvent({ type: "output_audio_buffer.started" })
    e.handleServerEvent({ type: "response.done", response: { metadata: { voice_seq: "1" } } })
    // "Short one." (11 chars) is ~1 s of speech; 1.2 s in, the second is in progress.
    f.clock.t = 1200
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "n4" })
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "n4", transcript: "hmm" })
    expect(spoken(f).at(-1)).toBe("A second sentence that is a good deal longer than the first one was. Third.")
  })

  it('"stop" stops the reading and asks nothing', async () => {
    const f = fake()
    const { e, events } = await ready(f)
    e.speakDelta("One. Two. Three. ")
    e.handleServerEvent({ type: "output_audio_buffer.started" })
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "s1" })
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "s1", transcript: "Stop talking." })
    expect(events.bargeIn).not.toHaveBeenCalled()
    expect(events.utterance).not.toHaveBeenCalled()
    const n = spoken(f).length
    e.speakDelta("Four. Five. ")
    e.handleServerEvent({ type: "response.done", response: { metadata: { voice_seq: "1" } } })
    expect(spoken(f)).toHaveLength(n)
    expect(e.getSnapshot()).toMatchObject({ state: "listening", note: "Stopped reading." })
    // The answer ends; the next one is read.
    e.speakEnd()
    e.speakDelta("Next answer. ")
    e.speakDelta("x")
    expect(spoken(f).at(-1)).toBe("Next answer.")
  })

  it("after a stop once the answer had finished streaming, the next answer is still read", async () => {
    const f = fake()
    const { e } = await ready(f)
    e.speakDelta("One. Two. ")
    e.speakEnd()
    e.cancelSpeech()
    e.speakDelta("Fresh answer. ")
    e.speakDelta("x")
    expect(spoken(f).at(-1)).toBe("Fresh answer.")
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
    expect(e.getSnapshot()).toMatchObject({ state: "speaking", partial: "", note: "That sounded like the speaker. Still reading." })
    expect(f.sent.some((s) => s.type === "response.cancel")).toBe(false)
  })

  it("a quiet owner the level gate took for echo is still heard: 3+ words that are not what is being read", async () => {
    const f = fake()
    const { e, events } = await ready(f)
    e.speakDelta("Sales were up. More soon. ")
    e.handleServerEvent({ type: "output_audio_buffer.started" })
    f.clock.t = 1000
    e.handleServerEvent({ type: "input_audio_buffer.speech_started", item_id: "q1" })
    for (let t = 1066; t <= 1700; t += 66) {
      f.clock.t = t
      e.tickLevel(0) // an iPhone whose meter reads nothing
    }
    e.handleServerEvent({ type: "conversation.item.input_audio_transcription.completed", item_id: "q1", transcript: "What about labor at Hollywood?" })
    expect(events.bargeIn).toHaveBeenCalledWith("What about labor at Hollywood?")
  })

  it("checks the numbers the voice said against the chunk: a mismatch stops reading and says so", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const f = fake()
    const { e } = await ready(f)
    e.speakDelta("Glendale sold $2,140.50 at 27.4% labor. Next. ")
    e.handleServerEvent({ type: "response.created", response: { id: "r1", metadata: { voice_seq: "1" } } })
    e.handleServerEvent({
      type: "response.output_audio_transcript.done",
      response_id: "r1",
      transcript: "Glendale sold two thousand one hundred forty dollars and fifty cents at twenty-seven point four percent labor.",
    })
    expect(f.sent.some((s) => s.type === "response.cancel")).toBe(false)
    e.handleServerEvent({ type: "response.done", response: { id: "r1", metadata: { voice_seq: "1" } } })
    e.handleServerEvent({ type: "response.created", response: { id: "r2", metadata: { voice_seq: "2" } } })
    e.speakDelta("Hollywood did $3,900. ")
    e.handleServerEvent({ type: "response.output_audio_transcript.done", response_id: "r2", transcript: "Next." })
    expect(f.sent.some((s) => s.type === "response.cancel")).toBe(false)
    e.handleServerEvent({ type: "response.done", response: { id: "r2", metadata: { voice_seq: "2" } } })
    e.handleServerEvent({ type: "output_audio_buffer.started" })
    e.handleServerEvent({ type: "response.created", response: { id: "r3", metadata: { voice_seq: "3" } } })
    e.handleServerEvent({ type: "response.output_audio_transcript.done", response_id: "r3", transcript: "Hollywood did $3,600." })
    expect(f.sent.map((s) => s.type).slice(-2)).toEqual(["response.cancel", "output_audio_buffer.clear"])
    expect(e.getSnapshot()).toMatchObject({ state: "listening", note: "Read the numbers on screen" })
    expect(warn).toHaveBeenCalledWith("[voice] read-aloud-numbers-mismatch", { seq: 3 })
    warn.mockRestore()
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

  it("a clean stop says final with the session id, once; periodic flushes do not", async () => {
    const f = fake({
      session: new Response(
        JSON.stringify({ value: "ek_1", expiresAt: Date.now() / 1000 + 600, voiceSessionId: "res-1" }),
        { status: 200 },
      ),
    })
    const { e } = await ready(f)
    e.handleServerEvent({ type: "response.done", response: { usage: { output_token_details: { audio_tokens: 900 } } } })
    e.stop()
    e.stop()
    expect(f.beacon).toHaveBeenCalledTimes(1)
    expect(JSON.parse(f.beacon.mock.calls[0][1])).toMatchObject({ audioOutTokens: 900, voiceSessionId: "res-1", final: true })
  })

  it("a lost session never says final, even when stop() follows", async () => {
    const f = fake({
      session: new Response(
        JSON.stringify({ value: "ek_1", expiresAt: Date.now() / 1000 + 600, voiceSessionId: "res-3" }),
        { status: 200 },
      ),
    })
    const { e } = await ready(f)
    e.handleServerEvent({ type: "response.done", response: { usage: { output_token_details: { audio_tokens: 900 } } } })
    ;(f.track.onended as () => void)()
    expect(e.getSnapshot().state).toBe("error")
    e.stop()
    expect(f.beacon).toHaveBeenCalledTimes(1)
    const body = JSON.parse(f.beacon.mock.calls[0][1])
    expect(body).toMatchObject({ audioOutTokens: 900, voiceSessionId: "res-3" })
    expect(body.final).toBeUndefined()
  })

  it("a clean stop with nothing used still releases the reserve", async () => {
    const f = fake({
      session: new Response(
        JSON.stringify({ value: "ek_1", expiresAt: Date.now() / 1000 + 600, voiceSessionId: "res-2" }),
        { status: 200 },
      ),
    })
    const { e } = await ready(f)
    e.stop()
    expect(JSON.parse(f.beacon.mock.calls[0][1])).toMatchObject({ voiceSessionId: "res-2", final: true })
  })

  it("a failed SDP exchange clears the connect timer and leaves no unhandled rejection", async () => {
    const f = fake({ sdp: async () => new Response("no", { status: 500 }) })
    const { e } = await ready(f)
    expect(e.getSnapshot()).toMatchObject({ state: "error", error: VOICE_ERRORS.failed })
    expect(vi.getTimerCount()).toBe(0)
  })

  it("a fetch that times out says so in plain words, and every fetch carries a timeout signal", async () => {
    const signals: (AbortSignal | undefined)[] = []
    const f = fake({
      sdp: async () => {
        throw Object.assign(new Error("timed out"), { name: "TimeoutError" })
      },
      extra: { timeoutSignal: () => new AbortController().signal },
    })
    const orig = f.deps.fetch
    f.deps.fetch = ((url: string, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined)
      return orig(url, init)
    }) as typeof fetch
    const { e } = await ready(f)
    expect(e.getSnapshot()).toMatchObject({ state: "error", error: VOICE_ERRORS.slow })
    expect(signals).toHaveLength(2)
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true)
  })

  it("ends the session cleanly at the server's maxSessionMs", async () => {
    const f = fake({
      session: new Response(JSON.stringify({ value: "ek_2", expiresAt: Date.now() / 1000 + 600, maxSessionMs: 60_000 }), { status: 200 }),
    })
    const { e } = await ready(f)
    expect(e.getSnapshot().state).toBe("listening")
    vi.advanceTimersByTime(60_001)
    expect(e.getSnapshot()).toMatchObject({ state: "off", error: null, note: VOICE_NOTES.timedOut })
    expect(f.track.stop).toHaveBeenCalled()
  })

  it("stops cleanly when the page is hidden, and a mic track ended by hiding is not 'another app'", async () => {
    let hide: (() => void) | null = null
    let hidden = false
    const off = vi.fn()
    const f = fake({
      extra: {
        onHidden: (fn) => {
          hide = fn
          return off
        },
        hidden: () => hidden,
      },
    })
    const { e } = await ready(f)
    hidden = true
    ;(f.track.onended as () => void)()
    expect(e.getSnapshot()).toMatchObject({ state: "off", error: null })
    expect(off).toHaveBeenCalled()

    hidden = false
    await e.start()
    expect(e.getSnapshot().state).toBe("listening")
    hide!()
    expect(e.getSnapshot()).toMatchObject({ state: "off", error: null })
  })

  it("routes the level meter through a silent gain to the destination (WebKit skips unconnected nodes)", async () => {
    const connects: string[] = []
    const node = (name: string) => ({
      connect: (to: { name: string }) => connects.push(`${name}->${to.name}`),
      disconnect: vi.fn(),
      name,
    })
    const gain = { ...node("gain"), gain: { value: 1 } }
    const ctx = {
      resume: async () => {},
      close: async () => {},
      createMediaStreamSource: () => node("src"),
      createAnalyser: () => ({ ...node("analyser"), fftSize: 0, getFloatTimeDomainData: () => {} }),
      createGain: () => gain,
      destination: { name: "destination" },
    }
    const f = fake({ extra: { createAudioContext: () => ctx as unknown as AudioContext } })
    const { e } = await ready(f)
    expect(connects).toEqual(["src->analyser", "analyser->gain", "gain->destination"])
    expect(gain.gain.value).toBe(0)
    e.stop()
    expect(gain.disconnect).toHaveBeenCalled()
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
