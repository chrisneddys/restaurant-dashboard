"use client"

import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { Button } from "@/components/counter/ui"
import { dayShort, kindName, monthOf, type PhotoMonth, type PhotoRow } from "@/lib/checks/history-view"
import type { CheckKindName } from "@/lib/checks/time"
import { markPhotoSrc, photoSrc } from "../checks-ui"
import { Icon } from "../kit"
import { photosKey } from "./keys"
import { Verdict } from "./photos-tab"
import { useRemote } from "./remote"
import type { Reviewer } from "./use-review"

type Shot = PhotoRow["shots"][number]
export type BigPhoto = {
  storeId: string
  store: string
  kind: CheckKindName
  /** "" for a whole-section photo from before each task had its own: it stands alone. */
  itemId: string
  task: string
  shot: Shot
}

/**
 * One photo large, with the same task's photo from the nights either side:
 * step through them, or slide between two. Looks good and Redo work here too.
 */
export function PhotoViewer({ account, open, review, bar, onClose }: { account: string; open: BigPhoto; review: Reviewer; bar: ReactNode; onClose: () => void }) {
  const [id, setId] = useState(open.shot.id)
  const [compare, setCompare] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const alone = open.itemId === ""
  const month = useRemote<PhotoMonth>(alone ? null : photosKey(account, monthOf(open.shot.day)))
  // Newest first, only the ones still kept.
  const row = month.data?.rows.find((r) => r.storeId === open.storeId && r.kind === open.kind && r.itemId === open.itemId)
  const shots = row?.shots.filter((s) => !s.gone) ?? []
  const at = shots.findIndex((s) => s.id === id)
  const shot = at >= 0 ? shots[at] : open.shot
  const older = at >= 0 ? shots[at + 1] : undefined
  const newer = at > 0 ? shots[at - 1] : undefined
  const src = alone ? photoSrc : markPhotoSrc
  const go = (s: Shot | undefined) => s && setId(s.id)
  const onKey = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return
    if (e.key === "ArrowLeft") go(older)
    if (e.key === "ArrowRight") go(newer)
  }
  const two = compare && older !== undefined
  return (
    <ModalDialog className="ckh-big" aria-label={`${open.task} photo`} onClose={onClose} onClick={onClose} onKeyDown={onKey}>
      <div className="ckh-big__card" onClick={(e) => e.stopPropagation()}>
        <header>
          <div>
            <b>{open.task}</b>
            <small>
              {open.store} · {kindName(open.kind)}, {dayShort(shot.day)}
              {shot.at ? `, ${shot.at}` : ""}
              {shot.by ? ` by ${shot.by}` : ""}
            </small>
          </div>
          <button type="button" className="ckh-ic" aria-label="Close photo" onClick={onClose}>
            <Icon name="x" />
          </button>
        </header>
        <div className="ckh-cmp" ref={box} style={{ "--cut": "50%" } as CSSProperties}>
          <Picture key={shot.id} small={src(shot.id, "thumb")} full={src(shot.id)} alt={`${open.task}, ${dayShort(shot.day)}`} />
          {two && (
            <>
              <div className="ckh-cmp__old">
                <Picture key={older.id} small={src(older.id, "thumb")} full={src(older.id)} alt={`${open.task}, ${dayShort(older.day)}`} />
              </div>
              <i aria-hidden />
              <span className="is-l">{dayShort(older.day)}</span>
              <span className="is-r">{dayShort(shot.day)}</span>
              <input type="range" min={0} max={100} defaultValue={50} aria-label="Slide between the two days" onChange={(e) => box.current?.style.setProperty("--cut", `${e.target.value}%`)} />
            </>
          )}
        </div>
        <footer>
          {!alone && (
            <div className="ckh-big__nav">
              <button type="button" className="ckh-ic is-line" aria-label="The time before" disabled={!older} onClick={() => go(older)}>
                <Icon name="left" />
              </button>
              <button type="button" className="ckh-ic is-line" aria-label="The time after" disabled={!newer} onClick={() => go(newer)}>
                <Icon name="right" />
              </button>
              <Button aria-pressed={two} disabled={!older} onClick={() => setCompare(!compare)}>
                {two ? "One photo" : "Compare days"}
              </Button>
            </div>
          )}
          {!alone && <Verdict key={shot.id} pick={{ storeId: open.storeId, day: shot.day, kind: open.kind }} p={{ id: shot.id, task: open.task, review: shot.review, reviewNote: shot.reviewNote }} review={review} />}
          {month.failed && (
            <p className="ckh-hint">
              The other nights did not load. <Button variant="quiet" onClick={month.retry}>Try again</Button>
            </p>
          )}
        </footer>
        {bar}
      </div>
    </ModalDialog>
  )
}

/** The small copy at once (the tile already has it), the sharp one over it when it lands. */
function Picture({ small, full, alt }: { small: string; full: string; alt: string }) {
  const [sharp, setSharp] = useState(false)
  return (
    <div className="ckh-pic ckk-in">
      <img src={small} alt={alt} />
      <img src={full} alt="" className={sharp ? "is-in" : undefined} onLoad={() => setSharp(true)} />
    </div>
  )
}
