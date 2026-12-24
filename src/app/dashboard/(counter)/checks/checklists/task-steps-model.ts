"use client"

import { useEffect, useEffectEvent, useReducer } from "react"
import {
  addGroup,
  alignSpanish,
  applyPaste,
  emptyRow,
  endOfGroup,
  insertAfter,
  moveRow,
  parseSteps,
  removeRow,
  serializeSteps,
  spanishLinesUp,
  storedLines,
  updateRow,
  type PasteMode,
  type Serialized,
  type StepRow,
} from "@/lib/checks/step-editor"

/**
 * The open task's steps as rows, kept here while the panel is open so ids
 * (React keys, focus, drag) stay put while the owner types. Every edit is
 * written straight back as the stored text (`helpEn` / `helpEs`) through
 * `onChange`; the parent's copy is the one that saves.
 *
 * The parent hands the text back down a moment later. That echo is
 * recognised (`sent`) and changes nothing; any other new text (another task
 * opened, a save that came back different) is read into rows again.
 */

export type Field = "en" | "es"
export type Focus = { id: string; field: Field; at: "end" | "start"; n: number } | null

export type StepsState = {
  rows: StepRow[]
  /** Stored Spanish that doesn't line up with the English, kept as typed. */
  esRaw: string | null
  /** The text last seen from the parent. */
  seen: string
  /** Texts this panel has written, newest last: their echoes are not news. */
  sent: string[]
  /** The patch to hand the parent; a new object per edit, null when none is due. */
  emit: Serialized | null
  focus: Focus
}

export type StepsAction =
  | { type: "props"; en: string; es: string }
  | { type: "edit"; id: string; field: Field; value: string }
  | { type: "enter"; id: string; field: Field; caret: number }
  | { type: "backspace"; id: string; field: Field }
  | { type: "remove"; id: string; field: Field }
  /** Undo of a remove: the row back where it was. */
  | { type: "restore"; row: StepRow; at: number }
  | { type: "move"; from: number; to: number }
  /** `group` undefined: at the very end; null: after the steps above the first group; an id: at the end of that group. */
  | { type: "addStep"; group?: string | null }
  | { type: "addGroup" }
  | { type: "paste"; rows: StepRow[]; mode: PasteMode; after?: string | null }
  | { type: "pasteAt"; id: string; rows: StepRow[] }
  | { type: "esRaw"; value: string }
  | { type: "align" }

const key = (en: string, es: string) => `${en}\u0000${es}`
const SENT_MAX = 40

let focusN = 0
const focusOn = (id: string, field: Field, at: "end" | "start" = "end"): Focus => ({ id, field, at, n: ++focusN })

export function initSteps(item: { helpEn: string; helpEs: string }): StepsState {
  const p = parseSteps(item.helpEn, item.helpEs)
  return { rows: p.rows, esRaw: p.esRaw, seen: key(item.helpEn, item.helpEs), sent: [], emit: null, focus: null }
}

/** The new rows, written out; a patch only when the stored text actually changed. */
function commit(s: StepsState, rows: StepRow[], extra: Partial<StepsState> = {}, esRawIn?: string | null): StepsState {
  let esRaw = esRawIn === undefined ? s.esRaw : esRawIn
  // Spanish that was out of line and now lines up goes back onto the rows.
  if (esRaw !== null) {
    const en = serializeSteps(rows).helpEn.split("\n").filter(Boolean)
    if (spanishLinesUp(en, storedLines(esRaw))) {
      const paired = parseSteps(en.join("\n"), esRaw, rows.filter((r) => r.en.trim() !== ""))
      const byId = new Map(paired.rows.map((r) => [r.id, r.es]))
      rows = rows.map((r) => (byId.has(r.id) ? { ...r, es: byId.get(r.id)! } : r))
      esRaw = null
    }
  }
  const out = serializeSteps(rows, esRaw)
  const k = key(out.helpEn, out.helpEs)
  const last = s.sent.at(-1) ?? s.seen
  const changed = k !== last
  return {
    ...s,
    ...extra,
    rows,
    esRaw,
    emit: changed ? out : s.emit,
    sent: changed ? [...s.sent, k].slice(-SENT_MAX) : s.sent,
  }
}

const clean = (v: string) => v.replace(/\s*\r?\n\s*/g, " ")

