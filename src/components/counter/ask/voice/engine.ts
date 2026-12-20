/**
 * The voice session, outside React: microphone, one WebRTC call to an OpenAI
 * Realtime session, the read-aloud queue, barge-in, usage and recovery.
 * `use-voice.ts` is a thin hook over this; everything here is plain objects
 * so it can be driven by tests with fake browser APIs (`VoiceDeps`).
 *
 * ## Audio on iOS (the owner's phone, often a home-screen web app)
 *
 * The answer's voice arrives as the call's remote WebRTC track and plays
 * through one <audio> element. WebRTC does the decoding, jitter buffering and
 * gapless joining (Opus, continuously, from the server's own output buffer),
 * so there is no per-chunk decoding to get right in Safari — the reason not to
 * stream MP3/PCM into Web Audio, which iOS cannot decode progressively without
 * MSE workarounds. It also lets the browser's echo canceller subtract the
 * phone's speaker from the mic, which barge-in in a loud room depends on.
 *
 * iOS unlocks playback only inside a user gesture, so `start()` — called from
 * the tap — creates the AudioContext and the <audio> element and calls
 * `play()`/`resume()` before its first `await`. `navigator.audioSession.type`
 * is set to `play-and-record` where Safari offers it (16.4+), which keeps the
 * voice on the loudspeaker at full volume while the mic is open.
 */
import {
  REALTIME_CALLS_URL,
  speakRequest,
} from "@/lib/chat/voice/config"
import { BargeInGate, levelFromSamples } from "@/lib/chat/voice/barge-in"
import { SentenceSplitter } from "@/lib/chat/voice/sentences"
import { SpeechQueue } from "@/lib/chat/voice/speech-queue"
import {
  addResponseUsage,
  addTranscriptionUsage,
  emptyVoiceUsage,
  isEmptyUsage,
  type VoiceUsage,
} from "@/lib/chat/voice/pricing"
import {
  deriveVoiceState,
  micErrorMessage,
  sessionErrorMessage,
  VOICE_ERRORS,
  type VoicePhase,
  type VoiceStateName,
} from "@/lib/chat/voice/state"
import { setVoiceLevel } from "./level-store"

export const SESSION_URL = "/api/chat/voice/session"
export const USAGE_URL = "/api/chat/voice/usage"

const LEVEL_INTERVAL_MS = 66
const USAGE_FLUSH_MS = 60_000
const CONNECT_TIMEOUT_MS = 10_000
const SPEAKING_TAIL_MS = 300
const MAX_RECONNECTS = 3

/** Transcripts of nothing: what speech models emit for a clatter or a cough. */
const NOISE_TRANSCRIPTS = new Set(["", "you", "thank you", "thanks for watching", "bye", "uh", "um", "hmm", "mm"])

export interface VoiceSnapshot {
  supported: boolean
  state: VoiceStateName
  partial: string
  error: string | null
}

export interface VoiceEvents {
  utterance(text: string): void
  bargeIn(): void
}

/** Everything the engine needs from the browser. Tests pass fakes. */
export interface VoiceDeps {
  supported(): boolean
  online(): boolean
  getUserMedia(c: MediaStreamConstraints): Promise<MediaStream>
  createPeer(): RTCPeerConnection
  fetch: typeof fetch
  createAudioContext(): AudioContext | null
  createAudioElement(): HTMLAudioElement | null
  beacon(url: string, body: string): void
  now(): number
  setInterval(fn: () => void, ms: number): unknown
  clearInterval(id: unknown): void
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
}

export function browserDeps(): VoiceDeps {
  return {
    supported: () =>
      typeof window !== "undefined" &&
      typeof window.RTCPeerConnection === "function" &&
      !!navigator.mediaDevices?.getUserMedia,
    online: () => typeof navigator === "undefined" || navigator.onLine !== false,
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
    createPeer: () => new RTCPeerConnection(),
    fetch: (...a) => fetch(...a),
    createAudioContext: () => {
      const Ctor =
        window.AudioContext ??
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      return Ctor ? new Ctor() : null
    },
    createAudioElement: () => {
      const el = document.createElement("audio")
      el.autoplay = true
      el.setAttribute("playsinline", "")
      return el
    },
    beacon: (url, body) => {
      const blob = new Blob([body], { type: "application/json" })
      if (!navigator.sendBeacon?.(url, blob)) {
        void fetch(url, { method: "POST", body, keepalive: true, headers: { "Content-Type": "application/json" } }).catch(() => {})
      }
    },
    now: () => performance.now(),
    setInterval: (fn, ms) => window.setInterval(fn, ms),
    clearInterval: (id) => window.clearInterval(id as number),
    setTimeout: (fn, ms) => window.setTimeout(fn, ms),
    clearTimeout: (id) => window.clearTimeout(id as number),
  }
}

