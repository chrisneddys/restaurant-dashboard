"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { Drawer, DrawerBackdrop, DrawerContent, DrawerTitle } from "@ui-sdk/react/drawer"
import type { CrewMarkState } from "@/lib/checks/crew"
import type { Lang, Tx } from "./crew-strings"
import { Avatar, Icon, LangToggle } from "./crew-bits"
import { toJpeg } from "./jpeg"

/**
 * The crew page's small sheets (the ⋯ menu, the camera, a done task or step,
 * a note, the page menu) as ui-sdk Drawers, the same slide-up sheet as the how-to: crew can
 * drag one down to close it, and every pop-up on the page moves the same way.
 *
 * Its own module so the page loads it with next/dynamic: the drawer stays out
 * of the checklist's first load (the route sits near its bundle budget), and
 * the page fetches this chunk as soon as it is up, so a sheet still opens in
 * a back room with no signal.
 *
 * The page mounts a sheet while it has something to show and unmounts it in
 * `onClosed`, after the slide-out. A button that ends the sheet calls `close`,
 * optionally with what to do once it is gone. Opening the camera is done
 * straight away: the page holds the live camera sheet back until this one
 * has slid away, and the old file input (only for a browser with no camera
 * API) opens only inside the tap itself.
 */
function CrewDrawer({
  label,
  title,
  onClosed,
  dismissible = true,
  camera = false,
  children,
}: {
  label: string
  /** Shown as the sheet's heading when given. */
  title?: ReactNode
  onClosed: () => void
  /** False while a photo uploads: drag, Escape and a tap outside do nothing. */
  dismissible?: boolean
  /** Fills the screen on a dark ground, for the camera and the photo it took. */
  camera?: boolean
  children: (close: (then?: () => void) => void) => ReactNode
}) {
  const [open, setOpen] = useState(true)
  /** What to do once the sheet has slid away, set by the button that closed it. */
  const [after, setAfter] = useState<(() => void) | undefined>(undefined)
  const close = (then?: () => void) => {
    setAfter(() => then)
    setOpen(false)
  }
  return (
    <Drawer
      open={open}
      onOpenChange={(next) => setOpen(next)}
      dismissible={dismissible}
      onOpenChangeComplete={(next) => {
        if (next) return
        after?.()
        onClosed()
      }}
    >
      <DrawerBackdrop className="crw__dim" />
      <DrawerContent className={`crw__sheet${camera ? " cam" : ""}`} aria-label={label}>
        {!camera && <div className="crw__grip" aria-hidden />}
        <div className="crw__sheetbody">
          {title !== undefined && <DrawerTitle>{title}</DrawerTitle>}
          {children(close)}
        </div>
      </DrawerContent>
    </Drawer>
  )
}

/** The ⋯ on a task not done yet: take its photo, finish it with a note, or write to the owner about it. */
export function TaskMenu({
  t,
  title,
  photo,
  onNote,
  onPhoto,
  onTell,
  onClosed,
}: {
  t: Tx
  title: string
  photo: boolean
  /** Runs once the menu has slid away, so the note sheet rises on its own. */
  onNote: () => void
  onPhoto: () => void
  /** Opens the conversation with this task attached. */
  onTell: () => void
  onClosed: () => void
}) {
  return (
    <CrewDrawer label={title} title={title} onClosed={onClosed}>
      {(close) => (
        <div className="crw__menu">
          {photo && (
            <button
              type="button"
              onClick={() => {
                onPhoto()
                close()
              }}
            >
              <Icon name="camera" /> {t.takePhoto}
            </button>
          )}
          <button type="button" onClick={() => close(onNote)}>
            <Icon name="bang" />
            <span>
              {t.doneWithNote}
              <small>{t.doneWithNoteHelp}</small>
            </span>
          </button>
          <button type="button" onClick={() => close(onTell)}>
            <Icon name="message" />
            <span>
              {t.tellOwner}
              <small>{t.tellOwnerHelp}</small>
            </span>
          </button>
        </div>
      )}
    </CrewDrawer>
  )
}

