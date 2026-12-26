import { CREW_PASS_HEADER, newMessageId, stillAsks, type CheckChat, type CheckChatMessage } from "@/lib/checks/message-types"
import { deletePhoto, loadPhotos, savePhoto } from "./offline-photos"
import { thumbnail } from "./crew-photo"

/**
 * One crew member's side of a check's conversation: what the server has, what
 * they wrote that has not got through yet, and how far they have read.
 *
 * The words need the pass a PIN buys, so nothing is asked for before one is
 * held. There is no timer that asks for messages: the page's own refresh
 * carries a `mark`, and the conversation is read again only when it changes.
 *
 * Outside React for the same reason as `tick-queue.ts`: it carries on sending
 * while crew are back on the list.
 */

export type MessageItem = NonNullable<CheckChatMessage["item"]>
export type WaitingMessage = {
  /** Made where it is written and kept through every retry, so the server saves it once. */
  id: string
  text: string
  item: MessageItem | null
  photo?: Blob
  hasPhoto?: boolean
  /** A try failed: say so instead of "Sending". */
  tried?: boolean
  /** The app said no. Never sent again; crew can take it off. */
  refused?: string
}

export type ChatState = {
  chat: CheckChat | null
  waiting: readonly WaitingMessage[]
  /** Read up to here on this phone, before the server has heard. */
  seenTo: number
  /** The owner's messages for this check day or later that this person has not seen. */
  unread: number
  /** The last read of the conversation failed. */
  failed: boolean
}

const RETRY_MS = 5_000
/** Several messages scrolled past in a row are one note to the server. */
const SEEN_AFTER_MS = 400

/** Not tied to a day: the conversation carries on, so a message left from last night still goes. */
const waitingKey = (code: string, kind: string, name: string) => `checks.messages.${code}.${kind}.${name}`

function readWaiting(key: string): WaitingMessage[] {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as WaitingMessage[]) : []
  } catch {
    return []
  }
}

/** Messages other people left waiting on this phone. Like ticks, they only go under their own PIN. */
export function othersMessages(code: string, kind: string, name: string): Array<{ name: string; n: number }> {
  const prefix = waitingKey(code, kind, "")
  try {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix) && k !== prefix + name)
      .map((k) => ({ name: k.slice(prefix.length), n: readWaiting(k).filter((m) => !m.refused).length }))
      .filter((o) => o.n > 0)
  } catch {
    return []
  }
}

export class ChatStore {
  private readonly key: string
  private readonly url: string
  private readonly saving = new Set<string>()
  private readonly listeners = new Set<() => void>()
  /** Object URLs by message id, given back in `dispose`. */
  private readonly photos = new Map<string, Promise<string>>()
  private onSignedOut: (() => void) | null = null
  private timer: number | undefined
  private seenTimer: number | undefined
  private wantMark = ""
  private haveMark = ""
  private loading: Promise<void> | null = null
  private flushing: Promise<void> | null = null
  private connected = false
  /** Typed and not sent, kept while crew are back on the list. */
  draft = ""
  /** How far the server has been told. */
  private toldTo = 0
  private gone = false
  private state: ChatState

  constructor(
    private readonly code: string,
    kind: string,
    private readonly who: { pass: string; name: string },
    /** The check day being worked. */
    private readonly day: string,
  ) {
    this.key = waitingKey(code, kind, who.name)
    this.url = `/api/checks/${encodeURIComponent(code)}/messages`
    this.state = { chat: null, waiting: readWaiting(this.key), seenTo: 0, unread: 0, failed: false }
  }

  readonly subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  readonly read = () => this.state
  private set(next: Partial<ChatState>) {
    if (this.gone) return
    const s = { ...this.state, ...next }
    s.unread = s.chat ? s.chat.messages.filter((m) => stillAsks(m, this.day) && m.at > s.seenTo).length : 0
    this.state = s
    this.listeners.forEach((fn) => fn())
  }

  /** What to do when the PIN has timed out, while the list is on screen. */
  whenSignedOut(fn: () => void): () => void {
    this.onSignedOut = fn
    return () => {
      this.onSignedOut = null
    }
  }

  keepDraft(text: string) {
    this.draft = text
  }

