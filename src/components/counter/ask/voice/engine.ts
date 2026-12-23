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
 *
 * ## Talking over the answer, in a loud kitchen
 *
 * The server's VAD fires on clatter, coughs and the speaker itself. So a
 * `speech_started` while an answer is being read only HOLDS the voice: audio
 * is muted at once (it feels instant), the response in flight is cancelled,
 * and the sentences not heard yet go back to the front of the queue. The
 * answer on screen keeps streaming. What happens next waits for the
 * transcript:
 *
 *   - noise ("uh", a clatter, one stray word): reading resumes from the first
 *     sentence that was not heard, and a short note says so;
 *   - "stop", "quiet", "stop talking": reading stops, nothing is asked;
 *   - a real question: the answer is stopped (`bargeIn(question)`) and the
 *     question asked first.
 *
 * A transcript the level gate suspected of being echo is still read: three or
 * more words that are not what the speaker was just saying are the owner.
 * Nothing is dropped without a brief visible note.
 *
 * ## Numbers read aloud are checked
 *
 * Each read-aloud response's own transcript is compared with the numbers in
 * the chunk that was sent (`checkSpokenNumbers`). On a mismatch the voice
 * stops and the owner is told to read the numbers on screen.
 */
import {
  REALTIME_CALLS_URL,
  speakRequest,
} from "@/lib/chat/voice/config"
import {
  BargeInGate,
  classifyUtterance,
  echoOf,
  levelFromSamples,
  MIN_BARGE_WORDS,
  MIN_SUSPECT_WORDS,
  wordCount,
} from "@/lib/chat/voice/barge-in"
import { checkSpokenNumbers, SentenceSplitter } from "@/lib/chat/voice/sentences"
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
  VOICE_NOTES,
  type VoicePhase,
  type VoiceStateName,
} from "@/lib/chat/voice/state"
import { setVoiceLevel } from "./level-store"

export const SESSION_URL = "/api/chat/voice/session"
/** Where the call itself is made (the browser talks to OpenAI directly). */
const REALTIME_ORIGIN = new URL(REALTIME_CALLS_URL).origin
export const USAGE_URL = "/api/chat/voice/usage"

const LEVEL_INTERVAL_MS = 66
const USAGE_FLUSH_MS = 60_000
const CONNECT_TIMEOUT_MS = 10_000
/** The session route and the SDP exchange each get this long. */
export const FETCH_TIMEOUT_MS = 8_000
const SPEAKING_TAIL_MS = 300
const MAX_RECONNECTS = 3
/** How long a short note stays up. */
const NOTE_MS = 2_500
const NUMBERS_NOTE_MS = 8_000
/** A hold with no transcript after the speech stopped resumes after this long. */
const HOLD_AFTER_STOP_MS = 3_000
/** ...and after this long in any case (VAD never said the speech stopped). */
const HOLD_MAX_MS = 15_000
/**
 * Speech rate used to guess how much of the audio already played was heard,
 * set a little slow so a hold re-reads the sentence in progress rather than
 * skipping it (~150 words a minute is ~14 characters a second).
 */
const HEARD_CHARS_PER_MS = 0.012
/** Read-aloud chunks remembered for telling the speaker's echo from the owner. */
const RECENT_READ = 6

export interface VoiceSnapshot {
  supported: boolean
  state: VoiceStateName
  partial: string
  error: string | null
  /** A short note for a moment ("Didn't catch that. Still reading."), or null. */
  note: string | null
}

export interface VoiceEvents {
  /** A finished question while nothing was being read. */
  utterance(text: string): void
  /** The owner asked `question` over the answer being read: stop it, ask this first. */
  bargeIn(question: string): void
  /** "Stop" said while nothing was being read: give up on the answer being worked out. */
  stop?(): void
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
  /** A signal that aborts after `ms` (AbortSignal.timeout). Optional for tests. */
  timeoutSignal?(ms: number): AbortSignal | undefined
  /** Call `fn` when the page is hidden; returns the unsubscribe. Optional for tests. */
  onHidden?(fn: () => void): () => void
  /** Is the page hidden now? */
  hidden?(): boolean
  /** Open a connection to `origin` ahead of the first request to it. Optional for tests. */
  preconnect?(origin: string): void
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
    timeoutSignal: (ms) =>
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined,
    preconnect: (origin) => {
      if (typeof document === "undefined") return
      if (document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) return
      const link = document.createElement("link")
      link.rel = "preconnect"
      link.href = origin
      link.crossOrigin = "anonymous"
      document.head.appendChild(link)
    },
    onHidden: (fn) => {
      const on = () => {
        if (document.visibilityState === "hidden") fn()
      }
      document.addEventListener("visibilitychange", on)
      return () => document.removeEventListener("visibilitychange", on)
    },
    hidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
  }
}

