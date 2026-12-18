/**
 * The owner's step editor works on rows; the database keeps text. This is the
 * one place the two meet, so the crew page (which reads the text through
 * `crewHelp` / `tickLinesFor` in `./help`) never learns the editor changed.
 *
 * Stored shape, unchanged: `helpEn` / `helpEs` hold one line per row; a line
 * starting with "#" is a group heading, every other line is a step. Spanish is
 * used by crew only when its lines pair one-to-one with the English (same
 * count, headings in the same places), so the editor reads them as pairs when
 * they do, and writes them so they always do.
 *
 * When stored Spanish does NOT line up (typed by hand in the old two-textarea
 * editor), the rows are built from the English alone and the Spanish text is
 * kept, untouched, as `esRaw` for the owner to fix; it is written back as it
 * was until they do. Nothing the owner typed is dropped on the way in.
 *
 * Pure: no React, no DOM.
 */
import { MAX_HELP_CHARS } from "./help"

export type StepRowKind = "step" | "group"

export type StepRow = {
  /** Stable while the panel is open: React keys, focus and drag hang on it. */
  id: string
  kind: StepRowKind
  /** A step's words, or a group's name without the "#". */
  en: string
  /** "" when the Spanish is the English (crew see the English). */
  es: string
}

export type ParsedSteps = {
  rows: StepRow[]
  /**
   * The stored Spanish, kept as typed, when it does not line up with the
   * English: the UI says "Spanish steps don't match" and edits this text.
   * null when the Spanish is paired onto the rows (or there is none).
   */
  esRaw: string | null
}

let seq = 0
/** A fresh row id. `prefix` "s" for rows read from storage, "n" for rows an edit made. */
export function rowId(prefix: "s" | "n" = "n"): string {
  seq += 1
  return `${prefix}${seq.toString(36)}`
}

const HEAD = /^#+\s*/

