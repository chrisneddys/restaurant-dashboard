import type { EditorTemplate } from "@/lib/counter/adapters/checks"
import { savedIdMap, withSavedIds } from "./draft"

/**
 * The editor's autosave, with no React in it so it can be tested on its own.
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
}

export type Autosave = ReturnType<typeof createAutosave>

export function createAutosave(opts: {
  drafts: EditorTemplate[]
  /** `known`: every saved row id this editor has been shown, so the server deletes nothing it never saw. */
  send: (draft: EditorTemplate, known: string[]) => Promise<SaveAnswer>
  /** What stops a draft saving, in words; null when it can go. */
  validate: (draft: EditorTemplate) => string | null
  /** The draft for a check changed (an edit, or saved ids swapped in). */
  onDraft: (kind: string, draft: EditorTemplate) => void
  onStatus: (kind: string, status: SaveStatus, dirty: boolean) => void
  /** Temporary ids swapped for saved ones. */
  onIds?: (ids: Map<string, string>) => void
  delay?: number
}) {
  const delay = opts.delay ?? 800
  const slots = new Map<string, Slot>(
    opts.drafts.map((d) => [d.kind, { draft: d, rev: 0, savedRev: 0, timer: null, busy: false, status: { kind: "idle" }, waiters: [] }]),
  )
  /** Every temporary id ever swapped, so a late edit by an old id still lands. */
  const forward = new Map<string, string>()
  let savedCount = 0
  /** Saved ids seen so far: the loaded lists, then every save's answer. */
  const known = new Set<string>(opts.drafts.flatMap((d) => d.sections.flatMap((s) => [s.id, ...s.items.map((i) => i.id)])))

  const isDirty = () => [...slots.values()].some((s) => s.rev !== s.savedRev)
  const slot = (kind: string) => {
    const s = slots.get(kind)
    if (!s) throw new Error(`No check ${kind}`)
    return s
  }
  const setStatus = (kind: string, status: SaveStatus) => {
    const s = slot(kind)
    s.status = status
    opts.onStatus(kind, status, isDirty())
    if (status.kind === "saved" || status.kind === "error" || status.kind === "invalid") {
      const done = s.waiters.splice(0)
      for (const w of done) w(status.kind === "saved")
    }
  }

  const clearTimer = (s: Slot) => {
    if (s.timer) clearTimeout(s.timer)
    s.timer = null
  }

  async function run(kind: string): Promise<void> {
    const s = slot(kind)
    clearTimer(s)
    if (s.busy) return
    if (s.rev === s.savedRev) {
      if (s.status.kind === "pending") setStatus(kind, { kind: "saved", n: savedCount })
      return
    }
    const problem = opts.validate(s.draft)
    if (problem) {
      setStatus(kind, { kind: "invalid", error: problem })
      return
    }
    s.busy = true
    const sentRev = s.rev
    const sent = s.draft
    setStatus(kind, { kind: "saving" })
    let answer: SaveAnswer
    try {
      answer = await opts.send(sent, [...known])
    } catch {
      answer = { ok: false, error: "No connection, so this didn't save. Your changes are still here." }
    }
    s.busy = false
    if (!answer.ok) {
      setStatus(kind, { kind: "error", error: answer.error })
      return
    }
    s.savedRev = Math.max(s.savedRev, sentRev)
    if (answer.saved) {
      for (const s of answer.saved) {
        known.add(s.id)
        for (const i of s.items) known.add(i)
      }
      const ids = savedIdMap(sent, answer.saved)
      if (ids.size > 0) {
        for (const [from, to] of ids) forward.set(from, to)
        s.draft = withSavedIds(s.draft, ids)
        opts.onDraft(kind, s.draft)
        opts.onIds?.(ids)
      }
    }
    if (s.rev !== s.savedRev) {
      // Edited while that save ran: the newest draft goes now, unless its
      // own quiet moment is still being waited out.
      if (!s.timer) void run(kind)
      else setStatus(kind, { kind: "pending" })
      return
    }
    savedCount++
    setStatus(kind, { kind: "saved", n: savedCount })
  }

  return {
    draft: (kind: string) => slot(kind).draft,
    status: (kind: string) => slot(kind).status,
    dirty: isDirty,
    /** A tracked edit: the draft is unsaved until a save answers. */
    edit(kind: string, next: EditorTemplate) {
      const s = slot(kind)
      if (next === s.draft) return
      s.draft = next
      s.rev++
      opts.onDraft(kind, next)
      clearTimer(s)
      s.timer = setTimeout(() => void run(kind), delay)
      if (!s.busy) setStatus(kind, { kind: "pending" })
    },
    /** A change the server already holds (a section removed on its own): not an edit. */
    replace(kind: string, next: EditorTemplate) {
      const s = slot(kind)
      s.draft = next
      opts.onDraft(kind, next)
    },
    /** The id a task or section has now, given one it may have had before a save. */
    resolve: (id: string) => {
      let cur = id
      while (forward.has(cur)) cur = forward.get(cur)!
      return cur
    },
    /** Sends what is waiting now instead of after the quiet moment. */
    flush(kind?: string) {
      for (const k of kind ? [kind] : [...slots.keys()]) {
        const s = slot(k)
        if (s.timer || (s.rev !== s.savedRev && !s.busy && s.status.kind !== "error")) void run(k)
      }
    },
    retry: (kind: string) => run(kind),
    /** True when nothing is waiting, in flight or queued for this check. */
    clean: (kind: string) => {
      const s = slot(kind)
      return !s.busy && !s.timer && s.rev === s.savedRev
    },
    /** Saves now and resolves true once everything for this check is saved, false if it can't be. */
    settle(kind: string): Promise<boolean> {
      const s = slot(kind)
      if (!s.busy && !s.timer && s.rev === s.savedRev) return Promise.resolve(true)
      const p = new Promise<boolean>((resolve) => s.waiters.push(resolve))
      if (!s.busy) void run(kind)
      return p
    },
    /**
     * Runs `op` as this check's one write in flight (Remove section), only
     * when nothing else is waiting; null means it was not run.
     */
    async exclusive<R>(kind: string, op: () => Promise<R>): Promise<R | null> {
      const s = slot(kind)
      if (s.busy || s.timer || s.rev !== s.savedRev) return null
      s.busy = true
      setStatus(kind, { kind: "saving" })
      try {
        return await op()
      } finally {
        s.busy = false
        if (s.rev !== s.savedRev && !s.timer) void run(kind)
      }
    },
    /** After an exclusive op: say how it went. */
    report(kind: string, ok: boolean, error?: string) {
      const s = slot(kind)
      if (s.busy || s.timer || s.rev !== s.savedRev) return
      if (ok) {
        savedCount++
        setStatus(kind, { kind: "saved", n: savedCount })
      } else setStatus(kind, { kind: "error", error: error ?? "Couldn't save. Try again." })
    },
    dispose() {
      for (const s of slots.values()) clearTimer(s)
    },
  }
}