interface ServerEvent {
  type: string
  item_id?: string
  delta?: string
  transcript?: string
  usage?: unknown
  response?: { id?: string; status?: string; metadata?: Record<string, string> | null; usage?: unknown }
  error?: { type?: string; code?: string; message?: string }
}

export class VoiceEngine {
  private phase: VoicePhase = "off"
  private hearing = false
  private speakingShown = false
  private partial = ""
  private error: string | null = null
  private snapshot: VoiceSnapshot
  private readonly isSupported: boolean

  private listeners = new Set<() => void>()
  private events: VoiceEvents | null = null

  private stream: MediaStream | null = null
  private pc: RTCPeerConnection | null = null
  private dc: RTCDataChannel | null = null
  private ctx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private frame: Float32Array<ArrayBuffer> | null = null
  private audioEl: HTMLAudioElement | null = null
  private levelTimer: unknown = null
  private usageTimer: unknown = null
  private tailTimer: unknown = null
  private secret: { value: string; expiresAtMs: number } | null = null
  private attempt = 0
  private reconnects = 0

  private readonly gate = new BargeInGate()
  private readonly splitter = new SentenceSplitter()
  private readonly queue: SpeechQueue
  private playing = false
  /** After a barge-in or cancel, the rest of that answer is not spoken. */
  private dropping = false
  private sentSeq = 0
  private cancelledSinceSend = false
  private heldBeforeReady: string[] = []
  private echoItems = new Set<string>()
  private currentItem: string | null = null
  private usage: VoiceUsage = emptyVoiceUsage()

  constructor(private readonly deps: VoiceDeps) {
    this.isSupported = deps.supported()
    this.snapshot = this.build()
    this.queue = new SpeechQueue((text, seq) => this.sendSpeech(text, seq))
  }

  // ── store plumbing (useSyncExternalStore) ──────────────────────────────
  subscribe = (l: () => void): (() => void) => {
    this.listeners.add(l)
    return () => {
      this.listeners.delete(l)
    }
  }
  getSnapshot = (): VoiceSnapshot => this.snapshot
  setEvents(events: VoiceEvents | null): void {
    this.events = events
  }

  private build(): VoiceSnapshot {
    return {
      supported: this.isSupported,
      state: deriveVoiceState({ phase: this.phase, hearing: this.hearing, speaking: this.speakingShown }),
      partial: this.partial,
      error: this.error,
    }
  }

  private changed(): void {
    const next = this.build()
    const prev = this.snapshot
    if (
      next.state === prev.state &&
      next.partial === prev.partial &&
      next.error === prev.error &&
      next.supported === prev.supported
    )
      return
    this.snapshot = next
    for (const l of this.listeners) l()
  }

