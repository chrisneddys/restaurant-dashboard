import { SERVICES } from "./service-list"

/**
 * Checking what a developer types on the Usage page, before any write. Plain
 * functions (a "use server" file may export only actions), each answering
 * either the clean value or the words to show beside the field.
 */

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string }

export const KEY_LABEL_MAX = 60
export const KEY_NOTE_MAX = 200
/** Vercel's dashboard figure is for one month; anything past this is a typo. */
export const CPU_HOURS_MAX = 744

export type KeyInput = { id?: string | null; service: string; label: string; endsAt: string; note: string }
export type CleanKey = { id: string | null; service: string; label: string; endsAt: Date | null; note: string | null }

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

/** "2027-01-12" to that calendar date at UTC midnight (the column is a date), or null for a bad one. */
export function parseDay(text: string): Date | null {
  const m = DATE.exec(text)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const at = new Date(Date.UTC(y, mo - 1, d))
  if (at.getUTCFullYear() !== y || at.getUTCMonth() !== mo - 1 || at.getUTCDate() !== d) return null
  if (y < 2000 || y > 2100) return null
  return at
}

export function checkKey(input: unknown): Checked<CleanKey> {
  if (!input || typeof input !== "object") return { ok: false, error: "Nothing to save" }
  const raw = input as Partial<Record<keyof KeyInput, unknown>>
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")
  const service = str(raw.service)
  if (!SERVICES.some((s) => s.id === service)) return { ok: false, error: "Pick a service from the list" }
  const label = str(raw.label).replace(/\s+/g, " ")
  if (label === "") return { ok: false, error: "Name the key, for example “Sign-in secret”" }
  if (label.length > KEY_LABEL_MAX) return { ok: false, error: `Keep the name under ${KEY_LABEL_MAX} characters` }
  const endsText = str(raw.endsAt)
  const endsAt = endsText === "" ? null : parseDay(endsText)
  if (endsText !== "" && !endsAt) return { ok: false, error: "That end date is not a real date" }
  const note = str(raw.note)
  if (note.length > KEY_NOTE_MAX) return { ok: false, error: `Keep the note under ${KEY_NOTE_MAX} characters` }
  if (endsAt === null && note === "") return { ok: false, error: "Give an end date, or a note saying why it has none" }
  const id = raw.id === undefined || raw.id === null || raw.id === "" ? null : typeof raw.id === "string" ? raw.id : undefined
  if (id === undefined) return { ok: false, error: "Nothing to save" }
  return { ok: true, value: { id, service, label, endsAt, note: note === "" ? null : note } }
}

/** Vercel's own CPU figure as typed: whole hours and minutes, to seconds. */
export function checkCpuFigure(input: unknown): Checked<number> {
  if (!input || typeof input !== "object") return { ok: false, error: "Type the hours and minutes" }
  const raw = input as { hours?: unknown; minutes?: unknown }
  const num = (v: unknown): number | null => {
    const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim() : ""
    if (s === "") return 0
    return /^\d+$/.test(s) ? Number(s) : null
  }
  const hours = num(raw.hours)
  const minutes = num(raw.minutes)
  if (hours === null || minutes === null) return { ok: false, error: "Use whole numbers for hours and minutes" }
  if (minutes > 59) return { ok: false, error: "Minutes go up to 59" }
  if (hours > CPU_HOURS_MAX) return { ok: false, error: `A month has at most ${CPU_HOURS_MAX} hours` }
  const seconds = hours * 3600 + minutes * 60
  if (seconds === 0) return { ok: false, error: "Type the figure Vercel shows, more than 0" }
  return { ok: true, value: seconds }
}
