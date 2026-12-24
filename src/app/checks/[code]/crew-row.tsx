import { memo, useState, type ReactNode } from "react"
import type { CrewItem, CrewMarkState } from "@/lib/checks/crew"
import { stepMarkId, tickLinesFor } from "@/lib/checks/help"
import type { Lang, Tx } from "./crew-strings"
import { Avatar, Icon, localText, StepText, type TaskState } from "./crew-bits"

export type RowAction = "tap" | "how" | "more" | "reply"

/** "Turn off the TVs. The remote is under the register." reads as a title and a detail. */
function titleAndDetail(text: string): [string, string] {
  const m = /^(.{8,}?[.!?])\s+(\S[\s\S]*)$/.exec(text)
  return m ? [m[1], m[2]] : [text, ""]
}

/**
 * One task. The big tap target ticks it; the ⋯ holds the note, the photo and
 * the message. Drawn again only when something about this task changes, so a
 * tick in a list of fifty redraws one row.
 */
export const TaskRow = memo(function TaskRow({
  item,
  done,
  waiting,
  mark,
  stuck,
  steps,
  stepsDone,
  open,
  note,
  noteBy,
  thumb,
  pulse,
  t,
  lang,
  act,
  children,
}: {
  item: CrewItem
  done: boolean
  /** This phone's tap has not been answered yet. */
  waiting: boolean
  mark: CrewMarkState | undefined
  /** Taps are waiting for signal. */
  stuck: boolean
  /** How many tickable steps, 0 for an ordinary task. */
  steps: number
  stepsDone: number
  open: boolean
  /** What the owner wrote about this task for this check. */
  note: string | null
  noteBy: string
  /** The photo just taken for it on this phone. */
  thumb: string | undefined
  /** Counts up each time something jumps here, so the ring plays again. */
  pulse: number
  t: Tx
  lang: Lang
  act: (what: RowAction, item: CrewItem) => void
  children?: ReactNode
}) {
  // Pops when it turns done while on screen, whoever ticked it; never on first draw.
  const [was, setWas] = useState(done)
  const [pop, setPop] = useState(false)
  if (was !== done) {
    setWas(done)
    setPop(done)
  }
  const task = localText(item, lang)
  const [title, detail] = titleAndDetail(task)
  const flag = done && !waiting ? mark?.note : null
  // The owner sent a photo back: the untick carries their note.
  const redo = !done && !waiting && mark && !mark.done ? mark.note : null
  // With tickable steps, How keeps only the photos: the steps are on the list.
  const how = !done && item.help && !(item.help.ticks && item.help.photos.length === 0)
  const cls = `crw__row${done ? " dn" : ""}${note ? " nt" : ""}${flag ? " fl" : ""}${pop ? " popped" : ""}`
  return (
    <li className={cls} id={`crw-t-${item.id}`}>
      {pulse > 0 && <i key={pulse} className="crw__pulse" aria-hidden />}
      <div className="r">
        <button type="button" className="m" aria-pressed={done} aria-expanded={steps > 0 && !done ? open : undefined} onClick={() => act("tap", item)}>
          <span className="box">
            {flag ? <Icon name="bang" size={19} /> : done ? <Icon name="tick" size={19} /> : item.photoRequired ? <Icon name="camera" size={19} /> : null}
          </span>
          <span className="tx">
            <span className="h">{title}</span>
            {detail && <small> {detail}</small>}
            {done && waiting && stuck && <span className="s"> {t.savedHere}</span>}
            {done && !waiting && mark && <span className="s good"> {t.stamp(mark.at, mark.by)}</span>}
            {flag && (
              <span className="s warn">
                {" "}
                {t.needsAttention}: {flag}
              </span>
            )}
            {redo && <span className="s bad"> {t.redo(redo)}</span>}
            {!done && steps > 0 && <span className="s"> {t.stepsDone(stepsDone, steps)}</span>}
            {!done && item.photoRequired && !redo && <span className="s"> {t.needsPhoto}</span>}
          </span>
        </button>
        {done && thumb && <img className="crw__thumb" src={thumb} alt="" />}
        {how && (
          <button type="button" className="side" aria-label={t.howFor(task)} onClick={() => act("how", item)}>
            <Icon name="how" size={21} />
            {t.how}
          </button>
        )}
        {!done && (
          <button type="button" className="side" aria-label={t.more(task)} onClick={() => act("more", item)}>
            <Icon name="more" size={21} />
          </button>
        )}
      </div>
      {note && (
        <button type="button" className="crw__note" onClick={() => act("reply", item)}>
          <Avatar name={noteBy} tone="owner" />
          <span>
            {note}
            <small>{t.tapToReply}</small>
          </span>
        </button>
      )}
      {children}
    </li>
  )
})

/** The steps of a task crew tick one by one, grouped by station. */
export function StepList({
  item,
  of,
  stuck,
  t,
  lang,
  onStep,
}: {
  item: CrewItem
  of: (id: string) => TaskState
  stuck: boolean
  t: Tx
  lang: Lang
  onStep: (k: number, text: string) => void
}) {
  const lines = tickLinesFor(item.help!, lang)
  const ready = lines.every((l) => l.k === null || of(stepMarkId(item.id, l.k)).done)
  return (
    <div className="crw__steps" role="group" aria-label={localText(item, lang)}>
      <p className="crw__mut">{ready && item.photoRequired ? t.stepsPhoto : t.stepsHelp}</p>
      {lines.map((l, n) => {
        if (l.k === null) return <b key={`h${n}`}>{l.head}</b>
        const { k } = l
        const s = of(stepMarkId(item.id, k))
        return (
          <button key={k} type="button" className={s.done ? "dn" : ""} aria-pressed={s.done} onClick={() => onStep(k, l.text)}>
            <span className="box">{s.done && <Icon name="tick" size={15} />}</span>
            <span className="tx">
              <StepText text={l.text} />
              {s.done && !s.waiting && s.mark && <span className="s good"> {t.stamp(s.mark.at, s.mark.by)}</span>}
              {s.done && s.waiting && stuck && <span className="s"> {t.savedHere}</span>}
            </span>
          </button>
        )
      })}
    </div>
  )
}
