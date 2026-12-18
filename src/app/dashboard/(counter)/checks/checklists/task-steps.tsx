"use client"

import { memo, useLayoutEffect, useRef, useState, type ClipboardEvent, type Dispatch, type KeyboardEvent } from "react"
import { Grip } from "@/components/counter/ui/grip"
import { useDragReorder } from "@/components/counter/motion/use-drag-reorder"
import { useReducedMotion } from "@/components/counter/motion/use-reduced-motion"
import { alignSpanish, parsePastedList, stepCounts, type StepRow } from "@/lib/checks/step-editor"
import type { Field, StepsAction, StepsState } from "./task-steps-model"
import { GrowText, tempsIn } from "./task-ui"

/**
 * The steps, one row each: a grip to drag it (or arrow keys on the grip), the
 * words, and a remove. Groups are rows too, drawn as headings; a step dragged
 * past a heading lands in that group. Enter starts the next step (splitting
 * at the caret), Backspace on an empty step removes it.
 *
 * Each row only re-renders when its own words, place or language change, so
 * typing in one step never redraws the others.
 */
export function StepsEditor({
  state,
  dispatch,
  ticks,
  onPaste,
}: {
  state: StepsState
  dispatch: Dispatch<StepsAction>
  /** Crew tick each step (Break into steps); off, these are how-to steps crew read. */
  ticks: boolean
  onPaste: () => void
}) {
  const [lang, setLang] = useState<Field>("en")
  const host = useRef<HTMLDivElement>(null)
  const { rows, esRaw, focus, moved } = state
  const counts = stepCounts(rows)

  // Focus follows an add or a remove, to the row it names.
  useLayoutEffect(() => {
    if (!focus) return
    const el = host.current?.querySelector<HTMLTextAreaElement>(`[data-row="${focus.id}"] textarea[data-field="${focus.field}"]`)
    if (!el) return
    el.focus()
    const at = focus.at === "end" ? el.value.length : 0
    el.setSelectionRange(at, at)
  }, [focus])

  let stepNo = 0
  let groupNo = 0
  const names = rows.map((r) => (r.kind === "group" ? `Group ${++groupNo}` : `Step ${++stepNo}`))
  const mismatch = esRaw !== null
  const canAlign = mismatch && alignSpanish(rows, esRaw) !== null

  return (
    <div className="ckt-steps" ref={host}>
      <div className="ckt-steps__head">
        <b>{ticks ? "Steps" : "How-to steps"}</b>
        <span className="ckt-mono">
          {counts.steps} {counts.steps === 1 ? "step" : "steps"}
          {counts.groups > 0 ? ` · ${counts.groups} ${counts.groups === 1 ? "group" : "groups"}` : ""}
        </span>
        <span className="ckt-seg" role="group" aria-label="Language to edit">
          <button type="button" aria-pressed={lang === "en"} onClick={() => setLang("en")}>
            EN
          </button>
          <button type="button" aria-pressed={lang === "es"} onClick={() => setLang("es")}>
            ES{!mismatch && counts.noSpanish > 0 && counts.steps + counts.groups > 0 ? ` · ${counts.noSpanish} to do` : ""}
          </button>
        </span>
      </div>
      {!ticks && rows.length > 0 && (
        <p className="ckt-meta">Crew read these from the task. Turn on Break into steps to have them tick each one.</p>
      )}

      {mismatch && (
        <div className="ckt-warn" role="status">
          <b>Spanish steps don&apos;t match, fix them here.</b>
          <span>
            Crew reading Spanish see the English list until the Spanish has one line for each English line, with headings in the same
            places.
          </span>
          {lang === "es" ? (
            <>
              <label className="ckt-label">
                <span>Spanish, one line per English line. Start a heading with #.</span>
                <GrowText value={esRaw} onChange={(e) => dispatch({ type: "esRaw", value: e.target.value })} className="ckt-grow--raw" />
              </label>
              {canAlign && (
                <button type="button" className="ckt-link" onClick={() => dispatch({ type: "align" })}>
                  Match them up by order
                </button>
              )}
            </>
          ) : (
            <button type="button" className="ckt-link" onClick={() => setLang("es")}>
              Fix the Spanish
            </button>
          )}
        </div>
      )}

      {!(mismatch && lang === "es") && rows.length > 0 && (
        <div className="ckt-rows" role="list" aria-label={ticks ? "Steps" : "How-to steps"}>
          {rows.map((r, i) => (
            <StepRowView
              key={r.id}
              row={r}
              index={i}
              name={names[i]}
              lang={lang}
              settled={moved === r.id}
              dispatch={dispatch}
            />
          ))}
        </div>
      )}

      <div className="ckt-steps__add">
        <button type="button" className="ckt-btn" onClick={() => dispatch({ type: "addStep" })}>
          + Add step
        </button>
        <button type="button" className="ckt-btn" onClick={() => dispatch({ type: "addGroup" })}>
          + Add a group
        </button>
        <button type="button" className="ckt-btn" onClick={onPaste}>
          Paste a list
        </button>
      </div>
    </div>
  )
}

