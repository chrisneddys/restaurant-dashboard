"use client"

import { useState, type ReactNode } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { useRouter } from "next/navigation"
import { PageHead, SubNav, useSurfaceHref } from "@/components/counter"
import { CHECKS_TABS } from "@/lib/counter/nav"
import type { CellStatus } from "@/lib/checks/status"
import type { CellView } from "@/lib/counter/adapters/checks"
import { hasUnsavedEdits, LEAVE_MESSAGE } from "@/components/counter/keep/use-leave-guard"

/**
 * Pieces shared by the five Store checks tabs: the page head with its tabs,
 * the status glyph, the photo lightbox, a store picker and the outcome line
 * an action leaves behind.
 */

export function ChecksHead({ sub, children }: { sub: string; children?: ReactNode }) {
  const href = useSurfaceHref()
  return (
    <PageHead title="Store checks" sub={sub}>
      <SubNav items={CHECKS_TABS.map((t) => ({ ...t, href: href(t.href) }))} label="Store checks" />
      {children}
    </PageHead>
  )
}

const GLYPH: Record<CellStatus, { cls: string; mark: ReactNode; label: string }> = {
  on_time: { cls: "ck-gl--ok", mark: "✓", label: "On time" },
  late: { cls: "ck-gl--late", mark: <span>!</span>, label: "Late" },
  partial: { cls: "ck-gl--part", mark: "−", label: "Some tasks missed" },
  missed: { cls: "ck-gl--miss", mark: "✕", label: "Missed" },
  closed: { cls: "ck-gl--closed", mark: "–", label: "Store closed" },
  open: { cls: "ck-gl--open", mark: "◷", label: "Open" },
  upcoming: { cls: "ck-gl--up", mark: "·", label: "Not open yet" },
  off: { cls: "ck-gl--off", mark: "·", label: "Switched off" },
  before: { cls: "ck-gl--off", mark: "", label: "Before checks began" },
  paused: { cls: "ck-gl--paused", mark: "‖", label: "Paused for training" },
}

export function statusLabel(s: CellStatus): string {
  return GLYPH[s].label
}

export function Glyph({
  status,
  small,
  flagged,
  onClick,
  pressed,
  title,
  size,
  count,
  dim,
}: {
  status: CellStatus
  small?: boolean
  /** Square size in px for the desk History grid; the default is 24. */
  size?: number
  /** Tasks missed, shown inside a missed or partial square instead of its mark. */
  count?: number
  /** Faded by "Only problems". */
  dim?: boolean
  flagged?: boolean
  onClick?: () => void
  pressed?: boolean
  title?: string
}) {
  const g = GLYPH[status]
  const cls = `ck-gl ${g.cls}${small ? " ck-gl--sm" : ""}${flagged ? " ck-gl--flag" : ""}${dim ? " ck-gl--dim" : ""}`
  const mark = count && (status === "partial" || status === "missed") ? count : g.mark
  const style = size ? { width: size, height: size } : undefined
  if (onClick) {
    return (
      <button type="button" className={cls} style={style} onClick={onClick} aria-pressed={pressed} title={title ?? g.label} aria-label={title ?? g.label}>
        {mark}
      </button>
    )
  }
  return (
    <span className={cls} role="img" aria-label={title ?? g.label} title={title ?? g.label}>
      {g.mark}
    </span>
  )
}

export function Legend() {
  return (
    <div className="ck-legend">
      {(["on_time", "late", "partial", "missed", "closed", "paused"] as const).map((s) => (
        <span key={s}>
          <Glyph status={s} small />
          {GLYPH[s].label}
        </span>
      ))}
      <span>
        <Glyph status="on_time" small flagged title="On time, with an item flagged" />
        Red dot: crew flagged an item
      </span>
    </div>
  )
}

export type PhotoRef = { id: string; section: string }

/**
 * `thumb` asks for the 640 px copy saved at upload (30 to 60 KB instead of
 * about 470 KB) and falls back to the full photo when there is none. Use it
 * for tiles and review cards; a photo opened large keeps the full one.
 */
