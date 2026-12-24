import type { ActiveCheck, CrewView } from "@/lib/checks/crew"
import { deletePhoto, loadPhotos, savePhoto } from "./offline-photos"
import { thumbnail } from "./crew-photo"

/**
 * The ticks one person has made on one check, from the tap until the server
 * has them. Taps show at once; what cannot be sent waits on the phone.
 *
 * It lives outside React so a tap, a timer and Submit all work on the same
 * queue, and nothing sends with values left over from an older draw.
 */

/**
 * A tick that could not reach the server, kept until the signal is back.
 * `hasPhoto` marks a tick whose photo is kept in IndexedDB (`offline-photos`)
 * rather than in localStorage; after a reload `photo` is filled back in from there.
 */
type Queued = { itemId: string; done: boolean; note?: string; seen?: string; photo?: Blob; hasPhoto?: boolean; failingSince?: number }
export type Tick = { done: boolean; note?: string; photo?: Blob; seen?: string }

/**
 * How long the server may keep failing one tick (a 5xx answer, not a lost
 * signal) before it is given up. Without a limit, one tick that can never be
 * saved would hold up Submit for good. Only counted while it is the one tick
 * failing: when others fail too, the server is down and all of them wait.
 */
const GIVE_UP_MS = 15 * 60_000
const FLUSH_MS = 5_000

/** The page's own "No connection" words, in the language on screen. */
export const NO_CONNECTION = "offline"

/**
 * One queue per person: a tick kept on a shared phone is only ever sent with
 * the PIN of whoever tapped it, never under the next person's name.
 */
function queueKey(code: string, a: Pick<ActiveCheck, "kind" | "day">, name: string) {
  return `checks.queue.${code}.${a.kind}.${a.day}.${name}`
}

/** Ticks other people left waiting on this phone for this check. */
export function othersWaiting(code: string, a: Pick<ActiveCheck, "kind" | "day">, name: string): Array<{ name: string; items: string[] }> {
  const prefix = queueKey(code, a, "")
  try {
    return Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix) && k !== prefix + name)
      .map((k) => ({ name: k.slice(prefix.length), items: readQueue(k).filter((q) => q.done).map((q) => q.itemId) }))
  } catch {
    return []
  }
}

function readQueue(key: string): Queued[] {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as Queued[]) : []
  } catch {
    return []
  }
}

function writeQueue(key: string, q: Queued[]) {
  try {
    // The photo itself goes to IndexedDB (see `keep`); localStorage only notes that there is one.
    const plain = q.map(({ photo, ...rest }) => (photo || rest.hasPhoto ? { ...rest, hasPhoto: true } : rest))
    if (plain.length === 0) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(plain))
  } catch {}
}

export type TickState = {
  /** Taps sent but not answered yet, or waiting for signal, shown as if they had landed. */
  pending: Readonly<Record<string, boolean>>
  /** How many are waiting on the phone. */
  queued: number
  /** The last try did not get through: say so. False while a first try is on its way. */
  stuck: boolean
  /** What the app said no to, or NO_CONNECTION. */
  error: string
}

type Hooks = {
  onView: (v: CrewView) => void
  /** The PIN timed out: runs once the message has been read. */
  onSignedOut: () => void
}

