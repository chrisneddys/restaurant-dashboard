"use client"

import { useState } from "react"
import { Button, ButtonRow } from "@/components/counter/ui/button"
import { applyPaste, endOfGroup, parsePastedList, serializeSteps, tooLongMessage, type PasteMode, type StepRow } from "@/lib/checks/step-editor"
import { useOnPhone } from "@/components/counter/shell/use-surface"
import { Sheet } from "./row-menu"
import { StepWords } from "./task-ui"

/**
 * Paste a list: from Notes, a text or an email, one line per step. Shows how
 * it will split before anything changes, then either replaces the steps or
 * adds them at the end (or the end of a group). Loaded only when opened.
 */
export function PasteDialog({
  rows,
  esRaw,
  onApply,
  onClose,
}: {
  rows: StepRow[]
  esRaw: string | null
  onApply: (pasted: StepRow[], mode: PasteMode, after: string | null | undefined) => void
  onClose: () => void
}) {
  const phone = useOnPhone()
  const [text, setText] = useState("")
  const [to, setTo] = useState("")
  const pasted = parsePastedList(text)
  const groups = rows.filter((r) => r.kind === "group" && r.en.trim() !== "")
  const has = rows.some((r) => r.en.trim() !== "")
  const steps = pasted.filter((r) => r.kind === "step").length
  const heads = pasted.length - steps
  const after = to === "" ? undefined : endOfGroup(rows, to)

  const result = (mode: PasteMode) => {
    const next = mode === "add" && after !== undefined ? [...rows, ...pasted] : applyPaste(rows, pasted, mode)
    return tooLongMessage(serializeSteps(next, mode === "replace" ? null : esRaw))
  }
  const tooLong = pasted.length > 0 ? result("add") : null
  const replaceTooLong = pasted.length > 0 ? result("replace") : null

  const what = `${steps} ${steps === 1 ? "step" : "steps"}${heads ? ` and ${heads} ${heads === 1 ? "group" : "groups"}` : ""}`

  return (
    <Sheet label="Paste a list" phone={phone} onClose={onClose}>
      <p className="cle-meta">
        Paste from Notes, a text or an email. Each line becomes one step; bullets and numbers come off. A line ending in a colon, or
        starting with #, becomes a group. You can fix the wording after.
      </p>
      <label>
        <span className="sr-only">The list</span>
        <textarea
          className="cle-field cle-paste"
          rows={6}
          value={text}
          autoFocus
          placeholder={"Turn on the kitchen lights\nTurn on the hood\nMain grill:\nTwo trays of meat"}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      {pasted.length > 0 && (
        <>
          <div className="cle-paste__sum">
            <b>This adds {what}</b>
            {groups.length > 0 && (
              <label className="cle-paste__to">
                <span>to</span>
                <select className="cle-field" value={to} onChange={(e) => setTo(e.target.value)}>
                  <option value="">the end</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.en}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          <ol className="cle-paste__list" aria-label="How it will split">
            {pasted.slice(0, 40).map((r) =>
              r.kind === "group" ? (
                <li key={r.id} className="cle-paste__head">
                  {r.en}
                </li>
              ) : (
                <li key={r.id}>
                  <span>
                    <StepWords text={r.en} />
                  </span>
                </li>
              ),
            )}
            {pasted.length > 40 && <li className="cle-meta">and {pasted.length - 40} more</li>}
          </ol>
        </>
      )}
      {tooLong && (
        <p className="cle-bad" role="alert">
          {tooLong}
        </p>
      )}
      <ButtonRow>
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        {has && (
          <Button variant="plain" disabled={pasted.length === 0 || Boolean(replaceTooLong)} onClick={() => onApply(pasted, "replace", undefined)}>
            Replace all steps
          </Button>
        )}
        <Button variant="primary" disabled={pasted.length === 0 || Boolean(tooLong)} onClick={() => onApply(pasted, "add", after)}>
          {pasted.length === 0 ? "Add steps" : `Add ${what}`}
        </Button>
      </ButtonRow>
    </Sheet>
  )
}
