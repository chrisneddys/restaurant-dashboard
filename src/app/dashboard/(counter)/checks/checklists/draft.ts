import type { EditorItem, EditorSection, EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { tickSteps } from "@/lib/checks/help"
import { parsePastedList } from "@/lib/checks/step-editor"
import { hoursProblem } from "./hours-model"

/**
 * The Checklists editor's draft, as plain functions: the immutable
 * edits (only the section and task that changed get a new object, so a row
 * that did not change is not drawn again), what is missing before a save,
 * and the save payload.
 */

type Kind = "MORNING" | "EVENING"

export const isNew = (id: string) => id.startsWith("new-")
let tmpId = 0
export const newId = () => `new-${++tmpId}`
export const blankItem = (en = ""): EditorItem => ({ id: newId(), en, es: "", photoRequired: false, helpEn: "", helpEs: "", helpPhotos: [], helpTicks: false })
export const blankSection = (): EditorSection => ({ id: newId(), nameEn: "", nameEs: "", enabled: true, items: [] })

// ─── Edits ──────────────────────────────────────────────────────────────────

export function patchSection(t: EditorTemplate, sectionId: string, patch: Partial<EditorSection>): EditorTemplate {
  return { ...t, sections: t.sections.map((s) => (s.id === sectionId ? { ...s, ...patch } : s)) }
}

export function patchItem(t: EditorTemplate, itemId: string, patch: Partial<EditorItem>): EditorTemplate {
  const si = t.sections.findIndex((s) => s.items.some((i) => i.id === itemId))
  if (si < 0) return t
  const sections = t.sections.slice()
  const s = sections[si]
  sections[si] = { ...s, items: s.items.map((i) => (i.id === itemId ? { ...i, ...patch, id: i.id } : i)) }
  return { ...t, sections }
}

export function removeItem(t: EditorTemplate, itemId: string): EditorTemplate {
  return { ...t, sections: t.sections.map((s) => (s.items.some((i) => i.id === itemId) ? { ...s, items: s.items.filter((i) => i.id !== itemId) } : s)) }
}

export function addItem(t: EditorTemplate, sectionId: string, item: EditorItem): EditorTemplate {
  return { ...t, sections: t.sections.map((s) => (s.id === sectionId ? { ...s, items: [...s.items, item] } : s)) }
}

/** The section and place a task is in, or null. */
export function findItem(t: EditorTemplate, itemId: string): { section: EditorSection; index: number; item: EditorItem } | null {
  for (const section of t.sections) {
    const index = section.items.findIndex((i) => i.id === itemId)
    if (index >= 0) return { section, index, item: section.items[index] }
  }
  return null
}

/** Puts a task (back) into a section at a place; into the last section when that one is gone. */
export function insertItem(t: EditorTemplate, sectionId: string, index: number, item: EditorItem): EditorTemplate {
  const at = t.sections.findIndex((s) => s.id === sectionId)
  const to = at >= 0 ? at : t.sections.length - 1
  return { ...t, sections: t.sections.map((s, i) => (i === to ? { ...s, items: [...s.items.slice(0, index), item, ...s.items.slice(index)] } : s)) }
}

/** Moves a task to the end of another section. */
export function moveToSection(t: EditorTemplate, itemId: string, sectionId: string): EditorTemplate {
  const at = findItem(t, itemId)
  if (!at || at.section.id === sectionId || !t.sections.some((s) => s.id === sectionId)) return t
  return addItem(removeItem(t, itemId), sectionId, at.item)
}

const move = <T,>(list: T[], from: number, to: number): T[] => {
  const next = list.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export function moveItem(t: EditorTemplate, sectionId: string, from: number, to: number): EditorTemplate {
  return { ...t, sections: t.sections.map((s) => (s.id === sectionId ? { ...s, items: move(s.items, from, to) } : s)) }
}

export function moveSection(t: EditorTemplate, from: number, to: number): EditorTemplate {
  return { ...t, sections: move(t.sections, from, to) }
}

/** The save's own limits. */
const MAX_SECTIONS = 8
const MAX_TASKS = 40

export type PastedTasks = {
  next: EditorTemplate
  /** The new tasks' ids, and the sections made for them, for Undo. */
  added: string[]
  sections: string[]
  /** Why it can't go in as pasted, or null. */
  problem: string | null
}

/**
 * A pasted list as tasks: one line, one task. A line ending in a colon names a
 * section: the lines under it go there, into the section already called that
 * or a new one. Lines before any name go to `sectionId`.
 */
export function pasteTasks(t: EditorTemplate, text: string, sectionId: string): PastedTasks {
  const sections = t.sections.map((s) => ({ ...s, items: [...s.items] }))
  const made: string[] = []
  const added: string[] = []
  let into = sections.find((s) => s.id === sectionId) ?? sections[0]
  for (const r of parsePastedList(text)) {
    if (r.kind === "group") {
      const same = sections.find((s) => s.nameEn.trim().toLowerCase() === r.en.toLowerCase())
      into = same ?? { ...blankSection(), nameEn: r.en, nameEs: r.es }
      if (!same) {
        sections.push(into)
        made.push(into.id)
      }
      continue
    }
    const item = { ...blankItem(r.en), es: r.es }
    into?.items.push(item)
    added.push(item.id)
  }
  const full = sections.find((s) => s.items.length > MAX_TASKS)
  const problem = full
    ? `${full.nameEn || "That section"} would have ${full.items.length} tasks. A section holds up to ${MAX_TASKS}.`
    : sections.length > MAX_SECTIONS
      ? `That makes ${sections.length} sections. A check holds up to ${MAX_SECTIONS}.`
      : null
  return { next: { ...t, sections }, added, sections: made, problem }
}

/** Takes out what one paste put in: its tasks, and the sections made for it that hold nothing else. */
export function unpaste(t: EditorTemplate, added: ReadonlySet<string>, sections: ReadonlySet<string>): EditorTemplate {
  return {
    ...t,
    sections: t.sections
      .map((s) => (s.items.some((i) => added.has(i.id)) ? { ...s, items: s.items.filter((i) => !added.has(i.id)) } : s))
      .filter((s) => !(sections.has(s.id) && s.items.length === 0)),
  }
}

// ─── Saved ids ──────────────────────────────────────────────────────────────

/**
 * Temporary id -> saved id, matched through the list as it was sent (by
 * position there). Only ids that changed are in the map.
 */
export function savedIdMap(sent: EditorTemplate, saved: Array<{ id: string; items: string[] }>): Map<string, string> {
  const ids = new Map<string, string>()
  sent.sections.forEach((s, si) => {
    const sid = saved[si]?.id
    if (sid && sid !== s.id) ids.set(s.id, sid)
    s.items.forEach((i, ii) => {
      const id = saved[si]?.items[ii]
      if (id && id !== i.id) ids.set(i.id, id)
    })
  })
  return ids
}

/**
 * Swaps temporary ids for the ones the server gave, applied by id to the
 * draft as it is now, so a keystroke made while saving isn't lost. Rows
 * without a swap keep their object.
 */
export function withSavedIds(now: EditorTemplate, ids: Map<string, string>): EditorTemplate {
  if (ids.size === 0) return now
  return {
    ...now,
    sections: now.sections.map((s) => {
      const items = s.items.some((i) => ids.has(i.id)) ? s.items.map((i) => (ids.has(i.id) ? { ...i, id: ids.get(i.id)! } : i)) : s.items
      return ids.has(s.id) || items !== s.items ? { ...s, id: ids.get(s.id) ?? s.id, items } : s
    }),
  }
}

// ─── What is missing ────────────────────────────────────────────────────────

/**
 * The first thing that stops this draft saving, in the owner's words, or
 * null. Only what the row itself can show (a name left empty); everything
 * else is the server's to say.
 */
export function missing(t: EditorTemplate): string | null {
  if (t.sections.some((s) => !s.nameEn.trim())) return "A section has no name yet. Name it and it saves."
  if (t.sections.some((s) => s.items.some((i) => !i.en.trim()))) return "A task has no name yet. Name it and it saves."
  return hoursProblem(t)
}

/**
 * Remove section, checked here first with the server's own rules and words,
 * so a refused removal never leaves the draft without the section.
 */
export function cannotRemove(t: EditorTemplate, sectionId: string): string | null {
  const rest = t.sections.filter((s) => s.id !== sectionId)
  if (rest.length === 0 || !rest.some((s) => s.items.length > 0)) return "A check needs at least one task, so this section can't go."
  if (t.enabled && !rest.some((s) => s.enabled && s.items.length > 0)) {
    return "This is the only section crew see. Switch another one on first, or turn the whole check off."
  }
  return null
}

// ─── Summaries ──────────────────────────────────────────────────────────────

/** How many steps the task has, ticked by crew or only read. */
export function stepLines(i: EditorItem): number {
  return tickSteps(i.helpEn.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)).length
}

/** What crew get from this list: hidden sections count for nothing. */
export function counts(t: EditorTemplate): { tasks: number } {
  return { tasks: t.sections.reduce((n, s) => n + (s.enabled ? s.items.length : 0), 0) }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export { plural }

// ─── Payload ────────────────────────────────────────────────────────────────

/** What `saveChecklist` takes for this draft. Temporary ids go as none. */
export function toPayload(t: EditorTemplate) {
  return {
    storeId: t.storeId,
    kind: t.kind as Kind,
    opensAtMin: t.opensAtMin,
    submitFromMin: t.submitFromMin,
    dueAtMin: t.dueAtMin,
    dueByWeekday: t.dueByWeekday,
    graceMin: 0,
    enabled: t.enabled,
    thanksgivingOff: t.thanksgivingOff,
    thanksgivingOpensMin: t.thanksgivingOpensMin,
    thanksgivingDueMin: t.thanksgivingDueMin,
    christmasOff: t.christmasOff,
    christmasOpensMin: t.christmasOpensMin,
    christmasDueMin: t.christmasDueMin,
    sections: t.sections.map((s) => ({
      id: isNew(s.id) ? undefined : s.id,
      nameEn: s.nameEn,
      nameEs: s.nameEs,
      enabled: s.enabled,
      items: s.items.map((i) => ({
        id: isNew(i.id) ? undefined : i.id,
        en: i.en,
        es: i.es,
        photoRequired: i.photoRequired,
        helpEn: i.helpEn,
        helpEs: i.helpEs,
        helpPhotos: i.helpPhotos,
        helpTicks: i.helpTicks,
      })),
    })),
  }
}