/** Who is on this check, the language, the other crew pages, and signing out. */
export function PageMenu({
  t,
  lang,
  setLang,
  hi,
  lines,
  code,
  onSignOut,
  onClosed,
}: {
  t: Tx
  lang: Lang
  setLang: (l: Lang) => void
  hi: string
  lines: string
  code: string
  onSignOut: () => void
  onClosed: () => void
}) {
  const base = `/checks/${encodeURIComponent(code)}`
  return (
    <CrewDrawer label={t.menu} title={t.hi(hi)} onClosed={onClosed}>
      {(close) => (
        <>
          {lines && <p className="crw__mut">{lines}</p>}
          <div className="crw__menu">
            <div>
              <span>{t.language}</span>
              <LangToggle lang={lang} setLang={setLang} />
            </div>
            {/* In a new tab: this one is signed in. */}
            <a href={`${base}/how`} target="_blank" rel="noreferrer">
              <Icon name="how" /> {t.howPage}
            </a>
            <a href={`${base}/inventory`} target="_blank" rel="noreferrer">
              <Icon name="done" /> {t.countPage}
            </a>
          </div>
          <button type="button" className="crw__btn q" onClick={() => close(onSignOut)}>
            {t.notYou}
          </button>
        </>
      )}
    </CrewDrawer>
  )
}

/** The photo just taken, before it is used. */
export function PhotoSheet({
  t,
  title,
  use,
  url,
  onUse,
  onRetake,
  onClosed,
}: {
  t: Tx
  title: string
  /** What the yellow button says: mark the task done, or put it on a message. */
  use: string
  url: string
  /** Kept on the phone first, so the sheet never waits for the upload. */
  onUse: () => void
  /** Opens the camera again for the same task. */
  onRetake: () => void
  onClosed: () => void
}) {
  return (
    <CrewDrawer camera label={t.photoTitle} title={t.photoTitle} onClosed={onClosed}>
      {(close) => (
        <>
          <img className="crw__view" src={url} alt={title} />
          <div className="crw__camacts">
            <button
              type="button"
              className="b"
              onClick={() => {
                onRetake()
                close()
              }}
            >
              {t.retake}
            </button>
            <button
              type="button"
              className="crw__btn"
              onClick={() => {
                onUse()
                close()
              }}
            >
              {use}
            </button>
          </div>
        </>
      )}
    </CrewDrawer>
  )
}

/**
 * A done task, or a ticked step: who did it, and undo as a second, deliberate
 * tap, so nobody clears a coworker's tick by accident.
 */
export function DoneSheet({
  t,
  title,
  mark,
  mine,
  thumb,
  onUndo,
  onPhoto,
  onClosed,
}: {
  t: Tx
  title: string
  mark: CrewMarkState
  mine: boolean
  /** The photo, when it was taken on this phone just now. */
  thumb?: string
  onUndo: () => void
  /** A photo task finished with a note: the photo can still be added. */
  onPhoto?: () => void
  onClosed: () => void
}) {
  return (
    <CrewDrawer label={title} title={title} onClosed={onClosed}>
      {(close) => (
        <>
          <div className="crw__did">
            <Avatar name={mark.by} tone={mine ? "me" : "crew"} />
            <span>
              <b>{mine ? t.youDidThis : t.didThis(mark.by)}</b>
              <small>{mark.at}</small>
            </span>
          </div>
          {thumb && <img className="crw__shot" src={thumb} alt={t.photo} />}
          {mark.note && (
            <p className="crw__mut">
              {t.needsAttention}: {mark.note}
            </p>
          )}
          <button type="button" className="crw__btn" onClick={() => close()}>
            {t.keepDone}
          </button>
          {onPhoto && (
            <button
              type="button"
              className="crw__btn q"
              onClick={() => {
                onPhoto()
                close()
              }}
            >
              <Icon name="camera" /> {t.addPhoto}
            </button>
          )}
          <button
            type="button"
            className="crw__btn q"
            onClick={() => {
              onUndo()
              close()
            }}
          >
            {mine ? t.undoMine : t.undoTheirs(mark.by)}
          </button>
        </>
      )}
    </CrewDrawer>
  )
}

