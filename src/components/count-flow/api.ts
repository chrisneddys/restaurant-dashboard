import type { CrewCountView } from "@/lib/checks/count-view"

export type CountSaveResult =
  | { ok: true; countId: string }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean }
export type CountFinishResult =
  | { ok: true }
  | { ok: false; error: string; closed?: boolean; weekDone?: boolean; signedOut?: boolean }

/** The three calls the count needs. `null` from `refresh` means "couldn't reach the server". */
export type CountApi = {
  save: (input: { countId: string | null; countItemId: string; values: number[] }) => Promise<CountSaveResult>
  finish: (countId: string) => Promise<CountFinishResult>
  refresh: () => Promise<CrewCountView | "signed-out" | null>
}