/** Trimmed, non-blank lines: the same reading as the server's `helpText` and the crew page's. */
export function storedLines(text: string | null | undefined): string[] {
  return (text ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
}

const isHead = (line: string) => line.startsWith("#")

/** True when crew would show these Spanish lines in place of the English ones (`tickLinesFor`'s rule). */
export function spanishLinesUp(en: string[], es: string[]): boolean {
  return es.length === en.length && es.every((l, i) => isHead(l) === isHead(en[i]))
}

/**
 * Rows from the stored text. `reuse` (the rows on screen) lends its ids by
 * position where the kind matches, so a reload of the same task does not
 * remount every row.
 */
export function parseSteps(helpEn: string | null | undefined, helpEs: string | null | undefined, reuse: StepRow[] = []): ParsedSteps {
  const en = storedLines(helpEn)
  const es = storedLines(helpEs)
  const paired = es.length === 0 || spanishLinesUp(en, es)
  const rows = en.map((line, i): StepRow => {
    const kind: StepRowKind = isHead(line) ? "group" : "step"
    const text = kind === "group" ? line.replace(HEAD, "") : line
    let esText = ""
    if (paired && es[i] !== undefined) {
      const e = kind === "group" ? es[i].replace(HEAD, "") : es[i]
      // A Spanish line that is the English line is how a missing translation is stored.
      esText = e === text ? "" : e
    }
    const old = reuse[i]
    return { id: old && old.kind === kind ? old.id : rowId("s"), kind, en: text, es: esText }
  })
  return { rows, esRaw: paired ? null : es.join("\n") }
}

/** A step's words can't start with "#" (crew would read a heading): the marks are dropped. */
const stepText = (s: string) => s.trim().replace(HEAD, "")

export type Serialized = { helpEn: string; helpEs: string }

/**
 * The stored text for these rows. Rows with no English are left out (the
 * server would drop the blank line anyway, and the Spanish would slip a line).
 * Spanish is written for every row or for none: a row with no Spanish takes
 * the English line, so the two still pair and crew reading Spanish see the
 * English for that one step. `esRaw` (Spanish that doesn't line up, kept as
 * typed) is written back unchanged.
 */
export function serializeSteps(rows: StepRow[], esRaw: string | null = null): Serialized {
  const kept = rows.filter((r) => stepText(r.en) !== "")
  const line = (r: StepRow, s: string) => (r.kind === "group" ? `# ${stepText(s)}` : stepText(s))
  const helpEn = kept.map((r) => line(r, r.en)).join("\n")
  if (esRaw !== null) return { helpEn, helpEs: storedLines(esRaw).join("\n") }
  const anyEs = kept.some((r) => stepText(r.es) !== "")
  const helpEs = anyEs ? kept.map((r) => line(r, stepText(r.es) || r.en)).join("\n") : ""
  return { helpEn, helpEs }
}

/** How many steps (not groups) there are, and how many of them still need Spanish. */
export function stepCounts(rows: StepRow[]): { steps: number; groups: number; noSpanish: number } {
  let steps = 0
  let groups = 0
  let noSpanish = 0
  for (const r of rows) {
    if (stepText(r.en) === "") continue
    if (r.kind === "group") groups++
    else steps++
    if (stepText(r.es) === "") noSpanish++
  }
  return { steps, groups, noSpanish }
}

/** The owner-facing words when the text is past the save's limit, or null. */
export function tooLongMessage(s: Serialized): string | null {
  const over = (t: string) => t.length > MAX_HELP_CHARS
  const which = over(s.helpEn) && over(s.helpEs) ? "English and Spanish steps" : over(s.helpEn) ? "English steps" : over(s.helpEs) ? "Spanish steps" : null
  if (!which) return null
  const n = Math.max(s.helpEn.length, s.helpEs.length)
  return `The ${which} are too long to save (${n.toLocaleString("en-US")} of ${MAX_HELP_CHARS.toLocaleString("en-US")} characters). Shorten a few steps or split this task in two.`
}

// ── edits ────────────────────────────────────────────────────────────────

export function emptyRow(kind: StepRowKind = "step"): StepRow {
  return { id: rowId(), kind, en: "", es: "" }
}

/** `row` inserted after the row `afterId` (at the start when null, at the end when not found). */
export function insertAfter(rows: StepRow[], afterId: string | null, row: StepRow): StepRow[] {
  if (afterId === null) return [row, ...rows]
  const at = rows.findIndex((r) => r.id === afterId)
  if (at === -1) return [...rows, row]
  return [...rows.slice(0, at + 1), row, ...rows.slice(at + 1)]
}

export function removeRow(rows: StepRow[], id: string): StepRow[] {
  return rows.filter((r) => r.id !== id)
}

export function moveRow(rows: StepRow[], from: number, to: number): StepRow[] {
  if (from === to || from < 0 || from >= rows.length || to < 0 || to >= rows.length) return rows
  const next = [...rows]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export function updateRow(rows: StepRow[], id: string, patch: Partial<Pick<StepRow, "en" | "es" | "kind">>): StepRow[] {
  return rows.map((r) => (r.id === id ? { ...r, ...patch } : r))
}

/** A new group at the end with one empty step under it. Returns the rows and the group's id. */
export function addGroup(rows: StepRow[]): { rows: StepRow[]; id: string } {
  const g = emptyRow("group")
  return { rows: [...rows, g, emptyRow("step")], id: g.id }
}

/** The step after the last row of the group `groupId` (its steps run until the next group). */
export function endOfGroup(rows: StepRow[], groupId: string | null): string | null {
  if (groupId === null) {
    // Steps before the first group.
    const first = rows.findIndex((r) => r.kind === "group")
    const stop = first === -1 ? rows.length : first
    return stop === 0 ? null : rows[stop - 1].id
  }
  const at = rows.findIndex((r) => r.id === groupId)
  if (at === -1) return rows.at(-1)?.id ?? null
  let end = at
  while (end + 1 < rows.length && rows[end + 1].kind === "step") end++
  return rows[end].id
}

/**
 * Pairs Spanish lines with the rows by order, steps with steps and headings
 * with groups, when there are exactly as many of each. The way out of
 * "Spanish steps don't match" when only the headings sit in the wrong
 * places. null when the counts differ (the owner fixes the text instead).
 */
export function alignSpanish(rows: StepRow[], esRaw: string): StepRow[] | null {
  const es = storedLines(esRaw)
  const kept = rows.filter((r) => stepText(r.en) !== "")
  const esSteps = es.filter((l) => !isHead(l))
  const esHeads = es.filter(isHead).map((l) => l.replace(HEAD, ""))
  const steps = kept.filter((r) => r.kind === "step")
  const groups = kept.filter((r) => r.kind === "group")
  if (esSteps.length !== steps.length || esHeads.length !== groups.length) return null
  const byId = new Map<string, string>()
  steps.forEach((r, i) => byId.set(r.id, esSteps[i] === r.en ? "" : esSteps[i]))
  groups.forEach((r, i) => byId.set(r.id, esHeads[i] === r.en ? "" : esHeads[i]))
  return rows.map((r) => (byId.has(r.id) ? { ...r, es: byId.get(r.id)! } : r))
}

// ── paste ────────────────────────────────────────────────────────────────

/** Bullets, numbers and checkboxes a list copied from Notes, a text or an email starts its lines with. */
const MARKER = /^(?:[-*•‣◦▪·–—]\s+|\[[ xX✓]?\]\s*|\(\d{1,3}\)\s*|\d{1,3}[.)]\s+|[☐☑✓✔]\s*)/

function stripMarkers(line: string): string {
  let s = line.trim()
  // "- [ ] 1. Step" carries three; take them off one at a time.
  for (let i = 0; i < 3; i++) {
    const next = s.replace(MARKER, "").trim()
    if (next === s) break
    s = next
  }
  return s
}

/**
 * Rows from pasted text. One line, one step; blank lines dropped; bullets,
 * numbering ("1.", "1)", "(1)"), dashes and "[ ]" boxes stripped. A line that
 * starts with "#" or ends with ":" is a group ("Main grill:" → group "Main
 * grill"). A tab splits a line into English and Spanish ("Wipe tables<TAB>
 * Limpia las mesas"), as a copied two-column table does.
 */
export function parsePastedList(text: string): StepRow[] {
  const rows: StepRow[] = []
  for (const raw of text.split(/\r?\n/)) {
    if (raw.trim() === "") continue
    const [enRaw, esRaw = ""] = raw.split("\t")
    const isGroup = (s: string) => s.trim().startsWith("#") || /:\s*$/.test(s)
    const clean = (s: string) => stripMarkers(s).replace(HEAD, "").replace(/:\s*$/, "").trim()
    const en = clean(enRaw)
    if (en === "") continue
    rows.push({ id: rowId(), kind: isGroup(enRaw) ? "group" : "step", en, es: clean(esRaw) })
  }
  return rows
}

/** Where pasted rows go: in place of every row, or after the existing ones. */
export type PasteMode = "replace" | "add"

export function applyPaste(rows: StepRow[], pasted: StepRow[], mode: PasteMode): StepRow[] {
  if (mode === "replace") return pasted
  // Empty rows at the end (a fresh task's one blank step) give way to the paste.
  const kept = [...rows]
  while (kept.length > 0 && kept.at(-1)!.kind === "step" && stepText(kept.at(-1)!.en) === "" && stepText(kept.at(-1)!.es) === "") kept.pop()
  return [...kept, ...pasted]
}
