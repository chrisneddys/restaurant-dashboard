"use client"

import { reviewCheckPhoto, reviewCheckPhotos } from "@/lib/counter/actions/checks"
import { monthOf, type CheckDetail, type PhotoMonth, type Pick } from "@/lib/checks/history-view"
import { checkKey, monthKey } from "./keys"
import { patchKept, refresh } from "./remote"

type Look = { review: "ok" | "redo" | null; reviewNote: string | null }

/** Shows a verdict on every kept copy of these photos. */
function show(ids: ReadonlySet<string>, look: Look) {
  patchKept<CheckDetail>("check?", (d) => (d.photos.some((p) => ids.has(p.id)) ? { ...d, photos: d.photos.map((p) => (ids.has(p.id) ? { ...p, ...look } : p)) } : d))
  patchKept<PhotoMonth>("photos?", (d) =>
    d.rows.some((r) => r.shots.some((s) => ids.has(s.id)))
      ? { ...d, rows: d.rows.map((r) => (r.shots.some((s) => ids.has(s.id)) ? { ...r, shots: r.shots.map((s) => (ids.has(s.id) ? { ...s, ...look } : s)) } : r)) }
      : d,
  )
}

export type Reviewer = {
  look: (pick: Pick, photoId: string, verdict: "ok" | "redo", was: Look, note?: string) => Promise<boolean>
  allGood: (photoIds: string[]) => Promise<boolean>
}

/**
 * The owner's Looks good and Redo. The verdict shows at the tap and is put
 * back, with a plain line, when it does not save. A redo makes the task not
 * done, so that check and its month are read again.
 */
export function useReview(account: string, say: (text: string) => void, fail: (text: string) => void): Reviewer {
  return {
    async look(pick, photoId, verdict, was, note) {
      const ids = new Set([photoId])
      show(ids, { review: verdict, reviewNote: verdict === "redo" ? (note?.trim() ?? null) || null : null })
      const r = await reviewCheckPhoto({ markId: photoId, verdict, note }).catch(() => ({ ok: false as const, error: "That did not save. Try again." }))
      if (!r.ok) {
        show(ids, was)
        fail(r.error)
        return false
      }
      say(verdict === "ok" ? "Marked as looking good." : "Sent back to the crew.")
      if (verdict === "redo") void Promise.all([refresh(checkKey(account, pick)), refresh(monthKey(account, monthOf(pick.day)))])
      return true
    },
    async allGood(photoIds) {
      const ids = new Set(photoIds)
      show(ids, { review: "ok", reviewNote: null })
      const r = await reviewCheckPhotos({ markIds: photoIds, verdict: "ok" }).catch(() => ({ ok: false as const, error: "That did not save. Try again." }))
      if (!r.ok) {
        show(ids, { review: null, reviewNote: null })
        fail(r.error)
        return false
      }
      say(`${photoIds.length} marked as looking good.`)
      return true
    },
  }
}
