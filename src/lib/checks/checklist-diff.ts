import { helpText } from "@/lib/checks/help"

/**
 * What a checklist save has to write, worked out against the check as it is
 * saved: only rows that are new, changed (any field, or their place) or gone.
 *
 * The Checklists editor saves by itself a moment after every edit, so the
 * save path is hot. It used to update every section and every task on every
 * save (about fifty round trips to Neon for a 45-task list, to rename one
 * task); now an unchanged row costs nothing and a rename is one write.
 *
 * Pure: the action reads the saved check once, hands it here, and runs the
 * plan inside its transaction. Rows read without a field (an older caller, a
 * test's bare `{ id }`) count as changed, so a missing field never skips a
 * write that is needed.
 */

/** The template's hours and switches, in the shape `checkTemplate.update` takes. */
export type HoursData = {
  opensAtMin: number
  submitFromMin: number
  dueAtMin: number
  dueByWeekday: number[]
  graceMin: number
  enabled: boolean
  /** Left out (undefined) keeps what is saved. */
  thanksgivingOff?: boolean
  thanksgivingOpensMin?: number | null
  thanksgivingDueMin?: number | null
  christmasOff?: boolean
  christmasOpensMin?: number | null
  christmasDueMin?: number | null
}

/** Every hours field the save can change, for the one read before it. */
export const TEMPLATE_HOURS_SELECT = {
  opensAtMin: true,
  submitFromMin: true,
  dueAtMin: true,
  dueByWeekday: true,
  graceMin: true,
  enabled: true,
  thanksgivingOff: true,
  thanksgivingOpensMin: true,
  thanksgivingDueMin: true,
  christmasOff: true,
  christmasOpensMin: true,
  christmasDueMin: true,
} as const

type SavedItem = {
  id: string
  sectionId?: string
  position?: number
  textEn?: string
  textEs?: string | null
  photoRequired?: boolean
  helpEn?: string | null
  helpEs?: string | null
  helpPhotos?: string[]
  helpTicks?: boolean
}
type SavedSection = {
  id: string
  position?: number
  nameEn?: string
  nameEs?: string | null
  photoRequired?: boolean
  enabled?: boolean
  items: SavedItem[]
}
export type SavedTemplate = { id: string; sections: SavedSection[] } & Partial<Record<keyof HoursData, unknown>>

/** One section or task as the editor sends it (already validated). */
type InputItem = {
  id?: string
  en: string
  es: string
  photoRequired: boolean
  helpEn: string
  helpEs: string
  helpPhotos: string[]
  helpTicks: boolean
}
type InputSection = { id?: string; nameEn: string; nameEs: string; enabled: boolean; items: InputItem[] }

type SectionData = { position: number; nameEn: string; nameEs: string | null; photoRequired: boolean; enabled: boolean }
type ItemData = {
  position: number
  textEn: string
  textEs: string | null
  photoRequired: boolean
  helpEn: string | null
  helpEs: string | null
  helpPhotos: string[]
  helpTicks: boolean
}

export type PlannedItem = {
  /** Set: the saved row this is. Unset: create it. */
  id?: string
  /** Set: write these fields (all of them, for a create). Unset: nothing to write. */
  data?: ItemData
  /**
   * Create only: the id this task had before it was removed. An Undo puts the
   * task back under its own id, so the ticks crew already made stay on it.
   */
  was?: string
  /** The task now sits in another section (or a new one): write its section id too. */
  moved?: boolean
}
export type PlannedSection = { id?: string; data?: SectionData; items: PlannedItem[] }

export type ChecklistPlan = {
  /** Set only when an hours field differs from what is saved. */
  hours: HoursData | null
  sections: PlannedSection[]
  keptSections: Set<string>
  keptItems: Set<string>
  removedSections: number
  removedItems: number
  /** The saved rows to delete, by id. */
  removeSections: string[]
  removeItems: string[]
  /** Row writes the plan makes, not counting the hours update: creates, updates and the (at most two) deletes. */
  writeCount: number
}

const same = (a: unknown, b: unknown): boolean => {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => x === b[i])
  return a === b
}

/** True when every field in `data` matches `saved` (a field `saved` lacks never matches). */
function matches(saved: Record<string, unknown>, data: Record<string, unknown>): boolean {
  return Object.keys(data).every((k) => data[k] === undefined || (k in saved && same(saved[k], data[k])))
}

/**
 * `known`: the saved ids the editor that sent this has ever been shown. When
 * given, only a known row that is missing from the draft is deleted. The
 * editor saves by itself, so a tab left open since yesterday must not delete
 * the tasks another tab or phone added since: it never saw them, so their
 * absence from its draft is not a decision to remove them.
 */
export function planChecklistWrites(saved: SavedTemplate, hours: HoursData, sections: InputSection[], known?: ReadonlySet<string>): ChecklistPlan {
  const ownSections = new Map(saved.sections.map((s) => [s.id, s]))
  const ownItems = new Map(saved.sections.flatMap((s) => s.items.map((i) => [i.id, i] as const)))
  const keptSections = new Set(sections.map((s) => s.id).filter((id): id is string => Boolean(id && ownSections.has(id))))
  const keptItems = new Set(
    sections.flatMap((s) => s.items.map((i) => i.id)).filter((id): id is string => Boolean(id && ownItems.has(id))),
  )

  let writeCount = 0
  const planned: PlannedSection[] = sections.map((s, si) => {
    const data: SectionData = { position: si, nameEn: s.nameEn, nameEs: s.nameEs || null, photoRequired: false, enabled: s.enabled }
    const was = s.id && keptSections.has(s.id) ? ownSections.get(s.id) : undefined
    const sectionChanged = !was || !matches(was, data)
    if (sectionChanged) writeCount++
    const items = s.items.map((i, ii): PlannedItem => {
      const itemData: ItemData = {
        position: ii,
        textEn: i.en,
        textEs: i.es || null,
        photoRequired: i.photoRequired,
        helpEn: helpText(i.helpEn),
        helpEs: helpText(i.helpEs),
        helpPhotos: i.helpPhotos,
        helpTicks: i.helpTicks,
      }
      const old = i.id && keptItems.has(i.id) ? ownItems.get(i.id) : undefined
      if (!old) {
        writeCount++
        // Only an id this editor was shown can be asked for again.
        return i.id && known?.has(i.id) && !ownItems.has(i.id) ? { data: itemData, was: i.id } : { data: itemData }
      }
      const moved = !was || old.sectionId !== was.id
      if (!moved && matches(old, itemData)) return { id: old.id }
      writeCount++
      return { id: old.id, data: itemData, moved }
    })
    return { id: was?.id, data: sectionChanged ? data : undefined, items }
  })

  const gone = (id: string, kept: Set<string>) => !kept.has(id) && (!known || known.has(id))
  const removeSections = [...ownSections.keys()].filter((id) => gone(id, keptSections))
  const removeItems = [...ownItems.keys()].filter((id) => gone(id, keptItems))
  const removedSections = removeSections.length
  const removedItems = removeItems.length
  if (removedSections > 0) writeCount++
  if (removedItems > 0) writeCount++

  return {
    hours: matches(saved, hours) ? null : hours,
    sections: planned,
    keptSections,
    keptItems,
    removedSections,
    removedItems,
    removeSections,
    removeItems,
    writeCount,
  }
}
