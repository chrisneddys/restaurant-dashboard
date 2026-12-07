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
 *
 * THE LOG IS CAPPED (`capChanges`). A line keeps its first change, whose
 * `from` is the numbers as sent, and its most recent `CHANGE_LOG_RECENT`
 * (30); anything between is dropped, so one line's JSON cannot grow without
 * end.
 *
 * `APPLIED_KEY` sits beside it for the same reason and by the same rule (an
 * object, never a list): the ids of the last few requests applied to the
 * line, so a request that arrives twice is known by its id and not guessed
 * from the numbers it carries.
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

/** How many of the latest changes a line keeps, besides its first. */
export const CHANGE_LOG_RECENT = 30

/** The first change (the as-sent numbers) and the most recent 30. */
export function capChanges(log: CountChange[]): CountChange[] {
  return log.length <= CHANGE_LOG_RECENT + 1 ? log : [log[0], ...log.slice(-CHANGE_LOG_RECENT)]
}

/** Where a line remembers the requests already applied to it: `{ ids: string[] }`, newest last. */
export const APPLIED_KEY = "__applied"
/** How many request ids a line remembers. A retry comes seconds after its first try, not eight saves later. */
export const APPLIED_KEPT = 8

/** The ids of the requests already applied to this line. */
export function readApplied(breakdown: unknown): string[] {
  if (!breakdown || typeof breakdown !== "object" || Array.isArray(breakdown)) return []
  const held = (breakdown as Record<string, unknown>)[APPLIED_KEY]
  const ids = held && typeof held === "object" && !Array.isArray(held) ? (held as { ids?: unknown }).ids : null
  return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : []
}

/** The remembered ids with one more, the oldest dropped past `APPLIED_KEPT`. */
export function withApplied(ids: string[], requestId: string | undefined): string[] {
  return (requestId ? [...ids.filter((x) => x !== requestId), requestId] : ids).slice(-APPLIED_KEPT)
}

/** What a change is told once the count's week has turned over. */
export const CHANGE_CLOSED = "This inventory can no longer be changed. A new week has started."
/** What a change is told when the count is not a sent one. */
export const CHANGE_NOT_SENT = "Only an inventory that was sent can be changed this way."
/** What a change is told when the item was set up differently after the count was sent. */
export const CHANGE_SETUP = "This item's setup changed after the inventory was sent. Ask the owner to fix it."
