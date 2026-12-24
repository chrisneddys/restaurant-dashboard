"use client"

import { useState, type SyntheticEvent } from "react"
import { Button } from "@/components/counter/ui"
import type { CheckDetail, CheckPhotoView, Pick } from "@/lib/checks/history-view"
import { markPhotoSrc, photoSrc } from "../checks-ui"
import type { Reviewer } from "./use-review"

/** One check's photos, each with the owner's Looks good or Redo. A tap opens it large. */
export function PhotosTab({ d, opened, review, onOpen }: { d: CheckDetail; opened: boolean; review: Reviewer; onOpen: (photoId: string) => void }) {
  const left = d.photos.filter((p) => p.review === null)
  const none = d.photos.length === 0 && d.oldPhotos.length === 0
  return (
    <div>
      {left.length > 1 && (
        <div className="ckh-allgood">
          <span>
            {d.photos.length - left.length} of {d.photos.length} checked
          </span>
          <Button onClick={() => void review.allGood(left.map((p) => p.id))}>All {left.length} look good</Button>
        </div>
      )}
      {none && <p className="ckh-none">{d.photosRemoved ? "The photos were deleted to save space." : opened ? "No photos on this check." : "No photos. Nobody opened this check."}</p>}
      <div className="ckh-photos">
        {d.photos.map((p) => (
          <figure key={p.id} className={p.review === "redo" ? "is-redo" : undefined}>
            <button type="button" className="ckh-shot" aria-label={`Open ${p.task} photo`} onClick={() => onOpen(p.id)}>
              <img src={markPhotoSrc(p.id, "thumb")} alt="" loading="lazy" decoding="async" />
            </button>
            <figcaption>
              <b>{p.task}</b>
              <small>
                {p.at} · {p.by}
              </small>
            </figcaption>
            <Verdict pick={d} p={p} review={review} />
          </figure>
        ))}
        {d.oldPhotos.map((p) => (
          <figure key={p.id}>
            <button type="button" className="ckh-shot" aria-label={`Open ${p.section} photo`} onClick={() => onOpen(p.id)}>
              <img src={photoSrc(p.id, "thumb")} alt="" loading="lazy" decoding="async" />
            </button>
            <figcaption>
              <b>{p.section}</b>
            </figcaption>
          </figure>
        ))}
      </div>
      {d.photosRemoved && (
        <p className="ckh-gone">
          {d.photosRemoved.count === 1 ? "1 photo was" : `${d.photosRemoved.count} photos were`} deleted on {d.photosRemoved.on} to save space. Check photos are kept for the days set on Links &amp; email; the
          ticks and notes stay.
        </p>
      )}
    </div>
  )
}

/** Looks good, or Redo with a word on what to redo. What was said stays under the photo. */
export function Verdict({ pick, p, review }: { pick: Pick; p: Judged; review: Reviewer }) {
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState("")
  if (p.review === "redo") return <p className="ckh-said ckk-bad">Sent back{p.reviewNote ? `: ${p.reviewNote}` : ""}</p>
  const was = { review: p.review, reviewNote: p.reviewNote }
  const send = (e: SyntheticEvent) => {
    e.preventDefault()
    setAsking(false)
    void review.look(pick, p.id, "redo", was, note)
  }
  if (asking) {
    return (
      <form className="ckh-ask ckk-in" onSubmit={send}>
        <input value={note} maxLength={200} autoFocus placeholder="What needs redoing?" aria-label={`What needs redoing on ${p.task}`} onChange={(e) => setNote(e.target.value)} />
        <Button type="submit" variant="primary">
          Send it back
        </Button>
        <Button variant="quiet" onClick={() => setAsking(false)}>
          Cancel
        </Button>
      </form>
    )
  }
  return (
    <div className="ckh-verdict">
      <button type="button" className="is-ok" aria-pressed={p.review === "ok"} disabled={p.review === "ok"} onClick={() => void review.look(pick, p.id, "ok", was)}>
        {p.review === "ok" ? "✓ Looks good" : "Looks good"}
      </button>
      <button type="button" className="is-redo" onClick={() => setAsking(true)}>
        Redo
      </button>
    </div>
  )
}
type Judged = Omit<CheckPhotoView, "itemId" | "by" | "at">
