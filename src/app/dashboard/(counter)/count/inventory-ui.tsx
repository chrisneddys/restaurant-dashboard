"use client"

import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import Link from "next/link"
import { usePathname, useSearchParams } from "next/navigation"
import { ModalDialog, PAGE_TITLE_ID, PhoneSheet, StoreBar, useOnPhone, usePageChrome, useSurfaceHref, type StoreBarProps } from "@/components/counter"
import { ingredientPhoto } from "@/lib/counter/ingredient-photos"
import type { PlainStore } from "@/lib/counter/adapters/inventory-plain"

/**
 * The pieces Inventory's home and its screens share, desk and phone: the
 * screen frame (title, back arrow, the store bar or the store picks), an
 * item's photo and the sheet (a drawer on a phone, a dialog on the desk, per
 * CLAUDE.md "ui-sdk"). States in words are the shared `Status`.
 */

/** The picked store's id from `?store=`, or null for all of them. */
export function useStore(): string | null {
  return useSearchParams().get("store")
}

/** Links inside the section: the right surface, and the picked store carried along. */
export function useInv() {
  const surface = useSurfaceHref()
  const store = useStore()
  return (deskPath: string, query: Record<string, string | null | undefined> = {}) => {
    const q = new URLSearchParams()
    const s = "store" in query ? query.store : store
    if (s) q.set("store", s)
    for (const [k, v] of Object.entries(query)) if (k !== "store" && v) q.set(k, v)
    const qs = q.toString()
    return surface(qs ? `${deskPath}?${qs}` : deskPath)
  }
}

export const HOME = "/dashboard/count"

type ScreenSays = { meta?: string; figures?: StoreBarProps["figures"] }
const ScreenSaysContext = createContext<((says: ScreenSays) => void) | null>(null)

/**
 * What a screen's head and store bar say once its figures are in: the caption
 * at the right of the title, and the figure under each store. Rendered by the
 * block that holds the figures, so the head itself is on screen from the
 * first paint, before them and if they fail.
 */
export function ScreenSays({ meta, figures }: ScreenSays) {
  const say = useContext(ScreenSaysContext)
  const key = JSON.stringify({ meta, figures })
  useEffect(() => {
    say?.(JSON.parse(key) as ScreenSays)
  }, [say, key])
  return null
}

const ANIMATED = ".ih-rise, .ih-days__bar i, .ip-bar i, article.ip-store"

/**
 * Blocks rise and bars and rings grow once in a visit, the first time a
 * screen's figures arrive, and never again: not on a reload, not on back.
 * The motion is off until this turns it on (`data-fresh`), and it turns it
 * on only for a screen not yet seen in this tab, and only when no figure is
 * on screen yet, so nothing already drawn starts over.
 */
function useFresh() {
  const ref = useRef<HTMLDivElement>(null)
  const pathname = usePathname() ?? ""
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const key = `inventory-seen:${pathname}`
    try {
      if (window.sessionStorage.getItem(key)) return
    } catch {
      return
    }
    if (!el.querySelector(ANIMATED)) el.setAttribute("data-fresh", "")
    // Seen once its figures have been on screen: marked on the way out (a
    // step to another screen, a reload), so the route's loading outline,
    // which is this same frame with no figures, does not use the visit up.
    const seen = () => {
      try {
        if (el.querySelector(ANIMATED)) window.sessionStorage.setItem(key, "1")
      } catch {
        // No storage: the motion plays again next time, which is the lesser fault.
      }
    }
    window.addEventListener("pagehide", seen)
    return () => {
      window.removeEventListener("pagehide", seen)
      seen()
    }
  }, [pathname])
  return ref
}

export function Screen({
  title,
  leaf,
  back = true,
  meta,
  drop,
  storeBar = true,
  aside,
  children,
}: {
  title: string
  /** The page's name in the desk's breadcrumb. */
  leaf: string
  /** A back arrow to Inventory. Off on the home screen itself. */
  back?: boolean
  /** The small caption at the right of the head, until `ScreenSays` gives one: a date, a span. */
  meta?: string
  /** The store bar under the head. Off on a screen that picks its store some other way (`aside`). */
  storeBar?: boolean
  /** Beside the title on the desk, on its own line under it on a phone: the home's and a store's store picks. */
  aside?: ReactNode
  children: ReactNode
} & Pick<StoreBarProps, "drop">) {
  usePageChrome({ leaf })
  const phone = useOnPhone()
  const to = useInv()
  const [says, setSays] = useState<ScreenSays>({})
  const root = useFresh()
  const caption = says.meta ?? meta
  const bar = storeBar ? <StoreBar figures={says.figures} drop={drop} /> : null
  return (
    <div className="ih" ref={root}>
      <header className={back ? "ih-top ih-top--sub" : "ih-top"}>
        {back ? (
          <Link className="ih-back" href={to(HOME)} aria-label="Back to Inventory">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M15 6l-6 6 6 6" />
            </svg>
          </Link>
        ) : null}
        <h2 id={PAGE_TITLE_ID} className="ih-title">{title}</h2>
        {phone ? null : bar}
        {caption ? <span className="ih-top__meta ih-cap" suppressHydrationWarning>{caption}</span> : null}
        {aside ? <div className="ih-top__aside">{aside}</div> : null}
      </header>
      <ScreenSaysContext.Provider value={setSays}>{children}</ScreenSaysContext.Provider>
      {phone ? bar : null}
    </div>
  )
}

