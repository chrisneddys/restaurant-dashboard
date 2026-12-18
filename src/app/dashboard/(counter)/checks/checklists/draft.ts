import type { EditorItem, EditorSection, EditorTemplate } from "@/lib/counter/adapters/checks"
import { tickSteps } from "@/lib/checks/help"

/**
 * The Checklists editor's draft, as plain functions: times, the immutable
 * edits (only the section and task that changed get a new object, so a row
 * that did not change is not drawn again), what is missing before a save,
 * and the save payload.
 */

export type Kind = "MORNING" | "EVENING"

const pad2 = (n: number) => String(n).padStart(2, "0")
export const toTime = (min: number) => `${pad2(Math.floor((min % 1440) / 60))}:${pad2(min % 60)}`
export const fromTime = (v: string) => {
  const [h, m] = v.split(":").map(Number)
  return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : 0
}
/** A due clock time is the first one after the open time, past midnight if need be. */
export const afterOpen = (clock: number, opens: number) => {
  const d = clock + (opens >= 1440 ? 1440 : 0)
  return d <= opens ? d + 1440 : d
}
/** The same, but the open time itself is allowed (Submit may open with the list). */
export const atOrAfter = (clock: number, ref: number) => {
  const d = clock + (ref >= 1440 ? 1440 : 0)
  return d < ref ? d + 1440 : d
}
export const label12 = (min: number) => {
  const m = ((min % 1440) + 1440) % 1440
  const h = Math.floor(m / 60)
  return `${h % 12 === 0 ? 12 : h % 12}:${pad2(m % 60)} ${h < 12 ? "am" : "pm"}`
}
/** Monday first, with each day's index into `dueByWeekday` (Sunday = 0). */
export const WEEK: Array<[string, number]> = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]]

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
  return null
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

/** Steps crew tick, when the task is broken into steps; 0 otherwise. */
export function stepCount(i: EditorItem): number {
  if (!i.helpTicks) return 0
  return tickSteps(i.helpEn.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)).length
}

export function counts(t: EditorTemplate): { tasks: number; photos: number; steps: number; off: number } {
  let tasks = 0
  let photos = 0
  let steps = 0
  let off = 0
  for (const s of t.sections) {
    if (!s.enabled) {
      off++
      continue
    }
    tasks += s.items.length
    for (const i of s.items) {
      if (i.photoRequired) photos++
      steps += stepCount(i)
    }
  }
  return { tasks, photos, steps, off }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The check card's line: "Opens 9:00 am · submit 4:30 – 6:30 pm · 7 tasks · 2 photos". */
export function cardLine(t: EditorTemplate, short = false): string {
  if (!t.enabled) return "Switched off at this store"
  const c = counts(t)
  if (short) return `${label12(t.opensAtMin)} · ${plural(c.tasks, "task")}`
  return [
    `Opens ${label12(t.opensAtMin)}`,
    `submit ${label12(t.submitFromMin)} – ${label12(t.dueAtMin)}`,
    plural(c.tasks, "task"),
    c.photos ? plural(c.photos, "photo") : "no photos",
    ...(c.off ? [`${plural(c.off, "section")} off`] : []),
  ].join(" · ")
}

export { plural }

// ─── Payload ────────────────────────────────────────────────────────────────

/** What `saveChecklist` takes for this draft. Temporary ids go as none. */
export function toPayload(storeId: string, t: EditorTemplate) {
  return {
    storeId,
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
