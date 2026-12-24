import type { EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { savedIdMap, withSavedIds } from "./draft"

/**
 * The editor's autosave, with no React in it so it can be tested on its own.
 *
 * Every store's lists are open at once, each in its own slot under its `key`,
 * so leaving one for another never drops what it still has to save.
 *
 * One bulk save per check (`saveChecklist`), `delay` ms after the last edit.
 * Never two saves in flight for the same check: an edit made while one runs
 * waits, and the newest draft goes when it answers. A draft with something
 * missing (a task with no name) is not sent; the row says what is missing.
 * A refused save keeps the draft and says why; Retry sends it again.
 */

export type SaveStatus =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "saving" }
  | { kind: "saved"; n: number }
  | { kind: "invalid"; error: string }
  | { kind: "error"; error: string }

export type SaveAnswer =
  | { ok: true; message?: string; saved?: Array<{ id: string; items: string[] }> }
  | { ok: false; error: string }

type Slot = {
  draft: EditorTemplate
  rev: number
  savedRev: number
  timer: ReturnType<typeof setTimeout> | null
  busy: boolean
  status: SaveStatus
  waiters: Array<(ok: boolean) => void>
  /** Saved row ids this list has shown: loaded, then every save's answer. The server deletes nothing else. */
  known: Set<string>
}

const idsOf = (d: EditorTemplate) => new Set(d.sections.flatMap((s) => [s.id, ...s.items.map((i) => i.id)]))

export type Autosave = ReturnType<typeof createAutosave>

