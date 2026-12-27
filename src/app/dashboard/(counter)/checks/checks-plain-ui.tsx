"use client"

import { useState } from "react"
import { reviewCheckPhoto } from "@/lib/counter/actions/checks"
import type { CellView } from "@/lib/counter/adapters/checks"
import { actMarks, useAct } from "@/components/counter/ui"
import { safely } from "@/lib/counter/safely"
import { Lightbox, markPhotoSrc, OutcomeLine, photoSrc, type Outcome } from "./checks-ui"

/**
 * The parts of Store checks "made plain", shared by the desk and the phone so
 * the two say the same thing in the same words: when the ticks happened, the record task by task, and
 * each photo with the owner's Looks good / Redo.
 */

/** When the ticks happened against the due time and the grace after it. */
export function TickStrip({ cell }: { cell: CellView }) {
  const t = cell.timeline
  if (!t) return null
  return (
    <div className="ck-tl" aria-label={`Ticks from ${t.startLabel} to ${t.endLabel}, due ${t.dueLabel}`}>
      <span className="ck-mono">When tasks were ticked</span>
      <div className="ck-tl__bar">
        <i className="ck-tl__grace" style={{ left: `${t.duePct}%` }} />
        {t.ticks.map((k, i) => (
          <i key={i} className={`ck-tl__tick${k.late ? " late" : ""}`} style={{ left: `${k.pct}%` }} />
        ))}
        <i className="ck-tl__due" style={{ left: `${t.duePct}%` }} />
      </div>
      <div className="ck-tl__labels ck-mono">
        <span>{t.startLabel}</span>
        <span>due {t.dueLabel}</span>
        <span>{t.endLabel}</span>
      </div>
    </div>
  )
}

/** "9 tasks ticked 1:10–1:13 am by Jose M." */
export function BurstNote({ cell }: { cell: CellView }) {
  if (!cell.burst) return null
  return (
    <div className="ck-burst" role="note">
      <b>{cell.burst}.</b>
      <span className="ck-meta"> That many at once usually means they were ticked at the end, not as the work was done.</span>
    </div>
  )
}

/**
 * Said in place of photos the nightly cleanup deleted to save space, so an
 * old check reads "removed" rather than showing broken images.
 */
function PhotosRemoved({ cell }: { cell: CellView }) {
  const r = cell.photosRemoved
  if (!r) return null
  return (
    <p className="ck-meta" style={{ margin: 0 }}>
      {r.count === 1 ? "1 photo was" : `${r.count} photos were`} deleted on {r.on} to save space. Check photos are kept
      for the days set on Links &amp; email; the ticks and notes stay.
    </p>
  )
}

/** Each task's photo, large enough to judge, with Looks good / Redo. */
export function PhotoReview({ cell, caption }: { cell: CellView; caption: string }) {
  const [open, setOpen] = useState<{ id: string; task: string } | null>(null)
  if (cell.markPhotos.length === 0) {
    if (!cell.photosRemoved) return null
    return (
      <div className="ck-prv">
        <span className="ck-mono">Photos · removed</span>
        <PhotosRemoved cell={cell} />
      </div>
    )
  }
  return (
    <div className="ck-prv">
      <span className="ck-mono">Photos · {cell.markPhotos.length}</span>
      <PhotosRemoved cell={cell} />
      <div className="ck-prv__grid">
        {cell.markPhotos.map((p) => (
          <PhotoCard key={p.id} p={p} onOpen={() => setOpen({ id: p.id, task: p.task })} />
        ))}
      </div>
      {open && (
        <Lightbox photo={{ id: open.id, section: open.task }} src={markPhotoSrc(open.id)} caption={caption} onClose={() => setOpen(null)} />
      )}
    </div>
  )
}