  /**
   * While someone is signed in, on whatever screen: sends what waits, now and
   * whenever the signal is back. A check sent or closed does not strand a message.
   */
  connect(): () => void {
    this.gone = false
    this.connected = true
    const onOnline = () => this.sync()
    window.addEventListener("online", onOnline)
    if (this.state.waiting.some((m) => m.hasPhoto && !m.photo)) void this.restorePhotos()
    else void this.flush()
    return () => {
      window.removeEventListener("online", onOnline)
      window.clearTimeout(this.timer)
      this.timer = undefined
      this.connected = false
      if (this.seenTimer !== undefined) {
        // Left within a moment of reading: still say so.
        window.clearTimeout(this.seenTimer)
        this.seenTimer = undefined
        void this.tellSeen()
      }
    }
  }

  /** Signed out: the photos' memory goes back and nothing more is drawn. */
  dispose() {
    this.gone = true
    for (const p of this.photos.values()) void p.then((url) => URL.revokeObjectURL(url)).catch(() => {})
    this.photos.clear()
  }

  /**
   * The page has news: `mark` when the refresh carried one, nothing when the
   * signal has just come back. Reads the conversation only if it is behind.
   */
  sync(mark?: string): Promise<void> {
    if (mark !== undefined) this.wantMark = mark
    if (this.toldTo < this.state.seenTo && this.seenTimer === undefined) void this.tellSeen()
    void this.flush()
    if (this.wantMark === this.haveMark) return Promise.resolve()
    this.loading ??= this.load().finally(() => {
      this.loading = null
    })
    return this.loading
  }

  private headers = () => ({ [CREW_PASS_HEADER]: this.who.pass })

  private async load() {
    const mark = this.wantMark
    const had = new Set(this.state.chat?.messages.map((m) => m.id))
    try {
      const res = await fetch(this.url, { headers: this.headers(), cache: "no-store" })
      const body = (await res.json().catch(() => ({}))) as { chat?: CheckChat }
      if (!res.ok || !body.chat) return this.set({ failed: true })
      this.haveMark = mark
      const told = body.chat.reads.find((r) => r.me)?.seenTo ?? 0
      this.toldTo = Math.max(this.toldTo, told)
      const there = new Set(body.chat.messages.map((m) => m.id))
      // Saved, but the answer never reached this phone.
      const landed = this.state.waiting.filter((m) => there.has(m.id))
      if (landed.length > 0) this.drop(landed)
      // Sent while this answer was on its way: it may not be in it yet.
      const since = (this.state.chat?.messages ?? []).filter((m) => m.mine && !had.has(m.id) && !there.has(m.id))
      const chat = since.length > 0 ? { ...body.chat, messages: [...body.chat.messages, ...since] } : body.chat
      this.set({ chat, seenTo: Math.max(this.state.seenTo, told), failed: false })
    } catch {
      this.set({ failed: true })
    }
  }

  /** Messages up to `at` were on the screen. */
  seen(at: number) {
    if (at <= this.state.seenTo) return
    this.set({ seenTo: at })
    this.seenTimer ??= window.setTimeout(() => {
      this.seenTimer = undefined
      void this.tellSeen()
    }, SEEN_AFTER_MS)
  }

  private async tellSeen() {
    const seenTo = this.state.seenTo
    try {
      const res = await fetch(this.url, {
        method: "PUT",
        headers: { ...this.headers(), "Content-Type": "application/json" },
        body: JSON.stringify({ seenTo }),
        keepalive: true,
      })
      if (res.ok) this.toldTo = Math.max(this.toldTo, seenTo)
    } catch {
      // Said again by the next `sync`.
    }
  }

  send(text: string, item: MessageItem | null, photo?: Blob) {
    const m: WaitingMessage = { id: newMessageId(), text, item, ...(photo ? { photo, hasPhoto: true } : {}) }
    if (photo) {
      void this.photo(m.id, "thumb", photo)
      this.saving.add(m.id)
    }
    this.set({ waiting: [...this.state.waiting, m] })
    if (photo) {
      void savePhoto(this.key, m.id, photo).then((stored) => {
        // Not stored: the message stays memory-only, as a photo tick does.
        if (stored) this.saving.delete(m.id)
        if (!this.state.waiting.some((x) => x.id === m.id)) void deletePhoto(this.key, m.id)
        this.persist()
      })
    } else this.persist()
    void this.flush()
  }

  /** Takes a refused message off the screen. */
  remove(id: string) {
    this.drop(this.state.waiting.filter((m) => m.id === id))
  }

  private drop(list: readonly WaitingMessage[]) {
    const ids = new Set(list.map((m) => m.id))
    this.set({ waiting: this.state.waiting.filter((m) => !ids.has(m.id)) })
    this.persist()
    for (const m of list) if (m.hasPhoto) void deletePhoto(this.key, m.id)
  }