export function FlagSheet({ t, onSave, onClosed }: { t: Tx; onSave: (note: string) => void; onClosed: () => void }) {
  const [why, setWhy] = useState("")
  const [words, setWords] = useState("")
  const note = [why, words.trim()].filter(Boolean).join(": ")
  return (
    <CrewDrawer label={t.flagTitle} title={t.flagTitle} onClosed={onClosed}>
      {(close) => (
        <>
          <p className="crw__mut">{t.flagHelp}</p>
          <div className="crw__quick">
            {t.flagChips.map((c) => (
              <button key={c} type="button" aria-pressed={why === c} onClick={() => setWhy(why === c ? "" : c)}>
                {c}
              </button>
            ))}
          </div>
          <textarea
            className="crw__field"
            rows={2}
            value={words}
            maxLength={160}
            placeholder={t.flagWords}
            aria-label={t.flagWords}
            onChange={(e) => setWords(e.target.value)}
          />
          <button
            type="button"
            className="crw__btn"
            disabled={!note}
            onClick={() => {
              onSave(note)
              close()
            }}
          >
            {t.saveFlag}
          </button>
        </>
      )}
    </CrewDrawer>
  )
}

/**
 * A live view of the back camera with a shutter button, so a task photo is
 * always taken now: there is no camera roll or file to pick from. Blocked or
 * missing camera says so with Try again, and never falls back to a picker.
 * The camera stops as soon as the shot is taken or the sheet closes.
 */
export function CameraSheet({
  t,
  title,
  onShot,
  onClosed,
}: {
  t: Tx
  title: string
  /** Runs once the sheet has slid away, with the photo just taken. */
  onShot: (blob: Blob) => void
  onClosed: () => void
}) {
  const video = useRef<HTMLVideoElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const [state, setState] = useState<"starting" | "live" | "blocked" | "none">("starting")
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState(false)

  const stop = () => {
    stream.current?.getTracks().forEach((tr) => tr.stop())
    stream.current = null
  }

  useEffect(() => {
    let stopped = false
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1440 } },
      })
      .then((s) => {
        if (stopped) {
          s.getTracks().forEach((tr) => tr.stop())
          return
        }
        stream.current = s
        const v = video.current
        if (v) {
          v.srcObject = s
          void v.play().catch(() => {})
        }
        setState("live")
      })
      .catch((err: unknown) => {
        if (stopped) return
        const name = err instanceof DOMException ? err.name : ""
        setState(name === "NotFoundError" || name === "OverconstrainedError" ? "none" : "blocked")
      })
    return () => {
      stopped = true
      stream.current?.getTracks().forEach((tr) => tr.stop())
      stream.current = null
    }
  }, [attempt])

  const message =
    state === "starting" ? t.cameraStarting : state === "blocked" ? t.cameraBlocked : state === "none" ? t.cameraNone : ""

  return (
    <CrewDrawer camera label={t.cameraTitle} title={title} onClosed={onClosed} dismissible={!busy}>
      {(close) => (
        <>
          <div className="crw__view">
            <video ref={video} playsInline muted autoPlay />
            {message && (
              <p role="alert">
                {state !== "starting" && <Icon name="camera" size={44} />}
                {message}
              </p>
            )}
          </div>
          <div className="crw__camacts">
            <button
              type="button"
              className="b"
              disabled={busy}
              onClick={() => {
                stop()
                close()
              }}
            >
              {t.cancel}
            </button>
            {state === "blocked" || state === "none" ? (
              <button
                type="button"
                className="crw__btn"
                onClick={() => {
                  setState("starting")
                  setAttempt((n) => n + 1)
                }}
              >
                {t.tryAgain}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="shut"
                  aria-label={t.shutter}
                  disabled={state !== "live" || busy}
                  onClick={async () => {
                    const v = video.current
                    if (!v || !v.videoWidth) return
                    setBusy(true)
                    const blob = await toJpeg(v, v.videoWidth, v.videoHeight)
                    setBusy(false)
                    if (!blob) return
                    stop()
                    close(() => onShot(blob))
                  }}
                />
                <span className="b" />
              </>
            )}
          </div>
        </>
      )}
    </CrewDrawer>
  )
}