/** A block that fades and rises as it arrives, `i` places after the first. */
export function Rise({ i = 0, className, children }: { i?: number; className?: string; children: ReactNode }) {
  return (
    <div className={className ? `ih-rise ${className}` : "ih-rise"} style={{ "--i": i } as CSSProperties}>
      {children}
    </div>
  )
}

/** A store's own colour as a small square beside its name: the one place a store colour shows. */
export function StoreSquare({ accent }: { accent: string }) {
  return <i className="ih-sq" style={{ "--c": accent } as CSSProperties} aria-hidden="true" />
}

/**
 * All and each store, as one segmented control (the store bar's look, the
 * wireframe the owner approved 2026-12-18). Not `StoreBar` itself: that one
 * moves `?store=` on the page it is on without asking the server, and a
 * store's screen is its own address (`/count/store/<id>`), so picking here is
 * a link to that address and All is the home. `current` null lights All.
 * `stores` null holds the control's place while the list loads.
 */
export function StorePicks({ stores, current }: { stores: ReadonlyArray<PlainStore> | null; current: string | null }) {
  const to = useInv()
  const tab = useSearchParams().get("tab")
  const keep = tab && tab !== "adds" ? tab : null
  if (stores && stores.length < 2) return null
  return (
    <nav className="ih-seg" aria-label="Pick a store">
      <Link href={to(HOME, { store: null })} aria-current={current === null ? "page" : undefined}>All</Link>
      {stores === null
        ? [0, 1, 2].map((i) => <span key={i} className="ih-seg__hold" aria-hidden="true" />)
        : stores.map((s) => (
            <Link key={s.id} href={to(`${HOME}/store/${s.id}`, { store: null, tab: keep })} aria-current={s.id === current ? "page" : undefined}>
              <StoreSquare accent={s.accent} />
              {s.name}
            </Link>
          ))}
    </nav>
  )
}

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

const ICONS = {
  text: <path d="M4 5h16v11H9l-5 4z" />,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  warn: <><path d="M12 4l9 16H3z" /><path d="M12 10v4M12 17v.5" /></>,
  tick: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  list: <><rect x="8" y="8" width="12" height="12" rx="2" /><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" /><path d="M11 12h6M11 15h6" /></>,
} as const

export function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  )
}

/**
 * A sheet over the screen: on a phone the shell's bottom drawer (dragged down
 * to close), on the desk a dialog. Closed, it renders nothing on the desk and
 * the phone drawer stays unloaded until its first open.
 */
export function Sheet({
  open,
  onClose,
  title,
  lead,
  sub,
  aside,
  display = false,
  children,
}: {
  open: boolean
  onClose: () => void
  title: string
  /** At the right of the title's row (Log waste's store picker). */
  aside?: ReactNode
  /** The title in the display face. */
  display?: boolean
  /** A picture beside the title; with it or `sub`, the title is the sheet's large heading and focus starts on the sheet itself. */
  lead?: ReactNode
  /** A line under the title. */
  sub?: ReactNode
  children: ReactNode
}) {
  const phone = useOnPhone()
  const id = useId()
  const panel = useRef<HTMLDivElement>(null)
  // A sheet opened by a tap draws its bars in; one that is open when the page loads (a reload, a shared link) is just there.
  const [atLoad, setAtLoad] = useState(open)
  if (!open && atLoad) setAtLoad(false)
  const fresh = atLoad ? undefined : ""
  const headed = lead !== undefined || sub !== undefined || aside !== undefined
  // The desk dialog: focus the panel, not its first button, so no ring shows until the keyboard is used.
  // The dialog's own layout effect (a child's) has already opened it when this runs.
  useLayoutEffect(() => {
    if (open && headed && !phone) panel.current?.focus()
  }, [open, headed, phone])
  if (phone) {
    return (
      <PhoneSheet open={open} onClose={onClose} title={title} id={id} lead={lead} sub={sub} aside={aside} display={display} initialFocus={headed ? "content" : undefined}>
        <div className="ih-sheet" data-fresh={fresh}>{children}</div>
      </PhoneSheet>
    )
  }
  if (!open) return null
  return (
    <ModalDialog className="ih-dialog" aria-labelledby={id} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="ih-dialog__panel ih-sheet" data-fresh={fresh} ref={panel} tabIndex={-1}>
        {headed ? (
          <div className="ih-sheet__top">
            {lead}
            <div className="ih-sheet__toptext">
              <h3 id={id} className={display ? "ih-xl" : "ih-lg"}>{title}</h3>
              {sub}
            </div>
            {aside ? <div className="ih-sheet__aside">{aside}</div> : null}
          </div>
        ) : (
          <h3 id={id} className="ih-lg">{title}</h3>
        )}
        {children}
      </div>
    </ModalDialog>
  )
}

/** Grey bars the size of a figure and the line under it, while they load. */
export function FigureSkeleton() {
  return (
    <>
      <span className="ih-sk ih-sk--fig" />
      <span className="ih-sk ih-sk--sub" />
    </>
  )
}