function PhotoCard({ p, onOpen, onReviewed }: { p: CellView["markPhotos"][number]; onOpen: () => void; onReviewed?: () => void }) {
  const { act, stateOf, busy } = useAct()
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState("")
  const [outcome, setOutcome] = useState<Outcome>(null)
  const send = (verdict: "ok" | "redo") =>
    act(verdict, async () => {
      const r = await safely(() => reviewCheckPhoto({ markId: p.id, verdict, note: verdict === "redo" ? note : undefined }))
      setOutcome(r.ok ? { ok: true, text: r.message ?? "Saved." } : { ok: false, text: r.error })
      if (r.ok) {
        setAsking(false)
        onReviewed?.()
      }
      return r
    })
  return (
    <figure className={`ck-prv__card${p.review === "redo" ? " is-redo" : ""}`}>
      <button type="button" className="ck-prv__img" onClick={onOpen} aria-label={`Open ${p.task} photo`}>
        <img src={markPhotoSrc(p.id, "thumb")} alt="" loading="lazy" />
      </button>
      <figcaption>
        <b>{p.task}</b>
        <span className="ck-meta">
          {p.by} · {p.at}
        </span>
        {p.review === "ok" && <span className="ck-tone-good">Looks good</span>}
        {p.review === "redo" && <span className="ck-tone-bad">Sent back{p.reviewNote ? `: ${p.reviewNote}` : ""}</span>}
      </figcaption>
      {p.review !== "redo" &&
        (asking ? (
          <div className="ck-prv__ask">
            <input
              className="ck-input"
              value={note}
              maxLength={200}
              placeholder="What needs redoing? (optional)"
              aria-label={`What needs redoing on ${p.task}`}
              onChange={(e) => setNote(e.target.value)}
            />
            <span className="ck-row">
              <button {...actMarks(stateOf("redo"))} type="button" className="btn btn--primary" disabled={busy} onClick={() => send("redo")}>
                Send it back
              </button>
              <button type="button" className="btn btn--quiet" disabled={busy} onClick={() => setAsking(false)}>
                Cancel
              </button>
            </span>
          </div>
        ) : (
          <div className="ck-prv__act">
            <button {...actMarks(stateOf("ok"))} type="button" className="ok" disabled={busy || p.review === "ok"} onClick={() => send("ok")}>
              {p.review === "ok" ? "✓ Looks good" : "Looks good"}
            </button>
            <button type="button" className="redo" disabled={busy} onClick={() => setAsking(true)}>
              Redo
            </button>
          </div>
        ))}
      <OutcomeLine outcome={outcome} />
    </figure>
  )
}

/** Section photos from before per-task photos: only on a check with no log to carry them. */
export function SectionPhotos({ cell, caption }: { cell: CellView; caption: string }) {
  const [open, setOpen] = useState<CellView["photos"][number] | null>(null)
  if (cell.log.length > 0 || cell.photos.length === 0) return null
  return (
    <div className="ck-big">
      {cell.photos.map((p) => (
        <button key={p.id} type="button" onClick={() => setOpen(p)} aria-label={`Open ${p.section} photo`}>
          <img src={photoSrc(p.id, "thumb")} alt="" loading="lazy" />
          <span className="ck-mono">{p.section}</span>
        </button>
      ))}
      {open && <Lightbox photo={open} caption={caption} onClose={() => setOpen(null)} />}
    </div>
  )
}

/**
 * Who did what: tasks that stand to each person, from the record when there
 * is one (a task sent back no longer counts), else from the ticks so far.
 * Someone with nothing standing, like an owner who sent a photo back, is left out.
 */
export function People({ cell }: { cell: CellView }) {
  const counts = new Map<string, number>()
  if (cell.tasks.length > 0) {
    for (const s of cell.tasks) for (const i of s.items) if (i.done && i.by) counts.set(i.by, (counts.get(i.by) ?? 0) + 1)
  } else {
    const latest = new Map<string, { by: string; done: boolean }>()
    for (const l of cell.log) if (l.action === "done" || l.action === "note" || l.action === "undone") latest.set(l.text, { by: l.by, done: l.action !== "undone" })
    for (const v of latest.values()) if (v.done) counts.set(v.by, (counts.get(v.by) ?? 0) + 1)
  }
  const people = cell.people.filter((p) => (counts.get(p) ?? 0) > 0)
  if (people.length === 0) return null
  return (
    <div className="ck-people" aria-label="Who worked on it">
      {people.map((p) => (
        <span key={p}>
          {p} · {taskCount(counts.get(p)!)}
        </span>
      ))}
    </div>
  )
}

function taskCount(n: number): string {
  return `${n} task${n === 1 ? "" : "s"}`
}