interface ServerEvent {
  type: string
  item_id?: string
  response_id?: string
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
  private note: string | null = null
  private noteTimer: unknown = null
  private snapshot: VoiceSnapshot
  private readonly isSupported: boolean

  private listeners = new Set<() => void>()
  private events: VoiceEvents | null = null

  private stream: MediaStream | null = null
  private pc: RTCPeerConnection | null = null
  private dc: RTCDataChannel | null = null
  private ctx: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private meterNodes: AudioNode[] = []
  private frame: Float32Array<ArrayBuffer> | null = null
  private audioEl: HTMLAudioElement | null = null
  private levelTimer: unknown = null
  private usageTimer: unknown = null
  private tailTimer: unknown = null
  private sessionTimer: unknown = null
  private holdTimer: unknown = null
  private offHidden: (() => void) | null = null
  private secret: { value: string; expiresAtMs: number; maxSessionMs: number | null } | null = null
  private secretInFlight: Promise<string> | null = null
  /** The id the session route booked its spend reserve under; sent with every usage post. */
  private voiceSessionId: string | null = null
  private attempt = 0
  private reconnects = 0

  private readonly gate = new BargeInGate()
  private readonly splitter = new SentenceSplitter()
  private readonly queue: SpeechQueue
  private playing = false
  /** After a barge-in or cancel, the rest of that answer is not spoken. */
  private dropping = false
  /** Answer text is streaming in: `speakDelta` since the last `speakEnd`. */
  private answerOpen = false
  /** The voice is held while the owner may be talking (see the module comment). */
  private held: { item: string | null } | null = null
  /** Chunks sent whose audio is not known to have finished, in order. */
  private spokenLog: { seq: number; sentences: string[]; done: boolean }[] = []
  /** When the answer's audio started playing (now() time), or null. */
  private playStart: number | null = null
  private recentRead: string[] = []
  private chunkBySeq = new Map<number, string>()
  private responseSeq = new Map<string, number>()
  private sentSeq = 0
  private cancelledSinceSend = false
  private heldBeforeReady: string[] = []
  private echoItems = new Set<string>()
  private currentItem: string | null = null
  private usage: VoiceUsage = emptyVoiceUsage()

