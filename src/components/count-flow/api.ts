import type { CrewCountView } from "@/lib/checks/count-view"

export type CountSaveResult =
  | { ok: true; countId: string }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean; moved?: boolean }
export type CountSaveLike =
  | { ok: true }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean; moved?: boolean }
export type CountFinishResult =
  | { ok: true }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean }

/** Why a sent count is being changed: more was found, or it was counted wrong. */
export type ChangeWhy = "more" | "wrong"

/** The three calls the count needs. `null` from `refresh` means "couldn't reach the server". */
export type CountApi = {
  /**
   * Saves one item. `values: null` takes it back to "not counted". With `was`
   * (what this phone believes is saved, null for nothing) the save lands only
   * on that and only once; otherwise it answers `moved` and writes nothing.
   */
  save: (input: { countId: string | null; countItemId: string; values: number[] | null; was?: number[] | null }) => Promise<CountSaveResult>
  finish: (countId: string) => Promise<CountFinishResult>
  refresh: () => Promise<CrewCountView | "signed-out" | null>
  /**
   * Changes one item on this week's count after it was sent. Left out where
   * that is not offered. `was` is what the sent count showed on this phone.
   */
  change?: (input: { countId: string; countItemId: string; values: number[]; was: number[] | null; why: ChangeWhy }) => Promise<CountSaveLike>
}
