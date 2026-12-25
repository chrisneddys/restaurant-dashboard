"use client"

import { memo, useLayoutEffect, useRef, useState, type ClipboardEvent, type Dispatch, type KeyboardEvent } from "react"
import { Grip } from "@/components/counter/ui/grip"
import { Tabs } from "@/components/counter/ui/tabs"
import { Icon } from "../kit"
import { useDragList, useGlide } from "./motion"
import { alignSpanish, parsePastedList, stepCounts, type StepRow } from "@/lib/checks/step-editor"
import type { Field, StepsAction, StepsState } from "./task-steps-model"
import { GrowText, tempsIn } from "./task-ui"

/**
 * The steps, one row each: a grip to drag it (or arrow keys on the grip), the
 * words, and a remove. Groups are rows too, drawn as headings; a step dragged
 * past a heading lands in that group. Enter starts the next step (splitting
 * at the caret), Backspace on an empty step removes it.
 *
 * Removing one says so with Undo.
 *
 * Each row only re-renders when its own words, place or language change, so
 * typing in one step never redraws the others.
 */
export function StepsEditor({
  state,
  dispatch,
  ticks,
  onPaste,
  onRemoved,
}: {
  state: StepsState
  dispatch: Dispatch<StepsAction>
  /** Crew tick each step (Break into steps); off, these are how-to steps crew read. */
  ticks: boolean
  onPaste: () => void
  /** A step or group just went: say so, with its Undo. */
  onRemoved: (row: StepRow, at: number) => void
}) {
  const [lang, setLang] = useState<Field>("en")
  const host = useRef<HTMLDivElement>(null)
  const { rows, esRaw, focus } = state
  useGlide(host, "data-g")
  const counts = stepCounts(rows)

  // Focus follows an add or a remove, to the row it names.
  useLayoutEffect(() => {
    if (!focus) return
    const el = host.current?.querySelector<HTMLTextAreaElement>(`[data-row="${focus.id}"] textarea[data-field="${focus.field}"]`)
    if (!el) return
    el.focus({ preventScroll: true })
    el.scrollIntoView?.({ block: "nearest" })
    const at = focus.at === "end" ? el.value.length : 0
    el.setSelectionRange(at, at)
  }, [focus])

  let stepNo = 0
  let groupNo = 0
  const names = rows.map((r) => (r.kind === "group" ? `Group ${++groupNo}` : `Step ${++stepNo}`))
  const mismatch = esRaw !== null
  const canAlign = mismatch && alignSpanish(rows, esRaw) !== null

  return (
    <div className="cle-steps" ref={host}>
      <div className="cle-steps__head">
        <b>
          {counts.steps} {ticks ? (counts.steps === 1 ? "step" : "steps") : counts.steps === 1 ? "how-to step" : "how-to steps"}
          {counts.groups > 0 ? ` in ${counts.groups} ${counts.groups === 1 ? "group" : "groups"}` : ""}
        </b>
        <Tabs
          label="Language of the steps"
          active={lang}
          onSelect={(k) => setLang(k as Field)}
          items={[
            { key: "en", label: "English" },
            { key: "es", label: !mismatch && counts.noSpanish > 0 && counts.steps + counts.groups > 0 ? `Spanish, ${counts.noSpanish} to add` : "Spanish" },
          ]}
        />
      </div>
      {!ticks && rows.length > 0 && (
        <p className="cle-meta">Crew read these from the task. Turn on Break into steps to have them tick each one.</p>
      )}

      {mismatch && (
        <div className="cle-warn" role="status">
          <b>Spanish steps don&apos;t match, fix them here.</b>
          <span>
            Crew reading Spanish see the English list until the Spanish has one line for each English line, with headings in the same
            places.
          </span>
          {lang === "es" ? (
            <>
              <label className="cle-f">
                <span>Spanish, one line per English line. Start a heading with #.</span>
                <GrowText value={esRaw} onChange={(e) => dispatch({ type: "esRaw", value: e.target.value })} className="cle-grow--raw" />
              </label>
              {canAlign && (
                <button type="button" className="cle-link" onClick={() => dispatch({ type: "align" })}>
                  Match them up by order
                </button>
              )}
            </>
          ) : (
            <button type="button" className="cle-link" onClick={() => setLang("es")}>
              Fix the Spanish
            </button>
          )}
        </div>
      )}

      {!(mismatch && lang === "es") && rows.length > 0 && (
        <div className="cle-ul" role="list" aria-label={ticks ? "Steps" : "How-to steps"}>
          {rows.map((r, i) => (
            <StepRowView
              key={r.id}
              row={r}
              index={i}
              name={names[i]}
              lang={lang}
              dispatch={dispatch}
              onRemoved={onRemoved}
            />
          ))}
        </div>
      )}

      <div className="cle-rowb">
        <button type="button" className="cle-link" onClick={() => dispatch({ type: "addStep" })}>
          <Icon name="plus" size={18} /> Add a step
        </button>
        <button type="button" className="cle-link" onClick={() => dispatch({ type: "addGroup" })}>
          Add a group
        </button>
        <button type="button" className="cle-link" onClick={onPaste}>
          Paste a list
        </button>
      </div>
    </div>
  )
}

const StepRowView = memo(function StepRowView({
  row,
  index,
  name,
  lang,
  dispatch,
  onRemoved,
}: {
  row: StepRow
  index: number
  /** "Step 3", "Group 2": what a screen reader calls this row. */
  name: string
  lang: Field
  dispatch: Dispatch<StepsAction>
  onRemoved: (row: StepRow, at: number) => void
}) {
  const { grip } = useDragList()
  const group = row.kind === "group"
  const value = row[lang]
  const temps = group ? [] : tempsIn(row.en)

  const remove = () => {
    dispatch({ type: "remove", id: row.id, field: lang })
    if (row.en.trim() || row.es.trim()) onRemoved(row, index)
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

  return (
    <div className={`cle-s${group ? " cle-s--group" : ""}${row.id.startsWith("n") ? " ckk-in" : ""}`} role="listitem" data-reorder-row="" data-row={row.id} data-g={row.id}>
      <Grip label={name.toLowerCase()} {...grip(index, (from, to) => dispatch({ type: "move", from, to }))} />
      <span className="cle-s__words">
        {lang === "es" && <span className="cle-s__en">{row.en || "No English yet"}</span>}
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
          <span className="cle-s__temps" title="Crew see temperatures in a yellow tag">
            {temps.map((t, n) => (
              <b key={n} className="cle-temp">
                {t}
              </b>
            ))}
          </span>
        )}
      </span>
      {group && (
        <button type="button" className="cle-link" aria-label={`Add a step to ${row.en || name.toLowerCase()}`} onClick={() => dispatch({ type: "addStep", group: row.id })}>
          Add step
        </button>
      )}
      <button type="button" className="cle-x" aria-label={`Remove ${name.toLowerCase()}`} onClick={remove}>
        <Icon name="x" size={18} />
      </button>
    </div>
  )
})