const LEAVE_MS = 160

const StepRowView = memo(function StepRowView({
  row,
  index,
  name,
  lang,
  settled,
  dispatch,
}: {
  row: StepRow
  index: number
  /** "Step 3", "Group 2": what a screen reader calls this row. */
  name: string
  lang: Field
  settled: boolean
  dispatch: Dispatch<StepsAction>
}) {
  const { grip } = useDragReorder()
  const reduced = useReducedMotion()
  const [leaving, setLeaving] = useState(false)
  const group = row.kind === "group"
  const value = row[lang]
  const temps = group ? [] : tempsIn(row.en)

  const remove = () => {
    if (reduced) return dispatch({ type: "remove", id: row.id, field: lang })
    setLeaving(true)
    window.setTimeout(() => dispatch({ type: "remove", id: row.id, field: lang }), LEAVE_MS)
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter confirms an IME word; only a plain Enter starts a new step.
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault()
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      dispatch({ type: "enter", id: row.id, field: lang, caret: e.currentTarget.selectionStart ?? value.length })
    } else if (e.key === "Backspace" && row.en === "" && row.es === "") {
      e.preventDefault()
      dispatch({ type: "backspace", id: row.id, field: lang })
    }
  }

  // Several lines pasted into a step become several steps.
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const text = e.clipboardData.getData("text")
    if (lang !== "en" || !/\n/.test(text.trim())) return
    e.preventDefault()
    dispatch({ type: "pasteAt", id: row.id, rows: parsePastedList(text) })
  }

  const cls = `ckt-row${group ? " ckt-row--group" : ""}${row.id.startsWith("n") ? " is-new" : ""}${settled ? " is-settled" : ""}${leaving ? " is-leaving" : ""}`
  return (
    <div className={cls} role="listitem" data-reorder-row="" data-row={row.id}>
      <Grip label={name.toLowerCase()} {...grip(index, (from, to) => dispatch({ type: "move", from, to }))} />
      {!group && <span className="ckt-row__box" aria-hidden />}
      <span className="ckt-row__words">
        {lang === "es" && <span className="ckt-row__en">{row.en || "No English yet"}</span>}
        <GrowText
          value={value}
          data-field={lang}
          aria-label={`${name}${lang === "es" ? " in Spanish" : ""}`}
          placeholder={lang === "es" ? "Shows English until filled in" : group ? "Group name, like Main grill" : "What to do"}
          onChange={(e) => dispatch({ type: "edit", id: row.id, field: lang, value: e.target.value })}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        {temps.length > 0 && (
          <span className="ckt-row__temps" title="Crew see temperatures in a yellow tag">
            {temps.map((t, n) => (
              <b key={n} className="ckt-temp">
                {t}
              </b>
            ))}
          </span>
        )}
      </span>
      {group && (
        <button type="button" className="ckt-row__add" aria-label={`Add a step to ${row.en || name.toLowerCase()}`} onClick={() => dispatch({ type: "addStep", group: row.id })}>
          + Step
        </button>
      )}
      <button type="button" className="ckt-x" aria-label={`Remove ${name.toLowerCase()}`} onClick={remove}>
        ×
      </button>
    </div>
  )
})