  // ── public API ────────────────────────────────────────────────────────
  start = async (): Promise<void> => {
    if (this.phase === "connecting" || this.phase === "ready") return
    if (!this.isSupported) return this.fail(VOICE_ERRORS.unsupported)
    if (!this.deps.online()) return this.fail(VOICE_ERRORS.offline)

    // Everything that needs the tap happens before the first await.
    this.unlockAudio()
    const attempt = ++this.attempt
    this.phase = "connecting"
    this.error = null
    this.reconnects = 0
    this.changed()

    const micP = this.deps
      .getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      })
      .then((s) => ({ ok: true as const, s }), (e: unknown) => ({ ok: false as const, e }))
    const secretP = this.fetchSecret()

    const mic = await micP
    if (attempt !== this.attempt) {
      if (mic.ok) mic.s.getTracks().forEach((t) => t.stop())
      return
    }
    if (!mic.ok) {
      void secretP.catch(() => {})
      return this.fail(micErrorMessage(mic.e))
    }
    this.stream = mic.s
    const track = mic.s.getAudioTracks()[0]
    if (track) track.onended = () => this.lost(VOICE_ERRORS.micBusy)
    this.startMeter(mic.s)

    try {
      await secretP
      if (attempt !== this.attempt) return
      await this.connect(attempt)
    } catch (err) {
      if (attempt !== this.attempt) return
      this.fail(err instanceof VoiceError ? err.message : VOICE_ERRORS.failed)
    }
  }

  stop = (): void => {
    this.attempt++
    this.flushUsage()
    this.teardown(true)
    this.phase = "off"
    this.error = null
    this.hearing = false
    this.partial = ""
    this.setSpeaking(false, true)
    this.changed()
  }

  speakDelta = (text: string): void => {
    if (this.phase === "off" || this.phase === "error" || this.dropping || !text) return
    for (const s of this.splitter.push(text)) this.enqueue(s)
  }

  speakEnd = (): void => {
    if (this.dropping) {
      this.dropping = false
      this.splitter.reset()
      return
    }
    if (this.phase === "off" || this.phase === "error") return
    for (const s of this.splitter.flush()) this.enqueue(s)
  }

  cancelSpeech = (): void => {
    this.silence()
    this.dropping = true
    this.refreshSpeaking()
  }

  // ── speaking ──────────────────────────────────────────────────────────
  private enqueue(sentence: string): void {
    if (this.phase === "connecting") {
      this.heldBeforeReady.push(sentence)
      return
    }
    this.queue.enqueue(sentence)
    this.refreshSpeaking()
  }

  private sendSpeech(text: string, seq: number): void {
    this.sentSeq = seq
    this.cancelledSinceSend = false
    if (this.audioEl) this.audioEl.muted = false
    this.send(speakRequest(text, seq))
  }

  /** Stop the voice now: cut audio locally first, then tell the server. */
  private silence(): void {
    const wasActive = this.queue.busy || this.playing
    if (this.audioEl) this.audioEl.muted = true
    this.queue.cancel()
    this.splitter.reset()
    this.heldBeforeReady = []
    this.cancelledSinceSend = true
    this.playing = false
    if (wasActive) {
      this.send({ type: "response.cancel" })
      this.send({ type: "output_audio_buffer.clear" })
    }
  }

  private refreshSpeaking(): void {
    const active = this.queue.busy || this.playing
    this.setSpeaking(active, false)
  }

  /** Rising edge at once; falling edge after a short tail so seams don't flicker. */
  private setSpeaking(active: boolean, immediate: boolean): void {
    if (this.tailTimer !== null) {
      this.deps.clearTimeout(this.tailTimer)
      this.tailTimer = null
    }
    if (active || immediate) {
      if (this.speakingShown !== active) {
        this.speakingShown = active
        this.changed()
      }
      return
    }
    if (!this.speakingShown) return
    this.tailTimer = this.deps.setTimeout(() => {
      this.tailTimer = null
      if (!this.queue.busy && !this.playing) {
        this.speakingShown = false
        this.changed()
      }
    }, SPEAKING_TAIL_MS)
  }

  private bargeIn(): void {
    const active = this.queue.busy || this.playing || this.speakingShown
    if (!active) return
    this.silence()
    this.dropping = true
    this.setSpeaking(false, true)
    this.events?.bargeIn()
  }

  // ── server events ─────────────────────────────────────────────────────
  /** Public for tests; the data channel calls it with each parsed message. */
  handleServerEvent(ev: ServerEvent): void {
    const now = this.deps.now()
    switch (ev.type) {
      case "input_audio_buffer.speech_started": {
        const id = ev.item_id ?? null
        const verdict = this.gate.speechStarted(id, now, this.playing)
        if (verdict === "barge") {
          this.bargeIn()
          this.beginUtterance(id)
        }
        break
      }
      case "input_audio_buffer.speech_stopped":
        if (this.hearing) {
          this.hearing = false
          this.changed()
        }
        break
      case "conversation.item.input_audio_transcription.delta": {
        const id = ev.item_id ?? null
        if (id && (this.echoItems.has(id) || this.gate.pendingItem() === id)) break
        if (id !== this.currentItem) this.beginUtterance(id)
        this.partial += ev.delta ?? ""
        this.changed()
        break
      }
      case "conversation.item.input_audio_transcription.completed": {
        addTranscriptionUsage(this.usage, ev.usage)
        const id = ev.item_id ?? null
        if (id && (this.echoItems.has(id) || this.gate.pendingItem() === id)) {
          this.echoItems.delete(id)
          break
        }
        const text = (ev.transcript ?? "").trim()
        this.partial = ""
        this.currentItem = null
        this.changed()
        if (!isNoise(text)) {
          // A new question: whatever answer was being dropped is over.
          this.dropping = false
          this.splitter.reset()
          this.events?.utterance(text)
        }
        break
      }
      case "conversation.item.input_audio_transcription.failed":
        if (ev.item_id === this.currentItem) {
          this.partial = ""
          this.currentItem = null
          this.changed()
        }
        break
      case "response.done": {
        addResponseUsage(this.usage, ev.response?.usage)
        const seq = Number(ev.response?.metadata?.voice_seq)
        const current = Number.isFinite(seq) ? seq === this.sentSeq : !this.cancelledSinceSend
        if (current && !this.cancelledSinceSend) {
          this.queue.responseDone()
          this.refreshSpeaking()
        }
        break
      }
      case "output_audio_buffer.started":
        if (!this.cancelledSinceSend) {
          this.playing = true
          this.refreshSpeaking()
        }
        break
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.playing = false
        this.refreshSpeaking()
        break
      case "error": {
        const code = ev.error?.code ?? ""
        const message = ev.error?.message ?? ""
        if (/expired/i.test(code) || /expired/i.test(message)) {
          void this.reconnect()
          break
        }
        // A refused read-aloud must not wedge the queue.
        if (this.queue.busy && /response/i.test(code + message)) {
          this.queue.responseDone()
          this.refreshSpeaking()
        }
        console.warn("[voice] realtime error", code, message)
        break
      }
    }
  }

  private beginUtterance(id: string | null): void {
    this.currentItem = id
    this.partial = ""
    this.hearing = true
    this.changed()
  }

  // ── connection ───────────────────────────────────────────────────────
  private unlockAudio(): void {
    const nav = (typeof navigator !== "undefined" ? navigator : null) as
      | (Navigator & { audioSession?: { type: string } })
      | null
    try {
      if (nav?.audioSession) nav.audioSession.type = "play-and-record"
    } catch {
      /* older Safari: no audio session API */
    }
    if (!this.ctx) this.ctx = this.deps.createAudioContext()
    void this.ctx?.resume?.().catch(() => {})
    if (!this.audioEl) this.audioEl = this.deps.createAudioElement()
    if (this.audioEl) {
      this.audioEl.muted = false
      void this.audioEl.play?.()?.catch?.(() => {})
    }
  }

  private async fetchSecret(): Promise<string> {
    const nowMs = Date.now()
    if (this.secret && this.secret.expiresAtMs - 30_000 > nowMs) return this.secret.value
    let res: Response
    try {
      res = await this.deps.fetch(SESSION_URL, { method: "POST", credentials: "same-origin" })
    } catch {
      throw new VoiceError(this.deps.online() ? VOICE_ERRORS.failed : VOICE_ERRORS.offline)
    }
    const body = (await res.json().catch(() => null)) as { value?: string; expiresAt?: number | null; error?: string } | null
    if (!res.ok || !body?.value) throw new VoiceError(sessionErrorMessage(res.status, body))
    this.secret = {
      value: body.value,
      expiresAtMs: typeof body.expiresAt === "number" ? body.expiresAt * 1000 : nowMs + 60_000,
    }
    return body.value
  }

  private async connect(attempt: number): Promise<void> {
    const stream = this.stream
    if (!stream) throw new VoiceError(VOICE_ERRORS.failed)
    const secret = await this.fetchSecret()
    const pc = this.deps.createPeer()
    this.pc = pc
    pc.ontrack = (e) => {
      if (!this.audioEl) return
      this.audioEl.srcObject = e.streams[0] ?? new MediaStream([e.track])
      void this.audioEl.play?.()?.catch?.(() => {})
    }
    for (const t of stream.getAudioTracks()) pc.addTrack(t, stream)
    const dc = pc.createDataChannel("oai-events")
    this.dc = dc
    dc.onmessage = (m) => {
      try {
        this.handleServerEvent(JSON.parse(String(m.data)) as ServerEvent)
      } catch {
        /* a malformed event is skipped, never fatal */
      }
    }
    pc.onconnectionstatechange = () => {
      if (this.pc !== pc) return
      if (pc.connectionState === "failed" || pc.connectionState === "closed") void this.reconnect()
    }
    dc.onclose = () => {
      if (this.pc === pc && this.phase === "ready") void this.reconnect()
    }

    const opened = new Promise<void>((resolve, reject) => {
      const timer = this.deps.setTimeout(() => reject(new VoiceError(VOICE_ERRORS.failed)), CONNECT_TIMEOUT_MS)
      dc.onopen = () => {
        this.deps.clearTimeout(timer)
        resolve()
      }
    })

    const offer = await pc.createOffer()
    await pc.setLocalDescription(offer)
    let sdp: Response
    try {
      sdp = await this.deps.fetch(REALTIME_CALLS_URL, {
        method: "POST",
        body: offer.sdp,
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/sdp" },
      })
    } catch {
      throw new VoiceError(this.deps.online() ? VOICE_ERRORS.failed : VOICE_ERRORS.offline)
    }
    if (!sdp.ok) {
      // An expired or used-up secret: forget it so the next try mints one.
      this.secret = null
      throw new VoiceError(VOICE_ERRORS.failed)
    }
    await pc.setRemoteDescription({ type: "answer", sdp: await sdp.text() })
    await opened
    if (attempt !== this.attempt || this.pc !== pc) return

    this.phase = "ready"
    this.error = null
    this.changed()
    if (this.usageTimer === null) this.usageTimer = this.deps.setInterval(() => this.flushUsage(), USAGE_FLUSH_MS)
    const held = this.heldBeforeReady
    this.heldBeforeReady = []
    for (const s of held) this.queue.enqueue(s)
    this.refreshSpeaking()
  }

  /** The call dropped or the session ended: renew it without bothering the owner. */
  private async reconnect(): Promise<void> {
    if (this.phase !== "ready" && this.phase !== "connecting") return
    if (this.reconnects >= MAX_RECONNECTS) return this.lost(VOICE_ERRORS.dropped)
    if (!this.deps.online()) return this.lost(VOICE_ERRORS.offline)
    this.reconnects++
    const attempt = ++this.attempt
    this.closePeer()
    this.silence()
    this.secret = null
    this.playing = false
    this.hearing = false
    this.partial = ""
    this.phase = "connecting"
    this.changed()
    try {
      await this.connect(attempt)
      if (attempt === this.attempt) this.reconnects = 0
    } catch {
      if (attempt === this.attempt) this.lost(VOICE_ERRORS.dropped)
    }
  }

  private send(event: unknown): void {
    const dc = this.dc
    if (dc && dc.readyState === "open") dc.send(JSON.stringify(event))
  }

  private startMeter(stream: MediaStream): void {
    const ctx = this.ctx
    if (ctx) {
      try {
        const src = ctx.createMediaStreamSource(stream)
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 1024
        src.connect(analyser)
        this.analyser = analyser
        this.frame = new Float32Array(analyser.fftSize)
      } catch {
        this.analyser = null
      }
    }
    this.levelTimer = this.deps.setInterval(() => this.tickLevel(), LEVEL_INTERVAL_MS)
  }

  /** Public for tests: one meter reading. */
  tickLevel(level?: number): void {
    let l = level ?? 0
    if (level === undefined && this.analyser && this.frame) {
      this.analyser.getFloatTimeDomainData(this.frame)
      l = levelFromSamples(this.frame)
    }
    setVoiceLevel(l)
    const pendingId = this.gate.pendingItem()
    const verdict = this.gate.sample(l, this.deps.now(), this.playing)
    if (verdict === "barge") {
      this.bargeIn()
      this.beginUtterance(pendingId)
    } else if (verdict === "echo" && pendingId) {
      this.echoItems.add(pendingId)
    }
  }

  private flushUsage(): void {
    if (isEmptyUsage(this.usage)) return
    const body = JSON.stringify(this.usage)
    this.usage = emptyVoiceUsage()
    try {
      this.deps.beacon(USAGE_URL, body)
    } catch {
      /* usage is best-effort; the voice must not fail over it */
    }
  }

  private fail(message: string): void {
    this.teardown(false)
    this.phase = "error"
    this.error = message
    this.hearing = false
    this.partial = ""
    this.setSpeaking(false, true)
    this.changed()
  }

  private lost(message: string): void {
    this.attempt++
    this.flushUsage()
    this.fail(message)
  }

  private closePeer(): void {
    const pc = this.pc
    const dc = this.dc
    this.pc = null
    this.dc = null
    if (dc) {
      dc.onmessage = null
      dc.onclose = null
      dc.onopen = null
      try {
        dc.close()
      } catch {
        /* already closed */
      }
    }
    if (pc) {
      pc.ontrack = null
      pc.onconnectionstatechange = null
      try {
        pc.close()
      } catch {
        /* already closed */
      }
    }
  }

  private teardown(full: boolean): void {
    this.closePeer()
    this.silence()
    this.dropping = false
    this.gate.reset()
    this.echoItems.clear()
    this.currentItem = null
    if (this.levelTimer !== null) this.deps.clearInterval(this.levelTimer)
    if (this.usageTimer !== null) this.deps.clearInterval(this.usageTimer)
    this.levelTimer = null
    this.usageTimer = null
    setVoiceLevel(0)
    if (this.stream) {
      for (const t of this.stream.getTracks()) {
        t.onended = null
        t.stop()
      }
    }
    this.stream = null
    this.analyser = null
    this.frame = null
    if (this.audioEl) {
      this.audioEl.pause?.()
      this.audioEl.srcObject = null
    }
    if (full) {
      void this.ctx?.close?.().catch(() => {})
      this.ctx = null
    }
  }
}

class VoiceError extends Error {}

function isNoise(text: string): boolean {
  const t = text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").trim()
  return NOISE_TRANSCRIPTS.has(t)
}
