"use client"

import { useCallback, useEffect, useState } from "react"
import type { ChecklistsData, EditorItem, EditorSection, EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { copyChecklistToOtherStores, removeChecklistSection, saveChecklist } from "@/lib/counter/actions/checks"
import { useLeaveGuard } from "@/components/counter/keep/use-leave-guard"
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"
import { createAutosave, type SaveStatus } from "./autosave"
import {
  addItem,
  blankItem,
  blankSection,
  cannotRemove,
  findItem,
  insertItem,
  isNew,
  missing,
  moveItem,
  moveSection,
  moveToSection,
  patchItem,
  patchSection,
  pasteTasks,
  plural,
  removeItem,
  toPayload,
  unpaste,
} from "./draft"

/** How long a removed task takes to slide out before it leaves the list. */
const LEAVE_MS = 200

type Say = { say: (text: string, undo?: () => void) => void; fail: (text: string) => void }

/**
 * The editor's state: one draft per list, every store's at once, saved by
 * themselves (see autosave.ts), and every edit the page makes, each one a
 * stable function so the rows it is handed to are not drawn again when
 * another row changes. `current` is the list on screen; moving to another
 * sends what the last one still held.
 */
export function useChecklistEditor(data: ChecklistsData, current: string, { say, fail }: Say, firstOpen: string | null = null) {
  const [drafts, setDrafts] = useState<Record<string, EditorTemplate>>(() => Object.fromEntries(data.lists.map((t) => [t.key, t])))
  const [status, setStatus] = useState<Record<string, SaveStatus>>({})
  const [dirty, setDirty] = useState(false)
  /** The task open in place, by id. */
  const [selected, setSelected] = useState<string | null>(firstOpen)
  /** Saved id -> the id the row was first drawn with, so a row keeps its key (and focus) when its saved id arrives. */
  const [rowKeys, setRowKeys] = useState<ReadonlyMap<string, string>>(() => new Map())
  /** Tasks sliding out. */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set())
  const reduced = useReducedMotion()

  const [saver] = useState(() =>
    createAutosave({
      drafts: data.lists,
      send: (d, knownIds) => saveChecklist({ ...toPayload(d), knownIds }),
      validate: missing,
      onDraft: (k, d) => setDrafts((p) => ({ ...p, [k]: d })),
      onStatus: (k, s, isDirty) => {
        setStatus((p) => ({ ...p, [k]: s }))
        setDirty(isDirty)
      },
      onIds: (ids) => {
        setRowKeys((prev) => {
          const next = new Map(prev)
          for (const [from, to] of ids) next.set(to, prev.get(from) ?? from)
          return next
        })
        setSelected((s) => (s && ids.has(s) ? ids.get(s)! : s))
      },
    }),
  )

  // Ask before leaving while something is not saved yet; send what is
  // waiting when the tab is hidden or the page goes.
  useLeaveGuard(dirty)
  useEffect(() => {
    const hidden = () => {
      if (document.visibilityState === "hidden") saver.flush()
    }
    const leave = () => saver.flush()
    document.addEventListener("visibilitychange", hidden)
    window.addEventListener("pagehide", leave)
    return () => {
      document.removeEventListener("visibilitychange", hidden)
      window.removeEventListener("pagehide", leave)
      saver.flush()
    }
  }, [saver])
  // Another list picked: the one left behind saves now, not after its quiet moment.
  useEffect(() => () => saver.flush(current), [saver, current])

  const edit = useCallback((fn: (t: EditorTemplate) => EditorTemplate) => saver.edit(current, fn(saver.draft(current))), [saver, current])
  const onSelect = useCallback((id: string | null) => setSelected(id), [])

  const onItemChange = useCallback(
    (id: string, patch: Partial<EditorItem>) => {
      // By id in whichever list holds it now: a photo can finish uploading
      // after the owner moved to another list, or after the task got its saved id.
      const real = saver.resolve(id)
      for (const { key } of data.lists) {
        const d = saver.draft(key)
        if (findItem(d, real)) return saver.edit(key, patchItem(d, real, patch))
      }
    },
    [saver, data.lists],
  )

  const onRemoveItem = useCallback(
    (id: string) => {
      const real = saver.resolve(id)
      setSelected((s) => (s === real ? null : s))
      const go = () => {
        // Its first save may have answered while it slid out: use the id it has now.
        const now = saver.resolve(real)
        setLeaving((l) => new Set([...l].filter((x) => x !== real)))
        const at = findItem(saver.draft(current), now)
        if (!at) return
        saver.edit(current, removeItem(saver.draft(current), now))
        say(`Removed ${at.item.en.trim() || "the task"}`, () =>
          saver.edit(current, insertItem(saver.draft(current), saver.resolve(at.section.id), at.index, { ...at.item, id: saver.resolve(at.item.id) })),
        )
      }
      if (reduced) return go()
      setLeaving((l) => new Set(l).add(real))
      window.setTimeout(go, LEAVE_MS)
    },
    [saver, current, reduced, say],
  )

  const onAddItem = useCallback((sectionId: string, en: string) => edit((t) => addItem(t, saver.resolve(sectionId), blankItem(en))), [edit, saver])
  const onMoveItem = useCallback((sectionId: string, from: number, to: number) => edit((t) => moveItem(t, saver.resolve(sectionId), from, to)), [edit, saver])
  const onMoveSection = useCallback((from: number, to: number) => edit((t) => moveSection(t, from, to)), [edit])
  const onMoveTo = useCallback((itemId: string, sectionId: string) => edit((t) => moveToSection(t, saver.resolve(itemId), saver.resolve(sectionId))), [edit, saver])
  const onSectionChange = useCallback(
    (sectionId: string, patch: Partial<EditorSection>) => edit((t) => patchSection(t, saver.resolve(sectionId), patch)),
    [edit, saver],
  )
  const onAddSection = useCallback(() => {
    const s = blankSection()
    edit((t) => ({ ...t, sections: [...t.sections, s] }))
    return s.id
  }, [edit])

  /**
   * Remove section. A saved section on a list with nothing else waiting is
   * removed on its own (removeChecklistSection); with other edits waiting the
   * list is saved as shown, without it. Checked first with the server's
   * rules, so a refusal never leaves the draft without the section. Undo puts
   * it back with its tasks, which keep their ids (and tonight's ticks).
   */
  const onRemoveSection = useCallback(
    async (sectionId: string) => {
      const k = current
      const id = saver.resolve(sectionId)
      const t = saver.draft(k)
      const at = t.sections.findIndex((s) => s.id === id)
      const section = t.sections[at]
      if (!section) return
      const why = cannotRemove(t, id)
      if (why) return fail(why)
      const without = (d: EditorTemplate) => ({ ...d, sections: d.sections.filter((s) => s.id !== id) })
      const putBack = (d: EditorTemplate): EditorTemplate => {
        if (d.sections.some((s) => s.id === saver.resolve(id))) return d
        const sections = d.sections.slice()
        sections.splice(Math.min(at, sections.length), 0, { ...section, items: section.items.map((i) => ({ ...i, id: saver.resolve(i.id) })) })
        return { ...d, sections }
      }
      setSelected((s) => (s && section.items.some((i) => i.id === s) ? null : s))
      say(`Removed ${section.nameEn.trim() || "the section"}`, () => saver.edit(k, putBack(saver.draft(k))))
      if (isNew(id)) return saver.edit(k, without(saver.draft(k)))
      const r = await saver.exclusive(k, async () => {
        saver.replace(k, without(saver.draft(k)))
        let res: Awaited<ReturnType<typeof removeChecklistSection>>
        try {
          res = await removeChecklistSection({ storeId: t.storeId, kind: t.kind, sectionId: id })
        } catch {
          res = { ok: false, error: "No connection, so the section wasn't removed. Try again." }
        }
        // Refused: it goes back where it was before anything else can save.
        if (!res.ok) saver.replace(k, putBack(saver.draft(k)))
        return res
      })
      if (r === null) {
        saver.edit(k, without(saver.draft(k)))
        saver.flush(k)
        return
      }
      // Removed, or refused and put back: either way nothing here is unsaved.
      saver.report(k, true)
      if (!r.ok) fail(r.error)
    },
    [current, saver, say, fail],
  )

  /** A whole check on or off at its store: shown at once, put back with the reason if it can't be saved. */
  const onToggle = useCallback(
    async (key: string) => {
      const flip = (to: boolean) => saver.edit(key, { ...saver.draft(key), enabled: to })
      const save = async (to: boolean) => {
        flip(to)
        if (await saver.settle(key)) return
        // Turned the other way again while this was saving: that one speaks for itself.
        if (saver.draft(key).enabled !== to) return
        const s = saver.status(key)
        flip(!to)
        fail(s.kind === "error" || s.kind === "invalid" ? s.error : "Couldn't save. Try again.")
      }
      const d = saver.draft(key)
      const to = !d.enabled
      say(`${d.storeName} ${d.label} is ${to ? "on" : "off"}`, () => void save(!to))
      await save(to)
    },
    [saver, say, fail],
  )

  const onPasteTasks = useCallback(
    (text: string, sectionId: string) => {
      const p = pasteTasks(saver.draft(current), text, saver.resolve(sectionId))
      if (p.problem || p.added.length === 0) return
      saver.edit(current, p.next)
      say(`Added ${plural(p.added.length, "task")}`, () =>
        saver.edit(current, unpaste(saver.draft(current), new Set(p.added.map(saver.resolve)), new Set(p.sections.map(saver.resolve)))),
      )
    },
    [saver, current, say],
  )

  /**
   * Copy to other stores: waits for this list's changes to save, copies what
   * is saved, then shows each store's new list here (they are all open at
   * once). Undo saves the lists those stores had.
   */
  const copyTo = useCallback(
    async (toStoreIds: string[]): Promise<{ ok: true } | { ok: false; error: string }> => {
      const targets = data.lists.filter((l) => l.kind === saver.draft(current).kind && toStoreIds.includes(l.storeId)).map((l) => l.key)
      const [saved] = await Promise.all([saver.settle(current), ...targets.map((k) => saver.settle(k))])
      if (!saved) return { ok: false, error: "Your latest changes haven't saved, so there is nothing new to copy yet. Fix what the page shows, then copy." }
      const src = saver.draft(current)
      let r: Awaited<ReturnType<typeof copyChecklistToOtherStores>>
      try {
        r = await copyChecklistToOtherStores({ storeId: src.storeId, kind: src.kind, toStoreIds })
      } catch {
        return { ok: false, error: "No connection, so we can't tell if it copied. Reload the page to see each store's list." }
      }
      const had: EditorTemplate[] = []
      for (const c of r.copied ?? []) {
        const key = targets.find((k) => saver.draft(k).storeId === c.storeId)
        if (!key) continue
        const old = saver.draft(key)
        had.push(old)
        saver.load(key, {
          ...src,
          key,
          storeId: old.storeId,
          storeName: old.storeName,
          enabled: old.enabled,
          sections: (r.sections ?? []).map((s, si) => ({ ...s, id: c.saved[si].id, items: s.items.map((i, ii) => ({ ...i, id: c.saved[si].items[ii] })) })),
        })
      }
      if (had.length > 0) {
        say(`Copied to ${had.length === 1 ? had[0].storeName : plural(had.length, "store")}`, () => {
          for (const old of had) {
            saver.edit(old.key, { ...old, enabled: saver.draft(old.key).enabled })
            saver.flush(old.key)
          }
        })
      }
      return r.ok ? { ok: true } : { ok: false, error: r.error }
    },
    [saver, current, data.lists, say],
  )

  const retry = useCallback(() => void saver.retry(current), [saver, current])

  return {
    drafts,
    status,
    selected,
    rowKeys,
    leaving,
    onSelect,
    edit,
    onItemChange,
    onRemoveItem,
    onAddItem,
    onMoveItem,
    onMoveSection,
    onMoveTo,
    onSectionChange,
    onAddSection,
    onRemoveSection,
    onToggle,
    onPasteTasks,
    copyTo,
    retry,
  }
}
