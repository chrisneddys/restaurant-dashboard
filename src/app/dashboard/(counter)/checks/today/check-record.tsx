"use client"

import { useState } from "react"
import { actMarks, useAct } from "@/components/counter/ui"
import { reviewCheckPhotos } from "@/lib/counter/actions/checks"
import { safely } from "@/lib/counter/safely"
import { BurstNote, People, PhotoReview, SectionPhotos, TickStrip } from "../checks-plain-ui"
import { Lightbox, markPhotoSrc, OutcomeLine, type Outcome } from "../checks-ui"
import type { Picked } from "./view"

/** The photos of one check, each with the owner's Looks good or Redo. */
export function CheckPhotos({ picked }: { picked: Picked }) {
  const { cell, name, label } = picked
  const caption = `${name} · ${label} · ${cell.day}`
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  const left = cell.markPhotos.filter((p) => p.review === null)
  if (cell.markPhotos.length === 0 && cell.photos.length === 0 && !cell.photosRemoved) {
    return (
      <div className="cks-record">
        <p className="cks-empty">{cell.live ? "No photos yet. They show here as crew take them." : "No photos were taken on this check."}</p>
      </div>
    )
  }
  return (
    <div className="cks-record cks-photos">
      {left.length > 1 && (
        <div className="ck-spread">
          <span className="ck-meta">{left.length} photos to look at</span>
          <button
            {...actMarks(stateOf("all"))}
            type="button"
            className="btn"
            disabled={busy}
            onClick={() =>
              act("all", async () => {
                const r = await safely(() => reviewCheckPhotos({ markIds: left.map((p) => p.id), verdict: "ok" }))
                setOutcome(r.ok ? null : { ok: false, text: r.error })
                return r
              })
            }
          >
            All {left.length} look good
          </button>
        </div>
      )}
      <OutcomeLine outcome={outcome} />
      <PhotoReview cell={cell} caption={caption} />
      <SectionPhotos cell={cell} caption={caption} />
    </div>
  )
}

/** Every tick, untick and note in the order it happened, against the due time. */
export function CheckActivity({ picked }: { picked: Picked }) {
  const { cell, name, label } = picked
  const [open, setOpen] = useState<{ id: string; section: string } | null>(null)
  return (
    <div className="cks-record">
      <BurstNote cell={cell} />
      <TickStrip cell={cell} />
      <People cell={cell} />
      {cell.log.length === 0 ? (
        <p className="cks-empty">{cell.live ? "Nobody has ticked anything yet." : "Nothing was ticked."}</p>
      ) : (
        <ul className="cks-log" aria-label="Every tick, with its time">
          {cell.log.map((l) => (
            <li key={l.id} data-action={l.action}>
              <time>{l.at}</time>
              <span>
                {l.action === "undone" ? `Unticked: ${l.text}` : l.text}
                {l.note && <small className="cks-task__note">Note: {l.note}</small>}
                {l.photoGone && <small>Photo deleted to save space</small>}
              </span>
              {l.photo && (
                <button type="button" className="cks-thumb" onClick={() => setOpen({ id: l.id, section: l.text })} aria-label={`Open ${l.text} photo`}>
                  <img src={markPhotoSrc(l.id, "thumb")} alt="" loading="lazy" width={44} height={44} />
                </button>
              )}
              <small>{l.by}</small>
            </li>
          ))}
        </ul>
      )}
      {cell.log.length === 0 &&
        cell.flags.map((f) => (
          <p key={f.item} className="ck-meta">
            <b className="ck-tone-warn">Flagged</b> {f.item}: “{f.note}”
          </p>
        ))}
      {open && <Lightbox photo={open} src={markPhotoSrc(open.id)} caption={`${name} · ${label}`} onClose={() => setOpen(null)} />}
    </div>
  )
}
