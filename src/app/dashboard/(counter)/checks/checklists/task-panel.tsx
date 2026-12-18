"use client"

import dynamic from "next/dynamic"
import { useId, useState, type JSX } from "react"
import { ModalDialog } from "@/components/counter/modal-dialog"
import { LoadingBlock } from "@/components/counter/surface/loading-block"
import { Button, ButtonRow } from "@/components/counter/ui/button"
import type { EditorItem } from "@/lib/counter/adapters/checks"
import { serializeSteps, stepCounts, tooLongMessage, type PasteMode, type StepRow } from "@/lib/checks/step-editor"
import { TaskPhotos } from "./task-photos"
import { StepsEditor } from "./task-steps"
import { useStepsModel } from "./task-steps-model"
import { GrowText, Switch } from "./task-ui"

// Both open on a tap and cost nothing until then.
const loadPreview = () => import("./task-preview")
const loadPaste = () => import("./task-paste")
const TaskPreview = dynamic(() => loadPreview().then((m) => m.TaskPreview), { loading: () => <LoadingBlock /> })
const PasteDialog = dynamic(() => loadPaste().then((m) => m.PasteDialog), { loading: () => <LoadingBlock /> })

export type TaskPanelProps = {
  item: EditorItem
  sectionName: string
  /** Shorter spacing inside the phone bottom sheet. */
  compact?: boolean
  onChange: (patch: Partial<EditorItem>) => void
  onRemove: () => void
  onClose: () => void
}

/**
 * One task, open for editing: its name in both languages, Photo required,
 * Break into steps (crew tick each step and the task ticks itself), the
 * steps, the photos that show how, and a preview of what crew see.
 *
 * Content only: the page puts it in the desk's right column or the phone's
 * bottom sheet. Every edit goes to `onChange` as a patch straight away; the
 * page saves. The only server call made from here is a photo upload.
 */
