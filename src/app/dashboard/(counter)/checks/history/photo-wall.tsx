"use client"

import { useState } from "react"
import { Button } from "@/components/counter/ui"
import { dayShort, kindName, monthName, wallRows, type HistoryMonth, type PhotoMonth } from "@/lib/checks/history-view"
import { markPhotoSrc } from "../checks-ui"
import { TryAgain } from "./lists"
import { photosKey } from "./keys"
import type { BigPhoto } from "./photo-viewer"
import { useRemote } from "./remote"

const TOP = 6
/** Nights shown per task before "Show all": one line on a desk, three on a phone. */
const NIGHTS = 6

/** The same task's photo night after night, so a dirty one stands out. */
export function PhotoWall({ m, store, onOpen }: { m: HistoryMonth; store: string | null; onOpen: (p: BigPhoto) => void }) {
  const photos = useRemote<PhotoMonth>(photosKey(m.stores[0].id, m.month))
  const [all, setAll] = useState(false)
  const [nights, setNights] = useState<Record<string, boolean>>({})
  if (photos.failed) return <TryAgain onRetry={photos.retry}>The photos did not load.</TryAgain>
  if (!photos.data) return <WallSkeleton />
  const rows = wallRows(m, photos.data, store)
  if (rows.length === 0) return <p className="ckh-none">No photos in {monthName(m.month)}.</p>
  return (
    <div className="ckh-wall">
      {(all ? rows : rows.slice(0, TOP)).map(({ row, store: name, shots }) => (
        <section key={`${row.storeId}${row.kind}${row.itemId}`} className="ckk-in">
          <h3>
            {row.task}
            <span>
              {name} · {kindName(row.kind)}
            </span>
          </h3>
          <div className="ckh-row">
            {shots.slice(0, nights[row.itemId + row.storeId] ? shots.length : NIGHTS).map(({ day, photo }) =>
              photo === null || photo.gone ? (
                <div key={day} className={photo ? "ckh-no" : "ckh-no is-bad"}>
                  <span>{photo ? "Deleted to save space" : "No photo"}</span>
                  <small>{dayShort(day)}</small>
                </div>
              ) : (
                <button
                  key={day}
                  type="button"
                  className={photo.review === "redo" ? "is-redo" : undefined}
                  aria-label={`${row.task}, ${name}, ${dayShort(day)}`}
                  onClick={() => onOpen({ storeId: row.storeId, store: name, kind: row.kind, itemId: row.itemId, task: row.task, shot: photo })}
                >
                  <img src={markPhotoSrc(photo.id, "thumb")} alt="" loading="lazy" decoding="async" />
                  <small>
                    {dayShort(day)}
                    {photo.review === "redo" ? ", sent back" : photo.review === "ok" ? " ✓" : ""}
                  </small>
                </button>
              ),
            )}
          </div>
          {shots.length > NIGHTS && !nights[row.itemId + row.storeId] && (
            <button type="button" className="ckh-older" onClick={() => setNights({ ...nights, [row.itemId + row.storeId]: true })}>
              Show all {shots.length} nights
            </button>
          )}
        </section>
      ))}
      {!all && rows.length > TOP && (
        <div className="ckh-more">
          <Button onClick={() => setAll(true)}>Show all {rows.length} tasks</Button>
        </div>
      )}
    </div>
  )
}

export function WallSkeleton() {
  return (
    <div className="ckh-wall" aria-busy="true">
      <span className="sr-only">Loading the photos</span>
      {[0, 1].map((r) => (
        <section key={r} aria-hidden>
          <h3>
            <span className="ckh-sk ckh-sk--h" />
          </h3>
          <div className="ckh-row">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} className="ckh-sk ckh-sk--shot" />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}