export type PhotoSize = "full" | "thumb"

export function photoSrc(id: string, size: PhotoSize = "full"): string {
  return `/api/checks/photo/${encodeURIComponent(id)}${size === "thumb" ? "?size=thumb" : ""}`
}

/** A photo taken on a task of the shared form, before or after submit. */
export function markPhotoSrc(id: string, size: PhotoSize = "full"): string {
  return `/api/checks/mark-photo/${encodeURIComponent(id)}${size === "thumb" ? "?size=thumb" : ""}`
}

/** Thumbnails that open one photo large. */
export function Thumbs({ photos, caption }: { photos: PhotoRef[]; caption: string }) {
  const [open, setOpen] = useState<PhotoRef | null>(null)
  if (photos.length === 0) return null
  return (
    <>
      <div className="ck-thumbs">
        {photos.map((p) => (
          <button key={p.id} type="button" className="ck-thumb" onClick={() => setOpen(p)} aria-label={`${p.section} photo`}>
            <img src={photoSrc(p.id, "thumb")} alt="" loading="lazy" />
          </button>
        ))}
      </div>
      {open && <Lightbox photo={open} caption={caption} onClose={() => setOpen(null)} />}
    </>
  )
}

/**
 * One photo large. It opens on the small copy the tile just drew (already in
 * the browser's cache, so it shows at once) and swaps to the full photo when
 * that has arrived, instead of an empty box for the second the full one takes.
 */
export function Lightbox({ photo, caption, onClose, src }: { photo: PhotoRef; caption: string; onClose: () => void; src?: string }) {
  const full = src ?? photoSrc(photo.id)
  const small = `${full}${full.includes("?") ? "&" : "?"}size=thumb`
  const [sharp, setSharp] = useState(false)
  return (
    <ModalDialog className="ck-lightbox" aria-label={`${photo.section} photo`} onClose={onClose} onClick={onClose}>
      <figure onClick={(e) => e.stopPropagation()}>
        <img src={sharp ? full : small} alt={`${photo.section} photo, ${caption}`} />
        {!sharp && <img src={full} alt="" hidden onLoad={() => setSharp(true)} />}
        <figcaption>
          <span>
            <b>{photo.section}</b> <span className="ck-meta">· {caption}</span>
          </span>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </figcaption>
      </figure>
    </ModalDialog>
  )
}

/** Store chips that move the page to `?store=<id>`. */
export function StorePicker({
  stores,
  current,
  path,
  allLabel,
  extra,
}: {
  stores: Array<{ id: string; name: string }>
  current: string | null
  path: string
  allLabel?: string
  extra?: string
}) {
  const router = useRouter()
  const target = useSurfaceHref()(path)
  const go = (id: string | null) => {
    // Switching store reloads the page's data; ask first over unsaved edits.
    if (hasUnsavedEdits() && !window.confirm(LEAVE_MESSAGE)) return
    const q = new URLSearchParams(extra ?? "")
    if (id) q.set("store", id)
    else q.delete("store")
    const qs = q.toString()
    router.push(qs ? `${target}?${qs}` : target)
  }
  return (
    <div className="seg" role="group" aria-label="Store">
      {allLabel && (
        <button type="button" aria-pressed={current === null} onClick={() => go(null)}>
          {allLabel}
        </button>
      )}
      {stores.map((s) => (
        <button key={s.id} type="button" aria-pressed={current === s.id} onClick={() => go(s.id)}>
          {s.name}
        </button>
      ))}
    </div>
  )
}

export type Outcome = { ok: boolean; text: string } | null

export function OutcomeLine({ outcome }: { outcome: Outcome }) {
  if (!outcome) return null
  return (
    <span className={`ck-msg ${outcome.ok ? "ck-msg--ok" : "ck-msg--bad"}`} role="status">
      {outcome.text}
    </span>
  )
}
