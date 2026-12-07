/**
 * Changes made to a count after it was sent. Pure, so a page can read them
 * without the count's server code.
 *
 * WHERE THEY ARE KEPT. There is no table for them, so each change is appended
 * to the changed line's own `StockCountLine.breakdown`, under the reserved key
 * `CHANGE_KEY`, as `{ log: CountChange[] }`. Every other key of `breakdown` is
 * a CountItem id (a cuid) holding a LIST of numbers, and every reader of
 * `breakdown` (`loadCrewCount`, `adapters/count.ts`, `adapters/inventory-shelf.ts`,
 * `saveCountStop`) either looks a CountItem id up by name or takes only the
 * keys whose value is a list. This key is an object, never a list, and is no
 * CountItem's id, so every one of them passes over it. `StockCountLine.note`
 * was the other candidate and was not used: it is cut at 500 characters, is
 * shown to the owner as written, and is rewritten whole by every save.
 */
export const CHANGE_KEY = "__changes"

/** Why a sent count was changed: more was found, or it was counted wrong. */
export type ChangeWhy = "more" | "wrong"

export type CountChange = {
  /** When, ISO. */
  at: string
  /** Who, by name, as it reads at the time. */
  by: string
  /** The crew member (PIN) or the user (owner) who changed it; one of the two. */
  crewMemberId?: string
  userId?: string
  why: ChangeWhy
  /** The CountItem changed. */
  item: string
  /** The numbers per box before (null: it was not counted) and after. */
  from: number[] | null
  to: number[]
  /** The line's total in recipe units before and after. */
  qtyFrom: number
  qtyTo: number
}

/** The changes recorded on one line's `breakdown`, oldest first. Anything malformed is left out. */
export function readChanges(breakdown: unknown): CountChange[] {
  if (!breakdown || typeof breakdown !== "object" || Array.isArray(breakdown)) return []
  const held = (breakdown as Record<string, unknown>)[CHANGE_KEY]
  const log = held && typeof held === "object" && !Array.isArray(held) ? (held as { log?: unknown }).log : null
  if (!Array.isArray(log)) return []
  return log.filter(
    (c): c is CountChange =>
      Boolean(c) && typeof c === "object" && typeof (c as CountChange).at === "string" && typeof (c as CountChange).item === "string" && Array.isArray((c as CountChange).to),
  )
}

/** What a change is told once the count's week has turned over. */
export const CHANGE_CLOSED = "This inventory can no longer be changed. A new week has started."
/** What a change is told when the count is not a sent one. */
export const CHANGE_NOT_SENT = "Only an inventory that was sent can be changed this way."
/** What a change is told when the item was set up differently after the count was sent. */
export const CHANGE_SETUP = "This item's setup changed after the inventory was sent. Ask the owner to fix it."
