import type { CrewCountItem, CrewCountView } from "@/lib/checks/count-view"
import { countNameEs, isOne, unitEs } from "@/lib/checks/count-words"
import type { CountText } from "./text"

/**
 * What a typed count becomes, and how a saved one is said. Pure: a slip here
 * is stock on the shelf saved as zero, with nothing on screen to show it.
 */

export const FRACTIONS = [
  { v: 0.25, label: "¼" },
  { v: 0.5, label: "½" },
  { v: 0.75, label: "¾" },
] as const

export const fmt = (n: number) => String(Math.round(n * 100) / 100)

/**
 * What was typed in one box, as a number. `null` for an empty box, `NaN` for
 * text that is not a number. The input itself only lets through digits and
 * one decimal point (`cleanTyped`), so NaN is a lone "." and little else.
 */
export function parseTyped(raw: string | undefined): number | null {
  const s = (raw ?? "").trim()
  if (s === "") return null
  return /^\d*\.?\d*$/.test(s) && /\d/.test(s) ? Number(s) : NaN
}

export { isOne }

const oneOf = (word: string) => {
  if (/(ches|shes|xes|sses)$/i.test(word)) return word.slice(0, -2)
  return /[^s]s$/i.test(word) ? word.slice(0, -1) : word
}

/**
 * "1 Case", "2 Cases", "½ Case", "1 Box": the owner's plural label, made
 * singular for one and for any part of one (`isOne`). Nothing is "0 Cases". In a label of several words the noun is the word before "of"
 * ("Trays of patties" is 1 "Tray of patties"), or else the last word ("Sauce
 * bottles" is 1 "Sauce bottle").
 */
export function unitWord(label: string, n: number): string {
  if (!isOne(n)) return label
  const words = label.trim().split(/\s+/)
  const of = words.findIndex((w) => w.toLowerCase() === "of")
  const noun = of > 0 ? of - 1 : words.length - 1
  return words.map((w, i) => (i === noun ? oneOf(w) : w)).join(" ")
}

/** 2.75 as "2¾": how a part-full box is said out loud. */
export function sayQuarters(n: number): string {
  const { whole, frac } = splitQuarters(n)
  const mark = frac === 0.25 ? "¼" : frac === 0.5 ? "½" : frac === 0.75 ? "¾" : ""
  return whole === 0 && mark ? mark : `${fmt(whole)}${mark}`
}

/** A number as it is said everywhere on these screens: "1¾" for a quarter, never "1.75"; anything else as typed. */
export function sayNumber(n: number): string {
  return Math.abs(n * 4 - Math.round(n * 4)) < 0.001 ? sayQuarters(n) : fmt(n)
}

/** A number this big in one box is asked about once before it saves. */
export const BIG_NUMBER = 100

/**
 * Keeps typing to something countable: digits and one decimal point, a comma
 * read as one. Every box takes it. A box counted in quarters used to drop the
 * point, and since a phone sends one key at a time, "1.5" was saved as 15.
 */
export function cleanTyped(raw: string): string {
  const s = raw.replace(/,/g, ".").replace(/[^\d.]/g, "")
  const dot = s.indexOf(".")
  return (dot < 0 ? s : s.slice(0, dot + 1) + s.slice(dot + 1).replace(/\./g, "")).slice(0, 8)
}

/** A saved number as the whole part and the quarter a quarters box shows: 1.75 is 1 and ¾, 1.9 is 2. */
export function splitQuarters(v: number): { whole: number; frac: number } {
  const q = Math.round(v * 4) / 4
  const whole = Math.floor(q)
  return { whole, frac: q - whole }
}

/** The box's label for `n` of it, in the page's language: "1 Case", "2 Cases", "1 Caja". A label with no Spanish yet stays English. */
export function unitOf(it: CrewCountItem, label: string, n: number, t: CountText): string {
  const es = t.code === "es" ? unitEs(label, n, it.boxes.map((b) => b.label)) : null
  return es ?? unitWord(label, n)
}

/** The item's name in the page's language, with the English under it when that is not what is shown. */
export function nameOf(it: CrewCountItem, t: CountText): { main: string; sub: string | null } {
  const es = t.code === "es" ? countNameEs(it.name) : null
  return es ? { main: es, sub: it.name } : { main: it.name, sub: null }
}

/** What one of a box holds, "1 case = 9 bags", when the list says; null otherwise. */
export function holdsOf(it: CrewCountItem, box: CrewCountItem["boxes"][number], t: CountText): string | null {
  const m = /^([\d.]+)\s+(.+)$/.exec(box.holds ?? "")
  if (!m) return null
  const n = Number(m[1])
  return `1 ${unitOf(it, box.label, 1, t).toLowerCase()} = ${m[1]} ${unitOf(it, m[2], n, t).toLowerCase()}`
}

/** "2 Cases · 1.5 Trays", or the word for nothing. */
export function summary(it: CrewCountItem, values: number[], t: CountText): string {
  const parts = it.boxes.flatMap((b, i) => ((values[i] ?? 0) > 0 ? [`${sayNumber(values[i])} ${unitOf(it, b.label, values[i], t)}`] : []))
  return parts.length ? parts.join(" · ") : t.none
}

export function savedOf(v: CrewCountView): Record<string, number[]> {
  return Object.fromEntries(v.items.flatMap((i) => (i.values ? [[i.id, i.values]] : [])))
}

/** What was counted plus what was found after: box by box. */
export function addValues(counted: number[] | null, more: number[]): number[] {
  return more.map((n, i) => Math.round(((counted?.[i] ?? 0) + n) * 100) / 100)
}

/** The same numbers in every box; "not counted" only equals "not counted". */
export function sameValues(a: ReadonlyArray<number> | null | undefined, b: ReadonlyArray<number> | null | undefined): boolean {
  if (a == null || b == null) return a == null && b == null
  return a.length === b.length && a.every((n, i) => n === b[i])
}

/** "2 Cases · 4 Bottles + 1 Case = 3 Cases · 4 Bottles": the adding, said before it is saved. */
export function sumInWords(it: CrewCountItem, counted: number[] | null, more: number[], t: CountText): string {
  return `${summary(it, counted ?? [], t)} + ${summary(it, more, t)} = ${summary(it, addValues(counted, more), t)}`
}
