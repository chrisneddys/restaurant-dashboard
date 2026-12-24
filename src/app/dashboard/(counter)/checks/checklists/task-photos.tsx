"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { MAX_HELP_PHOTOS, ownerHelpPhotoUrl } from "@/lib/checks/help"
import { shrinkPhoto } from "@/lib/checks/shrink-photo"
import { Icon } from "../kit"

/**
 * Photos that show how: the owner's reference photos for a task (up to
 * MAX_HELP_PHOTOS). Crew only look at them; they are never proof. Each one is
 * shrunk in the browser and uploaded straight away (the panel's one server
 * call); the stored key joins the task through `onPhotos`, and saves with it.
 */
export function TaskPhotos({ photos, onPhotos, say }: { photos: string[]; onPhotos: (next: string[]) => void; say: (text: string, undo?: () => void) => void }) {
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

  const remove = (key: string, at: number) => {
    onPhotos(photos.filter((k) => k !== key))
    say("Photo removed", () => {
      const now = latest.current
      if (!now.includes(key)) onPhotos([...now.slice(0, at), key, ...now.slice(at)].slice(0, MAX_HELP_PHOTOS))
    })
  }

  return (
    <div className="cle-photos">
      <b>How-to photos</b>
      <p className="cle-meta">Crew open these to see how it should look. They are not proof: a photo task still needs crew to take their own.</p>
      <div className="cle-pics">
        {photos.map((key, i) => (
          <figure key={key} className={`cle-pic${added.has(key) ? " ckk-in" : ""}`}>
            {/* The owner's own upload behind a signed-in route, already shrunk. */}
            <img src={ownerHelpPhotoUrl(key)} alt={`How-to photo ${i + 1}`} loading="lazy" decoding="async" />
            <figcaption>
              {i > 0 && (
                <button type="button" aria-label={`Move photo ${i + 1} earlier`} onClick={() => move(i, i - 1)}>
                  <Icon name="left" size={18} />
                </button>
              )}
              {i < photos.length - 1 && (
                <button type="button" aria-label={`Move photo ${i + 1} later`} onClick={() => move(i, i + 1)}>
                  <Icon name="right" size={18} />
                </button>
              )}
              <button type="button" aria-label={`Remove photo ${i + 1}`} onClick={() => remove(key, i)}>
                <Icon name="x" size={18} />
              </button>
            </figcaption>
          </figure>
        ))}
        {(room > 0 || uploading > 0) && (
          <label className="cle-pic cle-pic--add" aria-disabled={uploading > 0}>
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
            <Icon name="cam" size={24} />
            {uploading > 0 ? "Uploading" : "Add a photo"}
          </label>
        )}
      </div>
      {error && (
        <p className="cle-bad" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
