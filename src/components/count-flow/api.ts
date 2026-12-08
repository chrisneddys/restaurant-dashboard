import type { CrewCountView } from "@/lib/checks/count-view"
import type { ChangeWhy } from "@/lib/inventory/count-changes"

export type CountSaveResult =
  | { ok: true; countId: string }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean; moved?: boolean }
export type CountSaveLike =
  | { ok: true }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean; moved?: boolean }
export type CountFinishResult =
  | { ok: true }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean }

export type { ChangeWhy }

/** The three calls the count needs. `null` from `refresh` means "couldn't reach the server". */
export type CountApi = {
  /**
   * Saves one item. `values: null` takes it back to "not counted". With `was`
   * (what this phone believes is saved, null for nothing) the save lands only
   * on that and only once; otherwise it answers `moved` and writes nothing.
   * `unanswered` are the ids of this screen's earlier requests for the item
   * that got no answer: a number one of them left behind is this phone's own,
   * and saving over it is not "someone else changed this".
   */
  save: (input: { countId: string | null; countItemId: string; values: number[] | null; was?: number[] | null; requestId?: string; unanswered?: string[] }) => Promise<CountSaveResult>
  finish: (countId: string) => Promise<CountFinishResult>
  refresh: () => Promise<CrewCountView | "signed-out" | null>
  /**
   * Changes one item on this week's count after it was sent. Left out where
   * that is not offered. `was` is what the sent count showed on this phone.
   */
  change?: (input: { countId: string; countItemId: string; values: number[]; was: number[] | null; why: ChangeWhy; requestId?: string; unanswered?: string[] }) => Promise<CountSaveLike>
}

/**
 * A name for one tap. It travels with a save that names what it replaces, so
 * the server knows a request it has already applied by its name, not by
 * guessing from the numbers. `crypto.randomUUID` is missing on a page not
 * served over https, hence the fallback.
 */
export function newRequestId(): string {
  const c = globalThis.crypto
  if (c && typeof c.randomUUID === "function") return c.randomUUID()
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

/**
 * The id for a tap. An id names ONE tap: `last` is a tap that got no answer
 * (no signal, a timeout), and only tapping again on exactly that reuses its
 * id. The caller forgets `last` the moment any answer arrives, so the next
 * tap is a new request even when its numbers are the same.
 */
export function requestIdFor(last: { what: string; id: string } | null, what: string): { what: string; id: string } {
  return last && last.what === what ? last : { what, id: newRequestId() }
}

/**
 * A request that got no answer joins the ones sent with the next save
 * (`unanswered`). The last few are enough: only the one that last wrote the
 * item matters to the server.
 */
export function withUnanswered(list: string[], id: string): string[] {
  return list.includes(id) ? list : [...list, id].slice(-8)
}