export function TaskPanel({ item, sectionName, compact = false, onChange, onRemove, onClose }: TaskPanelProps): JSX.Element {
  const titleId = useId()
  const [state, dispatch] = useStepsModel(item, onChange)
  const [pasting, setPasting] = useState(false)
  const [previewing, setPreviewing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  // A task with no steps and Break into steps off can still be given steps crew only read.
  const [howTo, setHowTo] = useState(false)

  const counts = stepCounts(state.rows)
  const hasSteps = counts.steps + counts.groups > 0 || state.esRaw !== null
  const showSteps = item.helpTicks || state.rows.length > 0 || state.esRaw !== null || howTo
  const tooLong = tooLongMessage(serializeSteps(state.rows, state.esRaw))

  const toggleSteps = (on: boolean) => {
    onChange({ helpTicks: on })
    // Turning it on with nothing to tick starts the first step, ready to type.
    if (on && state.rows.length === 0 && state.esRaw === null) dispatch({ type: "addStep" })
  }
  const startHowTo = () => {
    setHowTo(true)
    dispatch({ type: "addStep" })
  }
  const applyPaste = (rows: StepRow[], mode: PasteMode, after: string | null | undefined) => {
    dispatch({ type: "paste", rows, mode, after })
    setPasting(false)
  }
  const remove = () => (hasSteps || item.helpPhotos.length > 0 ? setConfirming(true) : onRemove())

  return (
    <section className={`ckt${compact ? " ckt--compact" : ""}`} aria-labelledby={titleId}>
      <header className="ckt-head">
        <span className="ckt-mono" id={titleId}>
          Task{sectionName ? ` · ${sectionName}` : ""}
        </span>
        <button type="button" className="ckt-quiet" onClick={remove}>
          Remove task
        </button>
        {!compact && (
          <button type="button" className="ckt-x" aria-label="Close task" onClick={onClose}>
            ×
          </button>
        )}
      </header>

      <div className="ckt-names">
        <GrowText
          className="ckt-grow--title"
          value={item.en}
          aria-label="Task name"
          placeholder="What crew do, like Set up kitchen"
          onChange={(e) => onChange({ en: e.target.value.replace(/\s*\r?\n\s*/g, " ") })}
        />
        <GrowText
          className={item.es ? undefined : "ckt-grow--empty"}
          value={item.es}
          aria-label="Task name in Spanish"
          placeholder="Español (shows English until filled in)"
          onChange={(e) => onChange({ es: e.target.value.replace(/\s*\r?\n\s*/g, " ") })}
        />
      </div>

      <div className="ckt-switches">
        <Switch title="Photo required" hint="Crew take a photo to finish it" on={item.photoRequired} onToggle={(on) => onChange({ photoRequired: on })} />
        <Switch
          title="Break into steps"
          hint={item.helpTicks || !hasSteps ? "Crew tick each step; the task ticks itself" : "Off: crew read these steps but don't tick them"}
          on={item.helpTicks}
          onToggle={toggleSteps}
        />
      </div>

      {showSteps ? (
        <div className="ckt-reveal">
          <StepsEditor
            state={state}
            dispatch={dispatch}
            ticks={item.helpTicks}
            onPaste={() => setPasting(true)}
          />
          {tooLong && (
            <p className="ckt-err" role="alert">
              {tooLong}
            </p>
          )}
        </div>
      ) : (
        <div className="ckt-steps__add">
          <button type="button" className="ckt-btn" onClick={startHowTo}>
            + Add how-to steps
          </button>
          <button type="button" className="ckt-btn" onPointerEnter={() => void loadPaste()} onFocus={() => void loadPaste()} onClick={() => setPasting(true)}>
            Paste a list
          </button>
        </div>
      )}

      <TaskPhotos photos={item.helpPhotos} onPhotos={(helpPhotos) => onChange({ helpPhotos })} />

      {previewing && <TaskPreview item={item} sectionName={sectionName} />}

      <div className={compact ? "ckt-foot" : "ckt-foot ckt-foot--desk"}>
        <button
          type="button"
          className="ckt-btn ckt-btn--wide"
          aria-expanded={previewing}
          onPointerEnter={() => void loadPreview()}
          onFocus={() => void loadPreview()}
          onClick={() => setPreviewing((p) => !p)}
        >
          {previewing ? "Hide the preview" : compact ? "Preview" : "Preview on a phone"}
        </button>
        {compact && (
          <button type="button" className="ckt-btn ckt-btn--wide ckt-btn--main" onClick={onClose}>
            Done
          </button>
        )}
      </div>

      {pasting && <PasteDialog rows={state.rows} esRaw={state.esRaw} onApply={applyPaste} onClose={() => setPasting(false)} />}
      {confirming && (
        <ModalDialog className="ckt-dialog" aria-labelledby={`${titleId}-rm`} onClose={() => setConfirming(false)}>
          <h2 id={`${titleId}-rm`} className="ckt-dialog__title">
            Remove {item.en.trim() ? `“${item.en.trim()}”` : "this task"}?
          </h2>
          <p className="ckt-meta">
            {[
              counts.steps > 0 ? `its ${counts.steps} ${counts.steps === 1 ? "step" : "steps"}` : null,
              item.helpPhotos.length > 0 ? `${item.helpPhotos.length} ${item.helpPhotos.length === 1 ? "photo" : "photos"}` : null,
            ]
              .filter(Boolean)
              .join(" and ")
              .replace(/^./, (c) => c.toUpperCase()) || "Its steps"}{" "}
            go with it. Checks already sent keep the task as crew saw it.
          </p>
          <ButtonRow>
            <Button variant="quiet" onClick={() => setConfirming(false)}>
              Keep it
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setConfirming(false)
                onRemove()
              }}
            >
              Remove task
            </Button>
          </ButtonRow>
        </ModalDialog>
      )}
    </section>
  )
}