  constructor(private readonly deps: VoiceDeps) {
    this.isSupported = deps.supported()
    this.snapshot = this.build()
    this.queue = new SpeechQueue((text, seq, sentences) => this.sendSpeech(text, seq, sentences))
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
      note: this.note,
    }
  }

  private changed(): void {
    const next = this.build()
    const prev = this.snapshot
    if (
      next.state === prev.state &&
      next.partial === prev.partial &&
      next.error === prev.error &&
      next.note === prev.note &&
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
    this.setNote(null)
    this.offHidden?.()
    // A page sent to the background (another app, the lock screen) ends the
    // session cleanly rather than looking like the mic was taken.
    this.offHidden = this.deps.onHidden?.(() => this.stop()) ?? null
    this.changed()

    // The call itself is made to OpenAI directly; open that connection now,
    // while the mic and the key are being fetched, instead of after them.
    this.deps.preconnect?.(REALTIME_ORIGIN)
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
    if (track) track.onended = () => (this.deps.hidden?.() ? this.stop() : this.lost(VOICE_ERRORS.micBusy))
    this.startMeter(mic.s)

    try {
      // Not awaited first: `connect` builds the call's offer while the key is
      // still on its way, and joins this same request for it.
      void secretP.catch(() => {})
      await this.connect(attempt)
    } catch (err) {
      if (attempt !== this.attempt) return
      this.fail(err instanceof VoiceError ? err.message : VOICE_ERRORS.failed)
    }
  }

  stop = (): void => {
    this.attempt++
    // A clean end: the last post says `final`, so the server settles this
    // session's spend reserve to what was reported (see voice/reserve.ts).
    this.flushUsage(true)
    this.teardown(true)
    this.phase = "off"
    this.error = null
    this.hearing = false
    this.partial = ""
    this.setNote(null)
    this.setSpeaking(false, true)
    this.changed()
  }

  speakDelta = (text: string): void => {
    if (this.phase === "off" || this.phase === "error" || this.dropping || !text) return
    this.answerOpen = true
    for (const s of this.splitter.push(text)) this.enqueue(s)
  }

  speakEnd = (): void => {
    this.answerOpen = false
    if (this.dropping) {
      this.dropping = false
      this.splitter.reset()
      return
    }
    if (this.phase === "off" || this.phase === "error") return
    for (const s of this.splitter.flush()) this.enqueue(s)
  }

  /** Stop reading this answer (the mic button while speaking, or "stop"). */
  cancelSpeech = (): void => {
    this.silence()
    // Only text still streaming in is dropped; once the answer has ended
    // there is nothing to drop, and the NEXT answer must be heard.
    this.dropping = this.answerOpen
    this.setSpeaking(false, true)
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

  private sendSpeech(text: string, seq: number, sentences: string[]): void {
    this.sentSeq = seq
    this.cancelledSinceSend = false
    if (this.audioEl) this.audioEl.muted = false
    this.spokenLog.push({ seq, sentences, done: false })
    this.chunkBySeq.set(seq, text)
    this.chunkBySeq.delete(seq - RECENT_READ)
    this.recentRead.push(text)
    if (this.recentRead.length > RECENT_READ) this.recentRead.shift()
    this.send(speakRequest(text, seq))
  }

  /** Cut the audio now (locally first), and cancel the response in flight. */
  private cutAudio(): void {
    const wasActive = this.queue.busy || this.playing
    if (this.audioEl) this.audioEl.muted = true
    this.cancelledSinceSend = true
    this.playing = false
    this.playStart = null
    this.spokenLog = []
    if (wasActive) {
      this.send({ type: "response.cancel" })
      this.send({ type: "output_audio_buffer.clear" })
    }
  }

  /** Stop the voice now and forget everything it was going to say. */
  private silence(): void {
    this.release()
    this.cutAudio()
    this.queue.cancel()
    this.splitter.reset()
    this.heldBeforeReady = []
  }

  /** An answer is being read, or is still streaming in to be read. */
  private reading(): boolean {
    return this.answerOpen || this.held !== null || this.queue.busy || this.playing || this.speakingShown
  }

  /**
   * The owner may be talking: mute and hold, keep what was not heard. The
   * answer's text keeps streaming into the held queue.
   */
  private hold(item: string | null): void {
    if (this.held) {
      this.held.item = item
      this.armHold(HOLD_MAX_MS)
      return
    }
    const unheard = this.unheardSentences()
    this.cutAudio()
    this.queue.hold(unheard)
    this.held = { item }
    this.armHold(HOLD_MAX_MS)
    this.setSpeaking(false, true)
  }

  /** It was noise: carry on from the first sentence not heard. */
  private resume(): void {
    if (!this.held) return
    this.release()
    this.queue.resume()
    this.refreshSpeaking()
  }

  private release(): void {
    this.held = null
    if (this.holdTimer !== null) this.deps.clearTimeout(this.holdTimer)
    this.holdTimer = null
  }

  private armHold(ms: number): void {
    if (this.holdTimer !== null) this.deps.clearTimeout(this.holdTimer)
    this.holdTimer = this.deps.setTimeout(() => {
      this.holdTimer = null
      if (this.held && this.currentItem === this.held.item) {
        this.partial = ""
        this.currentItem = null
        this.hearing = false
        this.changed()
      }
      this.resume()
    }, ms)
  }

  /**
   * Sentences sent but not heard yet: all of them if no audio has played;
   * otherwise those after the ones the elapsed playback time covers. The
   * sentence in progress counts as unheard, so it is read again from its
   * start.
   */
  private unheardSentences(): string[] {
    const all = this.spokenLog.flatMap((c) => c.sentences)
    if (this.playStart === null) return all
    let heard = (this.deps.now() - this.playStart) * HEARD_CHARS_PER_MS
    let k = 0
    for (; k < all.length; k++) {
      const len = all[k].length + 1
      if (heard < len) break
      heard -= len
    }
    return all.slice(k)
  }

  /** The owner asked something new over the answer. */
  private interrupt(question: string): void {
    this.silence()
    this.dropping = this.answerOpen
    this.setSpeaking(false, true)
    this.events?.bargeIn(question)
  }

  private setNote(text: string | null, ms = NOTE_MS): void {
    if (this.noteTimer !== null) this.deps.clearTimeout(this.noteTimer)
    this.noteTimer = null
    this.note = text
    if (text !== null) {
      this.noteTimer = this.deps.setTimeout(() => {
        this.noteTimer = null
        this.note = null
        this.changed()
      }, ms)
    }
    this.changed()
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

  /** The gate decided this is the owner, not the speaker: hold the voice and show the words. */
  private heard(item: string | null): void {
    if (this.reading()) this.hold(item)
    this.beginUtterance(item)
  }

  // ── server events ─────────────────────────────────────────────────────
  /** Public for tests; the data channel calls it with each parsed message. */
  handleServerEvent(ev: ServerEvent): void {
    const now = this.deps.now()
    switch (ev.type) {
      case "input_audio_buffer.speech_started": {
        const id = ev.item_id ?? null
        const verdict = this.gate.speechStarted(id, now, this.playing)
        if (verdict === "barge") this.heard(id)
        break
      }
      case "input_audio_buffer.speech_stopped":
        if (this.hearing) {
          this.hearing = false
          this.changed()
        }
        if (this.held) this.armHold(HOLD_AFTER_STOP_MS)
        break
      case "conversation.item.input_audio_transcription.delta": {
        const id = ev.item_id ?? null
        if (id && (this.echoItems.has(id) || this.gate.pendingItem() === id)) break
        if (id !== this.currentItem) this.beginUtterance(id)
        this.partial += ev.delta ?? ""
        this.changed()
        break
      }
      case "conversation.item.input_audio_transcription.completed":
        addTranscriptionUsage(this.usage, ev.usage)
        this.transcribed(ev.item_id ?? null, (ev.transcript ?? "").trim())
        break
      case "conversation.item.input_audio_transcription.failed":
        if (ev.item_id === this.currentItem) {
          this.partial = ""
          this.currentItem = null
          this.changed()
        }
        if (this.held && (this.held.item === null || this.held.item === (ev.item_id ?? null))) this.resume()
        break
      case "response.created": {
        const seq = Number(ev.response?.metadata?.voice_seq)
        if (ev.response?.id && Number.isFinite(seq)) this.responseSeq.set(ev.response.id, seq)
        break
      }
      case "response.output_audio_transcript.done":
        this.checkNumbers(ev.response_id ?? null, ev.transcript ?? "")
        break
      case "response.done": {
        addResponseUsage(this.usage, ev.response?.usage)
        if (ev.response?.id) this.responseSeq.delete(ev.response.id)
        const seq = Number(ev.response?.metadata?.voice_seq)
        const current = Number.isFinite(seq) ? seq === this.sentSeq : !this.cancelledSinceSend
        if (current && !this.cancelledSinceSend) {
          for (const c of this.spokenLog) if (c.seq === this.sentSeq) c.done = true
          this.queue.responseDone()
          this.refreshSpeaking()
        }
        break
      }
      case "output_audio_buffer.started":
        if (!this.cancelledSinceSend) {
          this.playing = true
          if (this.playStart === null) this.playStart = now
          this.refreshSpeaking()
        }
        break
      case "output_audio_buffer.stopped":
      case "output_audio_buffer.cleared":
        this.playing = false
        this.playStart = null
        // Whatever finished generating has now been played in full.
        this.spokenLog = this.spokenLog.filter((c) => !c.done)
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

  /** A finished transcript: noise, "stop", or a question — see the module comment. */
  private transcribed(id: string | null, text: string): void {
    const suspect = !!id && (this.echoItems.has(id) || this.gate.pendingItem() === id)
    if (id) {
      this.echoItems.delete(id)
      this.gate.forget(id)
    }
    if (!suspect || id === this.currentItem) {
      this.partial = ""
      this.currentItem = null
    }
    this.changed()
    const reading = this.reading()
    const heldHere = this.held !== null && (this.held.item === null || id === null || this.held.item === id)
    const kind = classifyUtterance(text, reading ? MIN_BARGE_WORDS : 1)

    if (suspect) {
      // The level gate thought this was the speaker. A real sentence that is
      // not what the speaker was saying is the owner (an iPhone's level can
      // read low); anything else is dropped — with a note, never silently.
      const owner =
        ((kind === "question" && wordCount(text) >= MIN_SUSPECT_WORDS) || kind === "stop") &&
        !echoOf(text, this.recentRead)
      if (!owner) {
        if (text) this.setNote(kind === "question" ? VOICE_NOTES.echo : reading ? VOICE_NOTES.noise : VOICE_NOTES.missed)
        if (heldHere) this.resume()
        return
      }
    }

    if (kind === "noise") {
      if (text) this.setNote(reading ? VOICE_NOTES.noise : VOICE_NOTES.missed)
      if (heldHere) this.resume()
      return
    }
    if (kind === "stop") {
      if (reading) {
        this.cancelSpeech()
        this.setNote(VOICE_NOTES.stopped)
      } else if (heldHere) {
        this.resume()
      } else {
        this.events?.stop?.()
      }
      return
    }
    this.setNote(null)
    if (reading) {
      this.interrupt(text)
      return
    }
    this.dropping = false
    this.splitter.reset()
    this.events?.utterance(text)
  }

  /** Did the voice say the numbers it was given? Stop reading if not. */
  private checkNumbers(responseId: string | null, transcript: string): void {
    const seq = (responseId ? this.responseSeq.get(responseId) : undefined) ?? this.sentSeq
    if (seq !== this.sentSeq || this.cancelledSinceSend || this.held) return
    const sent = this.chunkBySeq.get(seq)
    if (!sent) return
    if (checkSpokenNumbers(sent, transcript) !== "mismatch") return
    // No answer text or numbers in the log: just that it happened.
    console.warn("[voice] read-aloud-numbers-mismatch", { seq })
    this.cancelSpeech()
    this.setNote(VOICE_NOTES.numbers, NUMBERS_NOTE_MS)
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

  /**
   * The session's short-lived key. One request at a time: `start()` asks for
   * it alongside the mic, and `connect()` asks again while it builds the
   * call's offer, so the second ask joins the first instead of minting (and
   * reserving spend for) a second key.
   */
  private fetchSecret(): Promise<string> {
    const nowMs = Date.now()
    if (this.secret && this.secret.expiresAtMs - 30_000 > nowMs) return Promise.resolve(this.secret.value)
    if (this.secretInFlight) return this.secretInFlight
    const run = this.mintSecret(nowMs).finally(() => {
      if (this.secretInFlight === run) this.secretInFlight = null
    })
    this.secretInFlight = run
    return run
  }

  private async mintSecret(nowMs: number): Promise<string> {
    let res: Response
    try {
      res = await this.deps.fetch(SESSION_URL, {
        method: "POST",
        credentials: "same-origin",
        signal: this.deps.timeoutSignal?.(FETCH_TIMEOUT_MS),
      })
    } catch (err) {
      throw this.fetchError(err)
    }
    const body = (await res.json().catch(() => null)) as {
      value?: string
      expiresAt?: number | null
      maxSessionMs?: number | null
      voiceSessionId?: string | null
      error?: string
    } | null
    if (!res.ok || !body?.value) throw new VoiceError(sessionErrorMessage(res.status, body))
    this.voiceSessionId = typeof body.voiceSessionId === "string" ? body.voiceSessionId : null
    this.secret = {
      value: body.value,
      expiresAtMs: typeof body.expiresAt === "number" ? body.expiresAt * 1000 : nowMs + 60_000,
      maxSessionMs:
        typeof body.maxSessionMs === "number" && Number.isFinite(body.maxSessionMs) && body.maxSessionMs > 0
          ? body.maxSessionMs
          : null,
    }
    return body.value
  }

  /** A failed fetch in plain words: too slow, offline, or just failed. */
  private fetchError(err: unknown): VoiceError {
    const name = (err as { name?: string } | null)?.name
    if (name === "TimeoutError" || name === "AbortError") return new VoiceError(VOICE_ERRORS.slow)
    return new VoiceError(this.deps.online() ? VOICE_ERRORS.failed : VOICE_ERRORS.offline)
  }

  private async connect(attempt: number): Promise<void> {
    const stream = this.stream
    if (!stream) throw new VoiceError(VOICE_ERRORS.failed)
    // The key and the call's offer are independent, so they are made
    // together: the offer (and its local description) used to wait for the
    // key, which is the slowest step of a voice start.
    const secretP = this.fetchSecret()
    secretP.catch(() => {})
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

    let maxSessionMs: number | null = null
    let timer: unknown = null
    const opened = new Promise<void>((resolve, reject) => {
      timer = this.deps.setTimeout(() => reject(new VoiceError(VOICE_ERRORS.slow)), CONNECT_TIMEOUT_MS)
      dc.onopen = () => resolve()
    })
    // If the SDP exchange throws first, nobody awaits `opened`: keep its
    // later rejection from surfacing as unhandled. The timer is cleared below.
    opened.catch(() => {})

    try {
      const [offer, secret] = await Promise.all([
        (async () => {
          const o = await pc.createOffer()
          await pc.setLocalDescription(o)
          return o
        })(),
        secretP,
      ])
      // A newer start, a stop or a reconnect took over while these were made.
      if (attempt !== this.attempt || this.pc !== pc) return
      maxSessionMs = this.secret?.maxSessionMs ?? null
      let sdp: Response
      try {
        sdp = await this.deps.fetch(REALTIME_CALLS_URL, {
          method: "POST",
          body: offer.sdp,
          headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/sdp" },
          signal: this.deps.timeoutSignal?.(FETCH_TIMEOUT_MS),
        })
      } catch (err) {
        throw this.fetchError(err)
      }
      if (!sdp.ok) {
        // An expired or used-up secret: forget it so the next try mints one.
        this.secret = null
        throw new VoiceError(VOICE_ERRORS.failed)
      }
      await pc.setRemoteDescription({ type: "answer", sdp: await sdp.text() })
      await opened
    } finally {
      if (timer !== null) this.deps.clearTimeout(timer)
    }
    if (attempt !== this.attempt || this.pc !== pc) return

    this.phase = "ready"
    this.error = null
    this.changed()
    if (maxSessionMs !== null) {
      // The server caps a session's length: end it cleanly, and say why.
      this.sessionTimer = this.deps.setTimeout(() => {
        this.sessionTimer = null
        this.stop()
        this.setNote(VOICE_NOTES.timedOut, NUMBERS_NOTE_MS)
      }, maxSessionMs)
    }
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
        // WebKit may not process a node that reaches no destination, and the
        // level would read 0 on an iPhone. A silent gain gives it one.
        const sink = ctx.createGain()
        sink.gain.value = 0
        analyser.connect(sink)
        sink.connect(ctx.destination)
        this.meterNodes = [src, analyser, sink]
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
      this.heard(pendingId)
    } else if (verdict === "echo" && pendingId) {
      this.echoItems.add(pendingId)
    }
  }

  private flushUsage(final = false): void {
    const settle = final && this.voiceSessionId !== null
    if (isEmptyUsage(this.usage) && !settle) return
    const body = JSON.stringify(
      this.voiceSessionId
        ? { ...this.usage, voiceSessionId: this.voiceSessionId, ...(settle ? { final: true } : {}) }
        : this.usage,
    )
    this.usage = emptyVoiceUsage()
    // Settled once: a later stop() must not post again, and the next start
    // mints a fresh key (and reserve) rather than reuse this settled one.
    if (settle) {
      this.voiceSessionId = null
      this.secret = null
    }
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
    // Usage may have been cut off with the call, so this session's reserve must
    // stand: forget its id, or the stop() on leaving the page would settle it,
    // and its key, so a retry books a reserve of its own.
    this.voiceSessionId = null
    this.secret = null
    this.fail(message)
  }

  private closePeer(): void {
    if (this.sessionTimer !== null) this.deps.clearTimeout(this.sessionTimer)
    this.sessionTimer = null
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
    this.answerOpen = false
    this.gate.reset()
    this.echoItems.clear()
    this.recentRead = []
    this.chunkBySeq.clear()
    this.responseSeq.clear()
    this.currentItem = null
    this.offHidden?.()
    this.offHidden = null
    for (const n of this.meterNodes) {
      try {
        n.disconnect()
      } catch {
        /* already disconnected */
      }
    }
    this.meterNodes = []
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
