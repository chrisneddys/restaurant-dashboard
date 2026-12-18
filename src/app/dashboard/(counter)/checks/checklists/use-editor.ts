"use client"

import { useCallback, useEffect, useState } from "react"
import type { ChecklistsData, EditorItem, EditorSection, EditorTemplate } from "@/lib/counter/adapters/checks"
import { copyChecklistToOtherStores, removeChecklistSection, saveChecklist } from "@/lib/counter/actions/checks"
import { useLeaveGuard } from "@/components/counter/keep/use-leave-guard"
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"
import { createAutosave, type SaveStatus } from "./autosave"
import {
  addItem,
  blankItem,
  blankSection,
  cannotRemove,
  isNew,
  missing,
  moveItem,
  moveSection,
  patchItem,
  patchSection,
  removeItem,
  toPayload,
} from "./draft"

/** How long a removed task takes to slide out before it leaves the list. */
const LEAVE_MS = 220

/**
 * The editor's state: one draft per check, saved by itself (see autosave.ts),
 * the picked check and task, and every edit the page makes, each one a
 * stable function so the rows it is handed to are not drawn again when
 * another row changes.
 */
export function useChecklistEditor(data: ChecklistsData) {
  const storeId = data.store.id
  const [drafts, setDrafts] = useState<Record<string, EditorTemplate>>(() =>
    Object.fromEntries(data.templates.map((t) => [t.kind, t])),
  )
  const [kind, setKind] = useState<string>(data.templates[0]?.kind ?? "MORNING")
  const [status, setStatus] = useState<Record<string, SaveStatus>>({})
  const [dirty, setDirty] = useState(false)
  /** The task open in the column (desk) or sheet (phone), by id. */
  const [selected, setSelected] = useState<string | null>(null)
  /** Saved id -> the id the row was first drawn with, so a row keeps its key (and focus) when its saved id arrives. */
  const [rowKeys, setRowKeys] = useState<ReadonlyMap<string, string>>(() => new Map())
  /** Tasks sliding out. */
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set())
  /** A refused Remove section, shown under that section. */
  const [sectionNote, setSectionNote] = useState<{ id: string; text: string } | null>(null)
  const reduced = useReducedMotion()

  const [saver] = useState(() =>
    createAutosave({
      drafts: data.templates,
      send: (d, knownIds) => saveChecklist({ ...toPayload(storeId, d), knownIds }),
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

  const edit = useCallback(
    (fn: (t: EditorTemplate) => EditorTemplate) => saver.edit(kind, fn(saver.draft(kind))),
    [saver, kind],
  )

  const pickKind = useCallback((k: string) => {
    setKind(k)
    setSelected(null)
    setSectionNote(null)
  }, [])

  const onSelect = useCallback((id: string | null) => setSelected(id), [])

  const onItemChange = useCallback(
    (id: string, patch: Partial<EditorItem>) => {
      // By id in whichever check holds it now: a photo can finish uploading
      // after the owner switched check, or after the task got its saved id.
      const real = saver.resolve(id)
      for (const { kind: k } of data.templates) {
        const d = saver.draft(k)
        if (d.sections.some((s) => s.items.some((i) => i.id === real))) {
          saver.edit(k, patchItem(d, real, patch))
          return
        }
      }
    },
    [saver, data.templates],
  )

  const onRemoveItem = useCallback(
    (id: string) => {
      const real = saver.resolve(id)
      setSelected((s) => (s === real ? null : s))
      const go = () => {
        // Its first save may have answered while it slid out: use the id it has now.
        const now = saver.resolve(real)
        setLeaving((l) => {
          const n = new Set(l)
          n.delete(real)
          return n
        })
        edit((t) => removeItem(t, now))
      }
      if (reduced) return go()
      setLeaving((l) => new Set(l).add(real))
      window.setTimeout(go, LEAVE_MS)
    },
    [saver, edit, reduced],
  )

  const onAddItem = useCallback((sectionId: string, en: string) => edit((t) => addItem(t, saver.resolve(sectionId), blankItem(en))), [edit, saver])
  const onMoveItem = useCallback((sectionId: string, from: number, to: number) => edit((t) => moveItem(t, saver.resolve(sectionId), from, to)), [edit, saver])
  const onMoveSection = useCallback((from: number, to: number) => edit((t) => moveSection(t, from, to)), [edit])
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
   * Remove section. A saved section on a check with nothing else waiting is
   * removed on its own (removeChecklistSection); with other edits waiting the
   * list is saved as shown, without it. Checked first with the server's
   * rules, so a refusal never leaves the draft without the section.
   */
  const onRemoveSection = useCallback(
    async (sectionId: string) => {
      const k = kind
      const id = saver.resolve(sectionId)
      const t = saver.draft(k)
      const why = cannotRemove(t, id)
      if (why) {
        setSectionNote({ id, text: why })
        return
      }
      setSectionNote(null)
      const at = t.sections.findIndex((s) => s.id === id)
      const section = t.sections[at]
      const without = (d: EditorTemplate) => ({ ...d, sections: d.sections.filter((s) => s.id !== id) })
      if (selected && section?.items.some((i) => i.id === selected)) setSelected(null)
      if (isNew(id)) {
        saver.edit(k, without(saver.draft(k)))
        return
      }
      const r = await saver.exclusive(k, async () => {
        saver.replace(k, without(saver.draft(k)))
        let res: Awaited<ReturnType<typeof removeChecklistSection>>
        try {
          res = await removeChecklistSection({ storeId, kind: k, sectionId: id })
        } catch {
          res = { ok: false, error: "No connection, so the section wasn't removed. Try again." }
        }
        if (!res.ok) {
          // Put it back where it was before anything else can save: an edit
          // made while this ran is sent next, and must go with the section in it.
          const d = saver.draft(k)
          const sections = d.sections.slice()
          sections.splice(Math.min(at, sections.length), 0, section)
          saver.replace(k, { ...d, sections })
        }
        return res
      })
      if (r === null) {
        saver.edit(k, without(saver.draft(k)))
        saver.flush(k)
        return
      }
      if (r.ok) saver.report(k, true)
      else saver.report(k, false, r.error)
    },
    [kind, saver, selected, storeId],
  )

  /** Copy waits for this check's changes to save, then copies what is saved. */
  const copyTo = useCallback(
    async (toStoreIds: string[]) => {
      const ok = await saver.settle(kind)
      if (!ok) return { ok: false as const, error: "Your latest changes haven't saved, so there is nothing new to copy yet. Fix what the page shows, then copy." }
      return copyChecklistToOtherStores({ storeId, kind, toStoreIds })
    },
    [saver, kind, storeId],
  )

  const retry = useCallback(() => void saver.retry(kind), [saver, kind])
  const editKind = useCallback((k: string, fn: (t: EditorTemplate) => EditorTemplate) => saver.edit(k, fn(saver.draft(k))), [saver])

  return {
    drafts,
    kind,
    template: drafts[kind] as EditorTemplate | undefined,
    status: status[kind] ?? ({ kind: "idle" } as SaveStatus),
    dirty,
    selected,
    rowKeys,
    leaving,
    sectionNote,
    pickKind,
    onSelect,
    edit,
    /** Hours tab and check switch: an edit to one named check. */
    editKind,
    onItemChange,
    onRemoveItem,
    onAddItem,
    onMoveItem,
    onMoveSection,
    onSectionChange,
    onAddSection,
    onRemoveSection,
    copyTo,
    retry,
  }
}

export type ChecklistEditor = ReturnType<typeof useChecklistEditor>