export function createAutosave(opts: {
  drafts: EditorTemplate[]
  /** `known`: every saved row id of this list the editor has been shown, so the server deletes nothing it never saw. */
  send: (draft: EditorTemplate, known: string[]) => Promise<SaveAnswer>
  /** What stops a draft saving, in words; null when it can go. */
  validate: (draft: EditorTemplate) => string | null
  /** The draft for a check changed (an edit, or saved ids swapped in). */
  onDraft: (key: string, draft: EditorTemplate) => void
  onStatus: (key: string, status: SaveStatus, dirty: boolean) => void
  /** Temporary ids swapped for saved ones. */
  onIds?: (ids: Map<string, string>) => void
  delay?: number
}) {
  const delay = opts.delay ?? 800
  const slots = new Map<string, Slot>(
    opts.drafts.map((d) => [d.key, { draft: d, rev: 0, savedRev: 0, timer: null, busy: false, status: { kind: "idle" }, waiters: [], known: idsOf(d) }]),
  )
  /** Every temporary id ever swapped, so a late edit by an old id still lands. */
  const forward = new Map<string, string>()
  let savedCount = 0

  const isDirty = () => [...slots.values()].some((s) => s.rev !== s.savedRev)
  const slot = (key: string) => {
    const s = slots.get(key)
    if (!s) throw new Error(`No check ${key}`)
    return s
  }
  const setStatus = (key: string, status: SaveStatus) => {
    const s = slot(key)
    s.status = status
    opts.onStatus(key, status, isDirty())
    if (status.kind === "saved" || status.kind === "error" || status.kind === "invalid") {
      const done = s.waiters.splice(0)
      for (const w of done) w(status.kind === "saved")
    }
  }

  const clearTimer = (s: Slot) => {
    if (s.timer) clearTimeout(s.timer)
    s.timer = null
  }

  async function run(key: string): Promise<void> {
    const s = slot(key)
    clearTimer(s)
    if (s.busy) return
    if (s.rev === s.savedRev) {
      if (s.status.kind === "pending") setStatus(key, { kind: "saved", n: savedCount })
      return
    }
    const problem = opts.validate(s.draft)
    if (problem) {
      setStatus(key, { kind: "invalid", error: problem })
      return
    }
    s.busy = true
    const sentRev = s.rev
    const sent = s.draft
    setStatus(key, { kind: "saving" })
    let answer: SaveAnswer
    try {
      answer = await opts.send(sent, [...s.known])
    } catch {
      answer = { ok: false, error: "No connection, so this didn't save. Your changes are still here." }
    }
    s.busy = false
    if (!answer.ok) {
      setStatus(key, { kind: "error", error: answer.error })
      return
    }
    s.savedRev = Math.max(s.savedRev, sentRev)
    if (answer.saved) {
      for (const row of answer.saved) {
        s.known.add(row.id)
        for (const i of row.items) s.known.add(i)
      }
      const ids = savedIdMap(sent, answer.saved)
      if (ids.size > 0) {
        for (const [from, to] of ids) forward.set(from, to)
        s.draft = withSavedIds(s.draft, ids)
        opts.onDraft(key, s.draft)
        opts.onIds?.(ids)
      }
    }
    if (s.rev !== s.savedRev) {
      // Edited while that save ran: the newest draft goes now, unless its
      // own quiet moment is still being waited out.
      if (!s.timer) void run(key)
      else setStatus(key, { kind: "pending" })
      return
    }
    savedCount++
    setStatus(key, { kind: "saved", n: savedCount })
  }

  return {
    draft: (key: string) => slot(key).draft,
    status: (key: string) => slot(key).status,
    dirty: isDirty,
    /** A tracked edit: the draft is unsaved until a save answers. */
    edit(key: string, next: EditorTemplate) {
      const s = slot(key)
      if (next === s.draft) return
      s.draft = next
      s.rev++
      opts.onDraft(key, next)
      clearTimer(s)
      s.timer = setTimeout(() => void run(key), delay)
      if (!s.busy) setStatus(key, { kind: "pending" })
    },
    /** A change the server already holds (a section removed on its own): not an edit. */
    replace(key: string, next: EditorTemplate) {
      const s = slot(key)
      s.draft = next
      opts.onDraft(key, next)
    },
    /** The list as the server now holds it (another store's list was copied over it): anything unsent here is replaced too. */
    load(key: string, next: EditorTemplate) {
      const s = slot(key)
      clearTimer(s)
      s.draft = next
      s.savedRev = s.rev
      for (const id of idsOf(next)) s.known.add(id)
      opts.onDraft(key, next)
      setStatus(key, { kind: "idle" })
    },
    /** The id a task or section has now, given one it may have had before a save. */
    resolve: (id: string) => {
      let cur = id
      while (forward.has(cur)) cur = forward.get(cur)!
      return cur
    },
    /** Sends what is waiting now instead of after the quiet moment. */
    flush(key?: string) {
      for (const k of key ? [key] : [...slots.keys()]) {
        const s = slot(k)
        if (s.timer || (s.rev !== s.savedRev && !s.busy && s.status.kind !== "error")) void run(k)
      }
    },
    retry: (key: string) => run(key),
    /** True when nothing is waiting, in flight or queued for this check. */
    clean: (key: string) => {
      const s = slot(key)
      return !s.busy && !s.timer && s.rev === s.savedRev
    },
    /** Saves now and resolves true once everything for this check is saved, false if it can't be. */
    settle(key: string): Promise<boolean> {
      const s = slot(key)
      if (!s.busy && !s.timer && s.rev === s.savedRev) return Promise.resolve(true)
      const p = new Promise<boolean>((resolve) => s.waiters.push(resolve))
      if (!s.busy) void run(key)
      return p
    },
    /**
     * Runs `op` as this check's one write in flight (Remove section), only
     * when nothing else is waiting; null means it was not run.
     */
    async exclusive<R>(key: string, op: () => Promise<R>): Promise<R | null> {
      const s = slot(key)
      if (s.busy || s.timer || s.rev !== s.savedRev) return null
      s.busy = true
      setStatus(key, { kind: "saving" })
      try {
        return await op()
      } finally {
        s.busy = false
        if (s.rev !== s.savedRev && !s.timer) void run(key)
      }
    },
    /** After an exclusive op: say how it went. */
    report(key: string, ok: boolean, error?: string) {
      const s = slot(key)
      if (s.busy || s.timer || s.rev !== s.savedRev) return
      if (ok) {
        savedCount++
        setStatus(key, { kind: "saved", n: savedCount })
      } else setStatus(key, { kind: "error", error: error ?? "Couldn't save. Try again." })
    },
    dispose() {
      for (const s of slots.values()) clearTimer(s)
    },
  }
}
