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
 * object, never a list): for each stop on the line, the id of the request
 * that put that stop where it is now, as `{ by: { <CountItem id>: <id> } }`.
 * So a request arriving twice is known by its id and not guessed from the
 * numbers it carries, and a phone whose answer was lost can say "the number
 * there is my own" (`saveCountStop`). A stop's id is replaced by every write
 * to that stop and dropped by a write that carries none: once the stored
 * numbers have moved on, no earlier request can still be "already applied",
 * and an id left behind would answer ok to a later request without writing
 * it. It is kept PER STOP because one ingredient can sit at two places on the
 * list (beef in the walk-in, patties on the line) and both write the same
 * line: when the line remembered a single id, a save at one stop wiped the
 * other stop's, and that stop's retry of a lost answer was told "someone
 * else changed this". Lines written before 2026-12-07 hold `{ ids: [id] }`
 * for the whole line; `appliedTo` still reads that until the line is next
 * written.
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

/** Where a line remembers, per stop, the request that last wrote it: `{ by: { [countItemId]: id } }`. */
export const APPLIED_KEY = "__applied"

const appliedHeld = (breakdown: unknown): Record<string, unknown> | null => {
  if (!breakdown || typeof breakdown !== "object" || Array.isArray(breakdown)) return null
  const held = (breakdown as Record<string, unknown>)[APPLIED_KEY]
  return held && typeof held === "object" && !Array.isArray(held) ? (held as Record<string, unknown>) : null
}

/** Each stop's last-writing request id, as the line holds it. Anything malformed is left out. */
export function readApplied(breakdown: unknown): Record<string, string> {
  const by = appliedHeld(breakdown)?.by
  if (!by || typeof by !== "object" || Array.isArray(by)) return {}
  return Object.fromEntries(Object.entries(by as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"))
}

/**
 * The id of the request that put this stop where it is, if that write
 * carried one. A line from before ids were kept per stop names one id for the
 * whole line; it is read as this stop's, which is safe because an id names
 * one tap on one item and can only ever be matched by that tap.
 */
export function appliedTo(breakdown: unknown, stop: string): string | null {
  const held = appliedHeld(breakdown)
  if (!held) return null
  if (held.by !== undefined) return readApplied(breakdown)[stop] ?? null
  const ids = Array.isArray(held.ids) ? held.ids.filter((x): x is string => typeof x === "string") : []
  return ids[ids.length - 1] ?? null
}

/**
 * What a line remembers after `stop` is written: that write's id for that
 * stop (nothing when it had none), and every other stop's as it was. A stop
 * that is no longer on the line (`kept`) is forgotten with it.
 */
export function appliedAfter(breakdown: unknown, stop: string, requestId: string | undefined, kept: ReadonlyArray<string>): Record<string, string> {
  const { [stop]: _replaced, ...others } = readApplied(breakdown)
  const next = requestId ? { ...others, [stop]: requestId } : others
  return Object.fromEntries(Object.entries(next).filter(([id]) => kept.includes(id)))
}

/** What a change is told once the count's week has turned over. */
export const CHANGE_CLOSED = "This inventory can no longer be changed. A new week has started."
/** What a change is told when the count is not a sent one. */
export const CHANGE_NOT_SENT = "Only an inventory that was sent can be changed this way."
/** What a change is told when the item was set up differently after the count was sent. */
export const CHANGE_SETUP = "This item's setup changed after the inventory was sent. Ask the owner to fix it."