export function stepsReducer(s: StepsState, a: StepsAction): StepsState {
  switch (a.type) {
    case "props": {
      const k = key(a.en, a.es)
      if (k === s.seen) return s
      // Our own text coming back: nothing to read.
      if (s.sent.includes(k)) return { ...s, seen: k, sent: s.sent.slice(s.sent.indexOf(k)) }
      const p = parseSteps(a.en, a.es, s.rows)
      return { ...s, rows: p.rows, esRaw: p.esRaw, seen: k, sent: [], emit: null, focus: null }
    }
    case "edit":
      return commit(s, updateRow(s.rows, a.id, { [a.field]: clean(a.value) }))
    case "enter": {
      const at = s.rows.findIndex((r) => r.id === a.id)
      if (at === -1) return s
      const row = s.rows[at]
      // On a heading, Enter starts the group's first step.
      if (row.kind === "group") {
        const n = emptyRow()
        return commit(s, insertAfter(s.rows, row.id, n), { focus: focusOn(n.id, a.field, "start") })
      }
      // On a step, Enter splits it at the caret: the words after it start the new step.
      const text = row[a.field]
      const n = { ...emptyRow(), [a.field]: text.slice(a.caret).trimStart() }
      const rows = insertAfter(updateRow(s.rows, row.id, { [a.field]: text.slice(0, a.caret).trimEnd() }), row.id, n)
      return commit(s, rows, { focus: focusOn(n.id, a.field, "start") })
    }
    case "backspace": {
      const at = s.rows.findIndex((r) => r.id === a.id)
      const row = s.rows[at]
      if (!row || row.en !== "" || row.es !== "") return s
      const prev = s.rows[at - 1] ?? s.rows[at + 1]
      return commit(s, removeRow(s.rows, a.id), { focus: prev ? focusOn(prev.id, a.field) : null })
    }
    case "remove": {
      const at = s.rows.findIndex((r) => r.id === a.id)
      if (at === -1) return s
      const prev = s.rows[at - 1] ?? s.rows[at + 1]
      return commit(s, removeRow(s.rows, a.id), { focus: prev ? focusOn(prev.id, a.field) : null })
    }
    case "restore": {
      if (s.rows.some((r) => r.id === a.row.id)) return s
      const at = Math.min(a.at, s.rows.length)
      return commit(s, [...s.rows.slice(0, at), a.row, ...s.rows.slice(at)], { focus: null })
    }
    case "move":
      return commit(s, moveRow(s.rows, a.from, a.to))
    case "addStep": {
      const n = emptyRow()
      const after = s.rows.length === 0 ? null : a.group === undefined ? s.rows.at(-1)!.id : endOfGroup(s.rows, a.group)
      return commit(s, insertAfter(s.rows, after, n), { focus: focusOn(n.id, "en") })
    }
    case "addGroup": {
      const out = addGroup(s.rows)
      return commit(s, out.rows, { focus: focusOn(out.id, "en") })
    }
    case "paste": {
      if (a.mode === "add" && a.after !== undefined && a.after !== null) {
        let rows = s.rows
        let prev = a.after
        for (const r of a.rows) {
          rows = insertAfter(rows, prev, r)
          prev = r.id
        }
        return commit(s, rows, { focus: null })
      }
      return commit(s, applyPaste(s.rows, a.rows, a.mode), { focus: null }, a.mode === "replace" ? null : undefined)
    }
    case "pasteAt": {
      // Several lines pasted into one step: the first fills it, the rest follow as their own rows.
      const at = s.rows.findIndex((r) => r.id === a.id)
      if (at === -1 || a.rows.length === 0) return s
      const [first, ...rest] = a.rows
      const here = s.rows[at]
      let rows = updateRow(s.rows, here.id, here.en.trim() === "" ? { en: first.en, es: first.es || here.es, kind: first.kind } : {})
      let prev = here.id
      for (const r of here.en.trim() === "" ? rest : a.rows) {
        rows = insertAfter(rows, prev, r)
        prev = r.id
      }
      return commit(s, rows, { focus: focusOn(prev, "en") })
    }
    case "esRaw":
      return commit(s, s.rows, {}, a.value)
    case "align": {
      if (s.esRaw === null) return s
      const rows = alignSpanish(s.rows, s.esRaw)
      return rows ? commit(s, rows, {}, null) : s
    }
  }
}

/**
 * The rows for `item`, and the dispatcher. `onSteps` gets each new stored
 * text as a patch, right after the render that made it.
 */
export function useStepsModel(item: { helpEn: string; helpEs: string }, onSteps: (patch: Serialized) => void) {
  const [state, dispatch] = useReducer(stepsReducer, item, initSteps)
  // New text from the parent: read it during render, before anything paints with the old rows.
  if (key(item.helpEn, item.helpEs) !== state.seen) dispatch({ type: "props", en: item.helpEn, es: item.helpEs })

  const emit = useEffectEvent((patch: Serialized) => onSteps(patch))
  const patch = state.emit
  useEffect(() => {
    if (patch) emit(patch)
  }, [patch])

  return [state, dispatch] as const
}