  private change(id: string, next: Partial<WaitingMessage>) {
    this.set({ waiting: this.state.waiting.map((m) => (m.id === id ? { ...m, ...next } : m)) })
    this.persist()
  }

  private persist() {
    try {
      const plain = this.state.waiting.filter((m) => !this.saving.has(m.id)).map(({ photo: _, ...rest }) => rest)
      if (plain.length === 0) localStorage.removeItem(this.key)
      else localStorage.setItem(this.key, JSON.stringify(plain))
    } catch {}
  }

  private async restorePhotos() {
    const kept = await loadPhotos(this.key)
    // A photo the phone lost: its words still go; with no words there is nothing to send.
    this.set({
      waiting: this.state.waiting.flatMap((m) => {
        if (!m.hasPhoto || m.photo) return [m]
        const photo = kept.get(m.id)
        if (photo) return [{ ...m, photo }]
        return m.text ? [{ ...m, hasPhoto: false }] : []
      }),
    })
    this.persist()
    void this.flush()
  }

  /** Sends what waits, oldest first. One the server keeps failing never holds up the rest. */
  flush(): Promise<void> {
    if (!this.connected) return Promise.resolve()
    this.flushing ??= this.sendAll().finally(() => {
      this.flushing = null
    })
    return this.flushing
  }

  private async sendAll() {
    const tried = new Set<string>()
    let again = false
    for (;;) {
      const m = this.state.waiting.find((x) => !x.refused && !tried.has(x.id) && (!x.hasPhoto || x.photo))
      if (!m) break
      tried.add(m.id)
      const r = await this.post(m)
      if (r === "sent" || r === "refused") continue
      again = true
      this.change(m.id, { tried: true })
      if (r === "stop") break
    }
    if (again && this.timer === undefined && this.connected) {
      this.timer = window.setTimeout(() => {
        this.timer = undefined
        void this.flush()
      }, RETRY_MS)
    }
  }

  private async post(m: WaitingMessage): Promise<"sent" | "refused" | "later" | "stop"> {
    try {
      const form = new FormData()
      form.set("id", m.id)
      form.set("text", m.text)
      if (m.item) form.set("itemId", m.item.id)
      if (m.photo) {
        form.set("photo", m.photo, `${m.id}.jpg`)
        const small = await thumbnail(m.photo)
        if (small) form.set("thumb", small, `${m.id}.thumb.jpg`)
      }
      const res = await fetch(this.url, { method: "POST", headers: this.headers(), body: form })
      const body = (await res.json().catch(() => ({}))) as { message?: CheckChatMessage; error?: string }
      if (res.ok && body.message) {
        const said = body.message
        const chat = this.state.chat
        // Both at once, so the bubble never blinks out between the two lists.
        const waiting = this.state.waiting.filter((x) => x.id !== m.id)
        this.set({
          waiting,
          chat: chat && !chat.messages.some((x) => x.id === said.id) ? { ...chat, messages: [...chat.messages, said] } : chat,
        })
        this.persist()
        if (m.hasPhoto) void deletePhoto(this.key, m.id)
        return "sent"
      }
      if (res.status === 401) {
        // The PIN timed out. It stays on the phone under this person's name.
        this.onSignedOut?.()
        return "stop"
      }
      if (res.status === 429) return "stop"
      if (res.status >= 500 || res.ok) return "later"
      this.change(m.id, { refused: body.error ?? "" })
      return "refused"
    } catch {
      return "stop"
    }
  }

  /** A message's photo as an object URL. The pass goes in a header, so an <img> cannot ask for it by itself. */
  photo(id: string, size: "thumb" | "full" = "thumb", local?: Blob): Promise<string> {
    const at = size === "full" ? `${id}/full` : id
    const had = this.photos.get(at)
    if (had) return had
    if (local) {
      // Not sent yet, kept from before a reload: only this phone has it.
      const mine = Promise.resolve(URL.createObjectURL(local))
      this.photos.set(at, mine)
      return mine
    }
    const got = fetch(`${this.url}/photo/${encodeURIComponent(id)}?size=${size}`, { headers: this.headers() }).then(async (res) => {
      if (!res.ok) throw new Error(`Photo ${res.status}`)
      return URL.createObjectURL(await res.blob())
    })
    this.photos.set(at, got)
    // Asked for again on the next try.
    void got.catch(() => this.photos.delete(at))
    return got
  }
}
