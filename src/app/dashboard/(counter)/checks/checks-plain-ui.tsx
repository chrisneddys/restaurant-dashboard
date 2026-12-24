"use client"

import { useEffect, useState, type ReactNode, useEffectEvent } from "react"
import { useSurfaceHref } from "@/components/counter"
import { IntentLink } from "@/components/counter/shell/intent-link"
import { checkTaskHref } from "@/lib/counter/links"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { reviewCheckPhoto, reviewCheckPhotos } from "@/lib/counter/actions/checks"
import type { CellView } from "@/lib/counter/adapters/checks"
import { actMarks, Answer, BigNumber, useAct, type Vs } from "@/components/counter/ui"
import { Glyph, Lightbox, markPhotoSrc, OutcomeLine, photoSrc, type Outcome } from "./checks-ui"

/**
 * The parts of Store checks "made plain", shared by the desk and the phone so
 * the two say the same thing in the same words: the sentence and big figure
 * a page opens with, when the ticks happened, the record task by task, and
 * each photo with the owner's Looks good / Redo.
 */

/**
 * One sentence, then the figure that answers it, then the change. Drawn with
 * the shared `Answer` and `BigNumber`, so it reads like P&L and Invoices.
 */
export function PlainHead({
  sentence,
  figure,
  figureLabel,
  delta,
  deltaLabel,
}: {
  sentence: string
  figure: string | null
  figureLabel: string
  delta: number | null
  deltaLabel: string
}) {
  const vs: Vs | undefined =
    delta === null
      ? undefined
      : delta === 0
        ? { change: "", tone: "flat", against: `Same as ${deltaLabel.replace(/^vs /, "")}` }
        : { change: `${delta > 0 ? "▲" : "▼"} ${Math.abs(delta)} pts`, tone: delta > 0 ? "up" : "down", against: deltaLabel }
  return (
    <div className="ck-plain">
      <Answer>{sentence}</Answer>
      {/* No figure, no figure row: a lone "—" under a sentence that already
          says nothing was due repeats it as a glyph (design review 2026-11-11). */}
      {figure === null ? null : <BigNumber label={figureLabel} value={figure} vs={vs} />}
    </div>
  )
}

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

