"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { MAX_HELP_PHOTOS, ownerHelpPhotoUrl } from "@/lib/checks/help"
import { shrinkPhoto } from "@/lib/checks/shrink-photo"

/**
 * Photos that show how: the owner's reference photos for a task (up to
 * MAX_HELP_PHOTOS). Crew only look at them; they are never proof. Each one is
 * shrunk in the browser and uploaded straight away (the panel's one server
 * call); the stored key joins the task through `onPhotos`, and saves with it.
 */
export function TaskPhotos({ photos, onPhotos }: { photos: string[]; onPhotos: (next: string[]) => void }) {
  const [uploading, setUploading] = useState(0)
  const [error, setError] = useState("")
  // Keys added since the panel opened: only those rise in, not the ones it opened with.
  const [added, setAdded] = useState<ReadonlySet<string>>(() => new Set())
  // Uploads finish one by one after awaits: each adds to the list as it is then.
  const latest = useRef(photos)
  useLayoutEffect(() => {
    latest.current = photos
  })
  const room = MAX_HELP_PHOTOS - photos.length

  const add = async (files: File[]) => {
    setError("")
    const take = files.slice(0, Math.max(0, room))
    if (files.length > take.length) setError(`A task holds up to ${MAX_HELP_PHOTOS} photos.`)
    setUploading((n) => n + take.length)
    for (const file of take) {
      try {
        const body = new FormData()
        body.append("photo", await shrinkPhoto(file), "photo.jpg")
        const res = await fetch("/api/checks/help-photo", { method: "POST", body })
        const out = (await res.json().catch(() => ({}))) as { key?: string; error?: string }
        if (!res.ok || !out.key) setError(out.error ?? "That photo didn't upload. Try again.")
        else {
          const key = out.key
          const next = [...latest.current, key].slice(0, MAX_HELP_PHOTOS)
          latest.current = next
          setAdded((s) => new Set(s).add(key))
          onPhotos(next)
        }
      } catch {
        setError("No connection. Try again.")
      } finally {
        setUploading((n) => n - 1)
      }
    }
  }

  const move = (from: number, to: number) => {
    const p = [...photos]
    p.splice(to, 0, ...p.splice(from, 1))
    onPhotos(p)
  }

  return (
    <div className="ckt-part">
      <b className="ckt-part__title">
        Photos that show how <span className="ckt-mono">{photos.length} of {MAX_HELP_PHOTOS}</span>
      </b>
      <div className="ckt-photos">
        {photos.map((key, i) => (
          <figure key={key} className={`ckt-photo${added.has(key) ? " is-new" : ""}`}>
            <img src={ownerHelpPhotoUrl(key)} alt={`How-to photo ${i + 1}`} loading="lazy" decoding="async" />
            <span className="ckt-photo__n">{i + 1}</span>
            <span className="ckt-photo__tools">
              <button type="button" aria-label={`Move photo ${i + 1} earlier`} disabled={i === 0} onClick={() => move(i, i - 1)}>
                ‹
              </button>
              <button type="button" aria-label={`Move photo ${i + 1} later`} disabled={i === photos.length - 1} onClick={() => move(i, i + 1)}>
                ›
              </button>
              <button type="button" aria-label={`Remove photo ${i + 1}`} onClick={() => onPhotos(photos.filter((k) => k !== key))}>
                ×
              </button>
            </span>
          </figure>
        ))}
        {(room > 0 || uploading > 0) && (
          <label className="ckt-photo ckt-photo--add" aria-disabled={uploading > 0}>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              disabled={uploading > 0}
              className="sr-only"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? [])
                e.target.value = ""
                if (files.length) void add(files)
              }}
            />
            {uploading > 0 ? "Uploading…" : "+ Add"}
          </label>
        )}
      </div>
      <p className="ckt-meta">
        Optional. Crew open these from the task to see how it should look; photo 1 shows first. They are not proof: a Photo required task
        still needs crew to take their own.
      </p>
      {error && (
        <p className="ckt-err" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
