"use client"

import dynamic from "next/dynamic"
import { useEffect, useRef, useState, type JSX } from "react"
import { LoadingBlock } from "@/components/counter/surface/loading-block"
import { Button } from "@/components/counter/ui/button"
import type { EditorItem } from "@/lib/counter/adapters/checks-checklists"
import { serializeSteps, stepCounts, tooLongMessage, type PasteMode, type StepRow } from "@/lib/checks/step-editor"
import { SwitchRow } from "../kit"
import { TaskPhotos } from "./task-photos"
import { StepsEditor } from "./task-steps"
import { useStepsModel } from "./task-steps-model"
import { Field, Glyph } from "./task-ui"

// Opens on a tap and costs nothing until then.
const loadPaste = () => import("./task-paste")
const PasteDialog = dynamic(() => loadPaste().then((m) => m.PasteDialog), { loading: () => <LoadingBlock /> })

type TaskPanelProps = {
  item: EditorItem
  onChange: (patch: Partial<EditorItem>) => void
  onRemove: () => void
  onClose: () => void
  /** See this task as crew do. */
  onTry: () => void
  say: (text: string, undo?: () => void) => void
}

/**
 * One task, open in place under its row: its name in both languages, Photo
 * required, Break into steps (crew tick each step and the task ticks itself),
 * the steps, and the photos that show how.
 *
 * Every edit goes to `onChange` as a patch straight away; the page saves. The
 * only server call made from here is a photo upload.
 */
export function TaskPanel({ item, onChange, onRemove, onClose, onTry, say }: TaskPanelProps): JSX.Element {
  const [state, dispatch] = useStepsModel(item, onChange)
  const [pasting, setPasting] = useState(false)
  // A task with no steps and Break into steps off can still be given steps crew only read.
  const [howTo, setHowTo] = useState(false)
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => void (here.current = false)
  }, [])

  const counts = stepCounts(state.rows)
  const hasSteps = counts.steps + counts.groups > 0 || state.esRaw !== null
  const showSteps = item.helpTicks || state.rows.length > 0 || state.esRaw !== null || howTo
  const tooLong = tooLongMessage(serializeSteps(state.rows, state.esRaw))

  const toggleSteps = () => {
    const on = !item.helpTicks
    onChange({ helpTicks: on })
    // Turning it on with nothing to tick starts the first step, ready to type.
    if (on && state.rows.length === 0 && state.esRaw === null) dispatch({ type: "addStep" })
  }
  const startHowTo = () => {
    setHowTo(true)
    dispatch({ type: "addStep" })
  }
  const applyPaste = (rows: StepRow[], mode: PasteMode, after: string | null | undefined) => {
    const had = { helpEn: item.helpEn, helpEs: item.helpEs }
    dispatch({ type: "paste", rows, mode, after })
    setPasting(false)
    if (mode === "replace") say("Steps replaced", () => onChange(had))
  }
  const removed = (row: StepRow, at: number) => {
    const had = { helpEn: item.helpEn, helpEs: item.helpEs }
    // The task may have been closed since: then its text goes back as it was.
    say(row.kind === "group" ? "Group removed" : "Step removed", () => (here.current ? dispatch({ type: "restore", row, at }) : onChange(had)))
  }

  return (
    <div className="cle-ed ckk-in">
      <div className="cle-2">
        <Field label="Name" value={item.en} placeholder="What crew do, like Set up kitchen" bad={!item.en.trim()} onChange={(en) => onChange({ en })} />
        <Field label="Spanish name" value={item.es} placeholder="Crew see English until you add it" onChange={(es) => onChange({ es })} />
      </div>
      <div className="cle-2 cle-2--sw">
        <SwitchRow title="Photo required" hint="Crew take a photo to finish" on={item.photoRequired} onToggle={() => onChange({ photoRequired: !item.photoRequired })} />
        <SwitchRow title="Break into steps" hint={item.helpTicks || !hasSteps ? "Crew tick each step" : "Crew read the steps, no ticking"} on={item.helpTicks} onToggle={toggleSteps} />
      </div>

      {showSteps ? (
        <>
          <StepsEditor state={state} dispatch={dispatch} ticks={item.helpTicks} onPaste={() => setPasting(true)} onRemoved={removed} />
          {tooLong && (
            <p className="cle-bad" role="alert">
              {tooLong}
            </p>
          )}
        </>
      ) : (
        <div className="cle-rowb">
          <button type="button" className="cle-link" onClick={startHowTo}>
            Add how-to steps
          </button>
          <button type="button" className="cle-link" onPointerEnter={() => void loadPaste()} onFocus={() => void loadPaste()} onClick={() => setPasting(true)}>
            Paste a list
          </button>
        </div>
      )}

      <TaskPhotos photos={item.helpPhotos} onPhotos={(helpPhotos) => onChange({ helpPhotos })} say={say} />

      <div className="cle-foot">
        <button type="button" className="cle-link is-bad" onClick={onRemove}>
          Remove task
        </button>
        <button type="button" className="cle-link" onClick={onTry}>
          <Glyph name="eye" /> Crew’s view
        </button>
        <Button className="cle-dark" onClick={onClose}>
          Done
        </Button>
      </div>

      {pasting && <PasteDialog rows={state.rows} esRaw={state.esRaw} onApply={applyPaste} onClose={() => setPasting(false)} />}
    </div>
  )
}