/** The record task by task, a fold per section with its count; missed tasks first in each. */
function RecordSections({ cell, open }: { cell: CellView; open?: boolean }) {
  if (cell.tasks.length === 0) return null
  return (
    <div className="ck-rec">
      {cell.tasks.map((s) => {
        const done = s.items.filter((i) => i.done).length
        return (
          <details key={s.section} className="ck-rec__sec" open={open}>
            <summary>
              <span>{s.section}</span>
              <span className={done === s.items.length ? "ck-meta" : "ck-tone-bad"}>
                {done} of {s.items.length}
              </span>
            </summary>
            <ul>
              {s.items.map((i) => (
                <li key={i.item} className={i.done ? "" : "miss"}>
                  <span className="g" aria-hidden>
                    {i.done ? (i.late ? "!" : "✓") : "✕"}
                  </span>
                  <span>
                    {i.item}
                    {i.note && <span className="ck-tone-warn"> · {i.note}</span>}
                    <span className="ck-meta">
                      {i.done ? ` · ${i.by ?? "crew"}${i.at ? ` · ${i.at}` : ""}${i.late ? " · late" : ""}${i.photo ? " · photo" : ""}` : " · missed"}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )
      })}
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
      const r = await reviewCheckPhoto({ markId: p.id, verdict, note: verdict === "redo" ? note : undefined })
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

const DAY_FMT: Intl.DateTimeFormatOptions = { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }

/**
 * One check on one day: status, who took part, and the full log, every tick,
 * untick and note with its time and person, then the submit. Today and
 * History both open it. `wide` is the desk History layout: a header that says
 * how it went in a sentence, then three columns (what wasn't done, the photos
 * one at a time, when it happened) so nothing scrolls inside a narrow box.
 */
export function CheckDetail({
  storeId,
  store,
  label,
  cell,
  wide,
  actions,
}: {
  storeId: string
  store: string
  label: string
  cell: CellView
  wide?: boolean
  actions?: ReactNode
}) {
  const href = useSurfaceHref()
  const [open, setOpen] = useState<{ id: string; section: string } | null>(null)
  const caption = `${store} · ${label} · ${cell.day}`
  const hasLog = cell.log.length > 0
  const hasRecord = cell.tasks.length > 0

  const missed = cell.missed.length > 0 && (
    <div className="ck-missed" aria-label="Tasks nobody ticked">
      <b>
        {cell.missed.length === cell.total ? `Nothing was ticked · all ${cell.total} missed` : `Missed · ${cell.missed.length}`}
      </b>
      {cell.missed.length < cell.total && (
        <ul>
          {cell.missed.map((m) => (
            <li key={`${m.section}:${m.item}`}>
              <IntentLink className="lk-name" href={href(checkTaskHref({ storeId, kind: cell.kind, item: m.item, day: cell.day }))}>
                {m.item}
              </IntentLink>{" "}
              <span className="ck-meta">· {m.section}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
  const log = hasLog && (
    <details className="ck-logfold" open={wide || !hasRecord}>
      <summary className="ck-mono">Every tick, untick and note · {cell.log.length}</summary>
      <div className="ck-log" aria-label="Every tick, with its time">
        {cell.log.map((l) => (
          <div key={l.id}>
            <time>{l.at}</time>
            <span className={l.action === "undone" ? "undone" : l.action === "submitted" || l.action === "closed" ? "sent" : ""}>
              {l.action === "undone" ? `Unticked: ${l.text}` : l.text}
              {l.note ? <span className="ck-tone-warn"> · {l.note}</span> : null}
              {l.by ? <span className="who"> · {l.by}</span> : null}
            </span>
            {l.photo ? (
              <button type="button" style={{ padding: 0, border: 0, background: "none", cursor: "zoom-in" }} onClick={() => setOpen({ id: l.id, section: l.text })} aria-label={`Open ${l.text} photo`}>
                <img src={markPhotoSrc(l.id, "thumb")} alt="" loading="lazy" />
              </button>
            ) : l.photoGone ? (
              <span className="ck-meta" title="Deleted to save space">
                photo removed
              </span>
            ) : (
              <span />
            )}
          </div>
        ))}
      </div>
    </details>
  )
  const sectionPhotos = !hasLog && cell.photos.length > 0 && <SectionPhotos cell={cell} caption={caption} />
  const flags = cell.flags.length > 0 && !hasLog && (
    <ul style={{ margin: 0, paddingLeft: 16, display: "grid", gap: 4 }}>
      {cell.flags.map((f) => (
        <li key={f.item} className="ck-meta">
          <b className="ck-tone-warn">Flagged</b> {f.item}: “{f.note}”
        </li>
      ))}
    </ul>
  )
  const quiet = !hasLog && cell.live && <span className="ck-meta">Nobody has ticked anything yet.</span>
  const lightbox = open && (
    <Lightbox
      photo={{ id: open.id, section: open.section }}
      src={markPhotoSrc(open.id)}
      caption={caption}
      onClose={() => setOpen(null)}
    />
  )
  const day = new Date(`${cell.day}T12:00:00Z`).toLocaleDateString("en-US", wide ? DAY_FMT_LONG : DAY_FMT)

  if (wide) {
    const hasPhotos = cell.markPhotos.length > 0 || Boolean(sectionPhotos) || Boolean(cell.photosRemoved)
    return (
      <article className="ck-wide" aria-label={`${store} ${label} ${day}`}>
        <header className="ck-wide__head">
          <div className="ck-wide__title">
            <div className="ck-mono">
              {store} · {label}
            </div>
            <h3>{day}</h3>
            <p className="ck-wide__say">
              <Glyph status={cell.status} flagged={cell.flags.length > 0} small />
              <span>{wideSentence(cell)}</span>
            </p>
          </div>
          {actions}
        </header>
        <div className={`ck-wide__cols${hasPhotos ? "" : " no-photos"}`}>
          <section className="ck-wide__col" aria-label="What wasn't done">
            <span className="ck-mono">{cell.missed.length > 0 ? "What wasn't done" : "Tasks"}</span>
            {missed}
            <RecordSections cell={cell} />
            <People cell={cell} />
            {flags}
            {quiet}
            {!missed && !hasRecord && !flags && !quiet && <span className="ck-meta">No task list was saved for this check.</span>}
          </section>
          {hasPhotos && (
            <section className="ck-wide__col" aria-label="Photos">
              {cell.markPhotos.length > 0 ? (
                <>
                  <PhotoViewer cell={cell} caption={caption} />
                  <PhotosRemoved cell={cell} />
                </>
              ) : (
                <>
                  <span className="ck-mono">Photos · {cell.photos.length > 0 ? cell.photos.length : "removed"}</span>
                  {sectionPhotos}
                  <PhotosRemoved cell={cell} />
                </>
              )}
            </section>
          )}
          <section className="ck-wide__col" aria-label="When it happened">
            <span className="ck-mono">When it happened</span>
            <BurstNote cell={cell} />
            <TickStrip cell={cell} />
            {log || <span className="ck-meta">Nothing was ticked.</span>}
          </section>
        </div>
        {lightbox}
      </article>
    )
  }

  return (
    <div className="ck-drawer">
      <div>
        <div className="ck-mono">
          {store} · {label}
        </div>
        <h3>{day}</h3>
      </div>
      <div className="ck-st">
        <Glyph status={cell.status} flagged={cell.flags.length > 0} />
        {cell.label}
      </div>
      <dl className="ck-kv">
        {cell.submittedAt && cell.autoClosed && (<><dt>Closed</dt><dd>{cell.submittedAt} · closed itself</dd></>)}
        {cell.submittedAt && !cell.autoClosed && (<><dt>Submitted</dt><dd>{cell.submittedAt}{cell.by ? ` by ${cell.by}` : ""}</dd></>)}
        {cell.total > 0 && (<><dt>Tasks</dt><dd>{cell.done} of {cell.total} done</dd></>)}
        {!cell.submittedAt && (<><dt>Closes</dt><dd>{cell.dueLabel}</dd></>)}
        {cell.meta && !cell.submittedAt && (<><dt>Now</dt><dd>{cell.meta}</dd></>)}
      </dl>
      {missed}
      <BurstNote cell={cell} />
      <TickStrip cell={cell} />
      <PhotoReview cell={cell} caption={caption} />
      <RecordSections cell={cell} />
      <People cell={cell} />
      {log || sectionPhotos}
      {flags}
      {quiet}
      {lightbox}
    </div>
  )
}

const DAY_FMT_LONG: Intl.DateTimeFormatOptions = { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" }

/** "18 of 21 done, 3 missed. Closed itself at 2:30 AM." Said from the cell, never from a guess. */
function wideSentence(cell: CellView): string {
  const parts: string[] = []
  if (cell.total > 0) {
    parts.push(
      cell.missed.length > 0
        ? `${cell.done} of ${cell.total} done, ${cell.missed.length} missed.`
        : `All ${cell.total} done${cell.problem ? ", late" : ""}.`,
    )
  } else {
    parts.push(`${cell.label}.`)
  }
  if (cell.submittedAt) parts.push(cell.autoClosed ? `Closed itself at ${cell.submittedAt}.` : `Submitted ${cell.submittedAt}${cell.by ? ` by ${cell.by}` : ""}.`)
  else if (cell.live) parts.push(`Closes ${cell.dueLabel}.`)
  return parts.join(" ")
}

/**
 * The photos one at a time: one large enough to judge, a strip of the rest
 * under it, Looks good / Redo moving on to the next, ← → between them, and
 * "All the rest look good" for a clean night. The column stays one height
 * whether a check has three photos or fifteen.
 */
function PhotoViewer({ cell, caption }: { cell: CellView; caption: string }) {
  const photos = cell.markPhotos
  const [at, setAt] = useState(() => Math.max(0, photos.findIndex((p) => p.review === null)))
  const [open, setOpen] = useState(false)
  const { act, stateOf, busy } = useAct()
  const [outcome, setOutcome] = useState<Outcome>(null)
  const i = Math.min(at, photos.length - 1)
  const p = photos[i]
  const go = (n: number) => setAt((n + photos.length) % photos.length)
  const checked = photos.filter((x) => x.review !== null).length
  const rest = photos.filter((x) => x.review === null && x.id !== p?.id)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (open || (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable))) return
      if (e.key === "ArrowRight") setAt((n) => (n + 1) % photos.length)
      if (e.key === "ArrowLeft") setAt((n) => (n - 1 + photos.length) % photos.length)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open, photos.length])

  if (!p) return null
  const allRest = () =>
    act("all", async () => {
      // One save and one render for the lot, not one per photo.
      const todo = photos.filter((x) => x.review === null)
      const r = await reviewCheckPhotos({ markIds: todo.map((x) => x.id), verdict: "ok" })
      setOutcome(r.ok ? { ok: true, text: r.message ?? `${todo.length} marked as looking good.` } : { ok: false, text: r.error })
      return r
    })

  return (
    <div className="ck-pv">
      <div className="ck-spread">
        <span className="ck-mono">Photos · {photos.length}</span>
        <span className="ck-meta">
          {checked} of {photos.length} checked
        </span>
      </div>
      <PhotoCard key={p.id} p={p} onOpen={() => setOpen(true)} onReviewed={() => go(i + 1)} />
      {photos.length > 1 && (
        <>
          <div className="ck-pv__nav">
            <button type="button" className="btn btn--quiet" onClick={() => go(i - 1)} aria-label="Previous photo">
              ‹
            </button>
            <span className="ck-meta">
              {i + 1} of {photos.length}
            </span>
            <button type="button" className="btn btn--quiet" onClick={() => go(i + 1)} aria-label="Next photo">
              ›
            </button>
          </div>
          <div className="ck-pv__film" role="list" aria-label="All photos">
            {photos.map((x, j) => (
              <button
                key={x.id}
                type="button"
                role="listitem"
                className={`ck-pv__thumb${x.review ? ` is-${x.review}` : ""}`}
                aria-current={j === i}
                aria-label={`${x.task}${x.review === "ok" ? ", looks good" : x.review === "redo" ? ", sent back" : ""}`}
                onClick={() => setAt(j)}
              >
                <img src={markPhotoSrc(x.id, "thumb")} alt="" loading="lazy" />
              </button>
            ))}
          </div>
        </>
      )}
      {rest.length > 0 && (
        <button {...actMarks(stateOf("all"))} type="button" className="btn btn--quiet" disabled={busy} onClick={allRest}>
          {p.review === null ? `All ${rest.length + 1} left look good` : `All ${rest.length} left look good`}
        </button>
      )}
      <OutcomeLine outcome={outcome} />
      {open && <Lightbox photo={{ id: p.id, section: p.task }} src={markPhotoSrc(p.id)} caption={caption} onClose={() => setOpen(false)} />}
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

/**
 * One check, full screen on a phone, with Back at the top. The page under it
 * stops scrolling while it is open, and the phone's back gesture closes it
 * instead of leaving the page.
 */
export function PhoneView({ title, onBack, children }: { title: string; onBack: () => void; children: ReactNode }) {
  // onBack changes identity on every render; an effect event reads the latest
  // one without reopening the view.
  const back = useEffectEvent(onBack)
  // A native modal <dialog> (ModalDialog) keeps the page behind inert and
  // still, so <body> is no longer locked. Escape asks it to close, which goes
  // through history like the Back button does.
  useEffect(() => {
    // A history entry of its own, so the system back closes the view.
    window.history.pushState({ ckView: true }, "")
    const onPop = () => back()
    window.addEventListener("popstate", onPop)
    return () => window.removeEventListener("popstate", onPop)
    // Opened once per view.
  }, [])
  return (
    <ModalDialog className="ckp-view" aria-label={title} onClose={() => window.history.back()}>
      <div className="ckp-view__bar">
        <button type="button" className="ckp-back" onClick={() => window.history.back()}>
          ‹ Back
        </button>
        <span className="ck-mono">{title}</span>
      </div>
      <div className="ckp-view__body">{children}</div>
    </ModalDialog>
  )
}
