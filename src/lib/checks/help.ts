/**
 * How-to help on a store check task: a few short steps (one per line, in
 * English and Spanish) and up to four reference photos the owner adds, so
 * crew who don't know where something is can look before they ask.
 *
 * Reference photos are the owner's, added once, and only ever looked at.
 * They are not proof: the photos crew take on a Photo required task are
 * CheckMark rows and never pass through here.
 */

export const MAX_HELP_PHOTOS = 4
/** Characters per language: room for a full opening list of twenty-odd short steps. */
export const MAX_HELP_CHARS = 2000

const SAFE = /[^A-Za-z0-9._-]/g

/** Where an account's reference photos live in storage. */
export function helpPhotoPrefix(accountId: string): string {
  return `check-help/${accountId.replace(SAFE, "_")}/`
}

const KEY_TAIL = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/

/** A key this account uploaded: the right folder and the shape the upload gives it. */
export function isHelpPhotoKey(accountId: string, key: string): boolean {
  const prefix = helpPhotoPrefix(accountId)
  return key.startsWith(prefix) && KEY_TAIL.test(key.slice(prefix.length))
}

/** Steps from the stored text: one per line, blank lines dropped. */
function helpSteps(text: string | null | undefined): string[] {
  return (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
}

/** Stored text from what the owner typed: trimmed lines, no blank ones, null when empty. */
export function helpText(text: string | null | undefined): string | null {
  const steps = helpSteps(text)
  return steps.length > 0 ? steps.join("\n") : null
}

export type CrewHelp = {
  en: string[]
  /** Empty: crew reading Spanish see the English steps. */
  es: string[]
  /** Storage keys, in order. The crew page asks for each through its own link. */
  photos: string[]
  /** Crew tick each step on the list; the task ticks itself after the last one. */
  ticks: boolean
}

/** A task's help as crew get it, or null when it has none. */
export function crewHelp(row: {
  helpEn?: string | null
  helpEs?: string | null
  helpPhotos?: string[]
  helpTicks?: boolean
}): CrewHelp | null {
  const en = helpSteps(row.helpEn)
  const es = helpSteps(row.helpEs)
  const photos = row.helpPhotos ?? []
  if (en.length === 0 && es.length === 0 && photos.length === 0) return null
  // Ticks need steps to tick: the English list is the one they are counted on.
  return { en, es, photos, ticks: Boolean(row.helpTicks) && tickSteps(en).length > 0 }
}

/** One line of a tickable list: a group heading, or step `k` (counted over steps only, from 0). */
export type HelpLine = { head: string; k: null } | { text: string; k: number }

/** A line starting with "#" is a group heading ("# Main grill"); every other line is a step. */
export function helpLines(lines: string[]): HelpLine[] {
  let k = 0
  return lines.map((l) => (l.startsWith("#") ? { head: l.replace(/^#+\s*/, ""), k: null } : { text: l, k: k++ }))
}

/** The steps alone, in order: what crew tick. */
export function tickSteps(lines: string[]): string[] {
  return lines.filter((l) => !l.startsWith("#"))
}

/**
 * Spanish lines to show on a tickable list: only when they line up with the
 * English ones (same headings, same number of steps), since the ticks are
 * counted on the English list. Otherwise crew see the English list.
 */
export function tickLinesFor(help: CrewHelp, lang: "en" | "es"): HelpLine[] {
  if (lang === "es" && help.es.length === help.en.length && help.es.every((l, i) => l.startsWith("#") === help.en[i].startsWith("#"))) {
    return helpLines(help.es)
  }
  return helpLines(help.en)
}

/**
 * A step's tick is a `CheckMark` like a task's, on a made-up item id: the
 * task's id, then `#`, then the step number. Task ids never hold `#`, so
 * everything that counts tasks can tell a step apart.
 */
export const STEP_MARK = "#"

export function stepMarkId(itemId: string, k: number): string {
  return `${itemId}${STEP_MARK}${k}`
}

/** `{ itemId, k }` for a step mark's id, or null for a task's own. */
export function readStepMarkId(id: string): { itemId: string; k: number } | null {
  const at = id.indexOf(STEP_MARK)
  if (at <= 0) return null
  const k = Number(id.slice(at + 1))
  return Number.isInteger(k) && k >= 0 ? { itemId: id.slice(0, at), k } : null
}

export function isStepMark(id: string): boolean {
  return id.includes(STEP_MARK)
}

/** The link a crew phone loads a reference photo from. */
export function crewHelpPhotoUrl(code: string, key: string): string {
  return `/api/checks/${encodeURIComponent(code)}/help-photo?key=${encodeURIComponent(key)}`
}

/** The link the owner's editor previews a reference photo from. */
export function ownerHelpPhotoUrl(key: string): string {
  return `/api/checks/help-photo?key=${encodeURIComponent(key)}`
}