export class TickQueue {
  private readonly key: string
  /** Oldest first. */
  private queue: Queued[]
  /** Photo ticks whose photo is not (yet) stored on the phone; kept in memory only. */
  private readonly saving = new Set<Queued>()
  /**
   * False until photos kept from before a reload are back in the queue. A
   * flush before then would send those ticks without their photos.
   */
  private photosBack = false
  private hooks: Hooks | null = null
  private timer: number | undefined
  private signOutTimer: number | undefined
  /** The flush in progress, so a second caller (Submit) waits for it instead of skipping. */
  private flushing: Promise<void> | null = null
  private state: TickState
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly code: string,
    check: Pick<ActiveCheck, "kind" | "day">,
    private readonly who: { pass: string; name: string },
  ) {
    this.key = queueKey(code, check, who.name)
    this.queue = readQueue(this.key)
    this.state = {
      pending: Object.fromEntries(this.queue.map((q) => [q.itemId, q.done])),
      queued: this.queue.length,
      stuck: false,
      error: "",
    }
  }

  readonly subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }
  readonly read = () => this.state
  private set(next: Partial<TickState>) {
    this.state = { ...this.state, ...next }
    this.listeners.forEach((fn) => fn())
  }

  /** While someone is signed in: sends what waits, now and whenever the signal is back. */
  connect(hooks: Hooks): () => void {
    this.hooks = hooks
    const onOnline = () => void this.flush()
    window.addEventListener("online", onOnline)
    if (this.queue.some((q) => q.hasPhoto && !q.photo)) void this.restorePhotos()
    else {
      // Nothing to put back, but still clear photos too old to send.
      void loadPhotos(this.key)
      this.photosBack = true
      void this.flush()
    }
    return () => {
      this.hooks = null
      window.removeEventListener("online", onOnline)
      window.clearTimeout(this.timer)
      this.timer = undefined
      // Never signs out the next person, who may be in by then.
      window.clearTimeout(this.signOutTimer)
    }
  }

  setError(error: string) {
    if (error !== this.state.error) this.set({ error })
  }
  signOutSoon() {
    window.clearTimeout(this.signOutTimer)
    this.signOutTimer = window.setTimeout(() => this.hooks?.onSignedOut(), 2500)
  }

  /** Write the queue, minus ticks whose photo is not stored yet: a tick noted as having a photo always has one to find. */
  private persist() {
    writeQueue(this.key, this.queue.filter((x) => !this.saving.has(x)))
  }

  private clearPending(id: string) {
    const { [id]: _, ...pending } = this.state.pending
    this.set({ pending })
  }

  /**
   * One request. Only "refused" is the app saying no. "offline" never reached
   * the server or found it turning everyone away; "busy" is the server failing
   * on this one; "signedout" is a PIN that timed out. Those three keep the tick.
   */
  private async post(q: Queued): Promise<"ok" | "refused" | "offline" | "busy" | "signedout"> {
    try {
      const form = new FormData()
      form.set("pass", this.who.pass)
      form.set("itemId", q.itemId)
      form.set("done", q.done ? "1" : "0")
      if (q.note) form.set("note", q.note)
      if (q.seen) form.set("seen", q.seen)
      if (q.photo) {
        form.set("photo", q.photo, `${q.itemId}.jpg`)
        const small = await thumbnail(q.photo)
        if (small) form.set("thumb", small, `${q.itemId}.thumb.jpg`)
      }
      const res = await fetch(`/api/checks/${encodeURIComponent(this.code)}/mark`, { method: "POST", body: form })
      const body = (await res.json().catch(() => ({}))) as { error?: string; view?: CrewView }
      // Too many ticks at once from one store's Wi-Fi: the next try gets through.
      if (res.status === 429) return "offline"
      if (res.status >= 500) {
        // A gateway error with no answer from the app is the network's.
        if (res.status >= 502 && !body.error) return "offline"
        return "busy"
      }
      if (body.view) this.hooks?.onView(body.view)
      if (!res.ok) {
        this.setError(body.error ?? NO_CONNECTION)
        if (res.status === 401) {
          this.signOutSoon()
          return "signedout"
        }
        return "refused"
      }
      return "ok"
    } catch {
      return "offline"
    }
  }

  private keep(q: Queued) {
    // The newest tap on a task replaces any older one still waiting.
    this.queue = [...this.queue.filter((x) => x.itemId !== q.itemId), q]
    // Photo first, so a tick noted as having one always has one to find.
    if (q.photo) {
      this.saving.add(q)
      void savePhoto(this.key, q.itemId, q.photo).then((stored) => {
        // Not stored (no IndexedDB, disk full): the tick stays memory-only, so a
        // reload can never pair it with an older photo left for the same task.
        if (stored) this.saving.delete(q)
        // Sent while it was being stored: nothing should be left behind.
        if (!this.queue.some((x) => x.itemId === q.itemId)) void deletePhoto(this.key, q.itemId)
        this.persist()
      })
    } else {
      void deletePhoto(this.key, q.itemId)
      this.persist()
    }
    this.set({ queued: this.queue.length })
  }

  private retryLater() {
    if (this.timer !== undefined || !this.hooks) return
    this.timer = window.setTimeout(() => {
      this.timer = undefined
      void this.flush()
    }, FLUSH_MS)
  }

  flush(): Promise<void> {
    if (this.flushing) return this.flushing
    if (!this.hooks || this.queue.length === 0 || !this.photosBack) return Promise.resolve()
    const run = this.sendAll().finally(() => {
      this.flushing = null
      if (this.queue.length === 0) this.set({ stuck: false })
      else {
        this.set({ stuck: true })
        this.retryLater()
      }
    })
    this.flushing = run
    return run
  }

  private async sendAll() {
    /** Ticks the server failed on in this round: the others still get their turn. */
    const failed = new Set<Queued>()
    for (;;) {
      const q = this.queue.find((x) => !failed.has(x))
      if (!q) break
      const r = await this.post(q)
      if (r === "offline" || r === "signedout") break
      if (r === "busy") {
        failed.add(q)
        // Two in one round is the server, not one bad tick: wait for the next round.
        if (failed.size > 1) {
          for (const f of failed) f.failingSince = undefined
          this.persist()
          break
        }
        q.failingSince ??= Date.now()
        if (Date.now() - q.failingSince < GIVE_UP_MS || this.queue.some((x) => !failed.has(x))) {
          this.persist()
          continue
        }
        this.setError(NO_CONNECTION)
      }
      // By identity: a tap while this was in flight may have reordered the queue.
      this.queue = this.queue.filter((x) => x !== q)
      this.persist()
      const newer = this.queue.some((x) => x.itemId === q.itemId)
      if (q.photo && !newer) void deletePhoto(this.key, q.itemId)
      this.set({ queued: this.queue.length })
      // A newer tap on the same task may be waiting behind this one.
      if (!newer) this.clearPending(q.itemId)
    }
  }

  /** After a reload: put the kept photos back on their ticks, then let the queue send. */
  private async restorePhotos() {
    const photos = await loadPhotos(this.key)
    const lost: string[] = []
    this.queue = this.queue.flatMap((q) => {
      if (!q.hasPhoto || q.photo) return [q]
      const photo = photos.get(q.itemId)
      if (photo) return [{ ...q, photo }]
      lost.push(q.itemId)
      return []
    })
    // A photo the phone could not keep: drop its tick so the task asks for the photo again.
    for (const id of lost) if (!this.queue.some((x) => x.itemId === id)) this.clearPending(id)
    this.persist()
    this.set({ queued: this.queue.length })
    this.photosBack = true
    void this.flush()
  }

  async send(itemId: string, tick: Tick): Promise<void> {
    const q: Queued = { itemId, ...tick }
    this.set({ error: "", pending: { ...this.state.pending, [itemId]: tick.done } })
    // Behind a tick still waiting: wait in line, so they land in order. A photo
    // always goes through the queue, so it is on the phone before the upload
    // starts and closing the page part way loses nothing.
    if (this.queue.length > 0 || q.photo) {
      this.keep(q)
      return this.flush()
    }
    const r = await this.post(q)
    if (r === "offline" || r === "busy" || r === "signedout") {
      this.keep(q)
      this.set({ stuck: true })
      this.retryLater()
      return
    }
    this.clearPending(itemId)
  }
}
