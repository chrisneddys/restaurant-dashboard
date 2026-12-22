"use client"

import { useState } from "react"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"

/**
 * The item's picture (DESIGN.md "Pictures and motion that explain" 1): the
 * photo uploaded for the ingredient (`hasPhoto`, served from storage by its
 * id), then the studio shot the app ships for it, then a tile with its first
 * letter, never a blank. Decorative: the name always sits beside it. An upload
 * the storage cannot serve falls back to the shipped shot or the letter.
 */
export function Photo(props: { rawName: string | null | undefined; name: string; ingredientId?: string; hasPhoto?: boolean; lg?: boolean }) {
  // Keyed by the ingredient, so one item's failed upload is never carried to the next row.
  return <PhotoImage key={props.ingredientId ?? ""} {...props} />
}

function PhotoImage({
  rawName, name, ingredientId, hasPhoto = false, lg = false,
}: { rawName: string | null | undefined; name: string; ingredientId?: string; hasPhoto?: boolean; lg?: boolean }) {
  const [uploadFailed, setUploadFailed] = useState(false)
  const uploaded = hasPhoto && ingredientId && !uploadFailed ? `/api/canonical-ingredients/${encodeURIComponent(ingredientId)}/photo` : null
  const src = uploaded ?? (ingredientPhoto(rawName ?? name) ?? ingredientPhoto(name))?.thumb ?? null
  const cls = lg ? "ih-img ih-img--lg" : "ih-img"
  if (!src) return <span className={cls} aria-hidden="true">{name.charAt(0).toUpperCase()}</span>
  const px = lg ? 48 : 40
  return (
    <img
      key={src}
      className={cls}
      src={src}
      alt=""
      width={px}
      height={px}
      loading="lazy"
      decoding="async"
      onError={uploaded ? () => setUploadFailed(true) : undefined}
    />
  )
}
