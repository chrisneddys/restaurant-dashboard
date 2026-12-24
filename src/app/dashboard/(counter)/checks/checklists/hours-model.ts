import type { EditorTemplate } from "@/lib/counter/adapters/checks-checklists"
import { addDays, isChristmas, isThanksgiving } from "@/lib/checks/time"

/**
 * Hours & days, as plain functions: the three times of a usual day, the
 * nights that close later, and the two holidays. Times are minutes past
 * midnight of the check's own day, so 2:00 am after Friday is 1560 (the same
 * numbers the crew page and the save use).
 *
 * A step of 15 minutes stops at its neighbour; a typed time instead moves the
 * later ones to the next time that clock comes round, so "opens 12:30 am"
 * typed for Night is after midnight without asking.
 */

const DAY = 1440
/** Nothing closes later than 6:00 am the next morning (the save's own limit). */
export const LAST = DAY + 360
export const STEP = 15

const pad2 = (n: number) => String(n).padStart(2, "0")
/** "17:30", for a time box. */
export const toTime = (min: number) => `${pad2(Math.floor((min % DAY) / 60))}:${pad2(min % 60)}`
export const fromTime = (v: string): number | null => {
  const m = /^(\d{2}):(\d{2})/.exec(v)
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}
export const label12 = (min: number) => {
  const m = ((min % DAY) + DAY) % DAY
  const h = Math.floor(m / 60)
  return `${h % 12 === 0 ? 12 : h % 12}:${pad2(m % 60)} ${h < 12 ? "am" : "pm"}`
}
/** Monday first, with each day's index into `dueByWeekday` (Sunday = 0). */
export const WEEK: ReadonlyArray<readonly [string, number]> = [["Mon", 1], ["Tue", 2], ["Wed", 3], ["Thu", 4], ["Fri", 5], ["Sat", 6], ["Sun", 0]]

/** The nights with their own closing time, by weekday. Held apart from the draft so a night stays picked when its time happens to equal the usual one. */
export type Late = Readonly<Record<number, number>>
export type HolidayId = "thanksgiving" | "christmas"
export type HolidayMode = "usual" | "hours" | "off"
export type TimeId = "see" | "from" | "close" | "late" | `late${number}` | `${HolidayId}.open` | `${HolidayId}.close`

export const lateFrom = (t: EditorTemplate): Late =>
  Object.fromEntries(t.dueByWeekday.length === 7 ? t.dueByWeekday.flatMap((m, d) => (m === t.dueAtMin ? [] : [[d, m]])) : [])

export function withLate(t: EditorTemplate, late: Late): EditorTemplate {
  const any = Object.keys(late).length > 0
  return { ...t, dueByWeekday: any ? [0, 1, 2, 3, 4, 5, 6].map((d) => late[d] ?? t.dueAtMin) : [] }
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))
/** The first time that clock comes round at or after `ref`. */
const next = (clock: number, ref: number) => {
  let v = clock % DAY
  while (v < ref) v += DAY
  return v
}
const mapLate = (late: Late, fn: (m: number) => number): Late => Object.fromEntries(Object.entries(late).map(([d, m]) => [d, fn(m)]))

export function holiday(t: EditorTemplate, id: HolidayId): { mode: HolidayMode; open: number; close: number } {
  const night = t.kind === "EVENING"
  const off = id === "thanksgiving" ? t.thanksgivingOff : t.christmasOff
  const due = id === "thanksgiving" ? t.thanksgivingDueMin : t.christmasDueMin
  const open = id === "thanksgiving" ? t.thanksgivingOpensMin : t.christmasOpensMin
  return {
    mode: off ? "off" : due != null ? "hours" : "usual",
    // Where its own hours start from when they are first asked for.
    open: open ?? (due != null ? t.opensAtMin : night ? 17 * 60 : 9 * 60),
    close: due ?? (night ? 20 * 60 : 13 * 60),
  }
}

export function setHoliday(t: EditorTemplate, id: HolidayId, mode: HolidayMode, hours?: { open: number; close: number }): EditorTemplate {
  const h = hours ?? holiday({ ...t, thanksgivingOff: false, christmasOff: false }, id)
  const off = mode === "off"
  const open = mode === "hours" ? h.open : null
  const close = mode === "hours" ? h.close : null
  return id === "thanksgiving"
    ? { ...t, thanksgivingOff: off, thanksgivingOpensMin: open, thanksgivingDueMin: close }
    : { ...t, christmasOff: off, christmasOpensMin: open, christmasDueMin: close }
}

/** What one time box or step button reads now. */
export function timeOf(t: EditorTemplate, late: Late, id: TimeId): number {
  if (id === "see") return t.opensAtMin
  if (id === "from") return t.submitFromMin
  if (id === "close") return t.dueAtMin
  if (id === "late") return Object.values(late)[0] ?? t.dueAtMin
  if (id.startsWith("late")) return late[Number(id.slice(4))] ?? t.dueAtMin
  const [h, end] = id.split(".") as [HolidayId, "open" | "close"]
  return holiday(t, h)[end]
}

/** One time changed: `typed` in its box, else a step of 15 minutes. */
export function setTime(t: EditorTemplate, late: Late, id: TimeId, v: number, typed: boolean): { t: EditorTemplate; late: Late } {
  const done = (d: EditorTemplate, l: Late) => ({ t: withLate(d, l), late: l })
  const closes = [t.dueAtMin, ...Object.values(late)]
  // Night opened in the small hours still belongs to the night before.
  const opening = (m: number) => (t.kind === "EVENING" && m % DAY < 360 ? (m % DAY) + DAY : m)

  if (id === "see") {
    if (!typed) return done({ ...t, opensAtMin: clamp(v, Math.max(0, Math.max(...closes) - DAY + 1), t.submitFromMin) }, late)
    const see = opening(v)
    const from = next(t.submitFromMin, see)
    return done({ ...t, opensAtMin: see, submitFromMin: from, dueAtMin: next(t.dueAtMin, from + 1) }, mapLate(late, (m) => next(m, from + 1)))
  }
  if (id === "from") {
    if (!typed) return done({ ...t, submitFromMin: clamp(v, t.opensAtMin, Math.min(...closes) - STEP) }, late)
    const from = next(v, t.opensAtMin)
    return done({ ...t, submitFromMin: from, dueAtMin: next(t.dueAtMin, from + 1) }, mapLate(late, (m) => next(m, from + 1)))
  }
  const closing = (m: number) => (typed ? next(m, t.submitFromMin + 1) : clamp(m, t.submitFromMin + STEP, Math.min(LAST, t.opensAtMin + DAY - 1)))
  if (id === "close") return done({ ...t, dueAtMin: closing(v) }, late)
  if (id === "late") return done(t, mapLate(late, () => closing(v)))
  if (id.startsWith("late")) return done(t, { ...late, [Number(id.slice(4))]: closing(v) })

  const [h, end] = id.split(".") as [HolidayId, "open" | "close"]
  const now = holiday(t, h)
  const set = (open: number, close: number) => ({ t: setHoliday(t, h, "hours", { open, close }), late })
  if (end === "close") return set(now.open, typed ? next(v, now.open + 1) : clamp(v, now.open + STEP, Math.min(LAST, now.open + DAY - 1)))
  if (typed) return set(v % DAY, next(now.close, (v % DAY) + 1))
  return set(clamp(v, Math.max(0, now.close - DAY + 1), Math.min(DAY - 1, now.close - STEP)), now.close)
}

/** A night picked to close later, or put back to the usual time. */
export function toggleLate(t: EditorTemplate, late: Late, day: number): Late {
  if (late[day] !== undefined) return Object.fromEntries(Object.entries(late).filter(([d]) => Number(d) !== day))
  return { ...late, [day]: Object.values(late)[0] ?? Math.min(LAST, t.opensAtMin + DAY - 1, t.dueAtMin + 60) }
}

/** "Fri, Sat and Sun", "Every day". */
export function dayNames(days: number[]): string {
  const names = WEEK.filter(([, d]) => days.includes(d)).map(([n]) => n)
  if (names.length === 7) return "Every day"
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "")
}

/** What stops these hours saving, in the owner's words, or null. The save checks the same again. */
export function hoursProblem(t: EditorTemplate): string | null {
  const closes = [t.dueAtMin, ...t.dueByWeekday]
  const last = Math.max(...closes)
  if (t.submitFromMin < t.opensAtMin) return "Crew can't submit before they see the list."
  if (Math.min(...closes) <= t.submitFromMin) return "It has to close after crew can submit."
  if (last > LAST || t.submitFromMin >= LAST) return "With these times it would close after 6:00 am the next morning. Change when crew can submit or when it closes."
  if (last - t.opensAtMin >= DAY) return "The whole check has to be shorter than a day."
  for (const [id, name] of [["thanksgiving", "Thanksgiving"], ["christmas", "Christmas"]] as const) {
    const h = holiday(t, id)
    if (h.mode === "hours" && (h.close <= h.open || h.close > LAST || h.close - h.open >= DAY)) return `${name} hours have to close after they open, by 6:00 am the next morning.`
  }
  return null
}

const MONTH_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long", month: "short", day: "numeric" })

/** The holiday's next date in words: "Tomorrow, Dec 25", "Thursday, Nov 25". */
export function nextHoliday(id: HolidayId, today: string): string {
  const is = id === "thanksgiving" ? isThanksgiving : isChristmas
  let n = 0
  while (n < 372 && !is(addDays(today, n))) n++
  const words = MONTH_DAY.format(new Date(`${addDays(today, n)}T12:00:00.000Z`))
  const date = words.slice(words.indexOf(",") + 2)
  return n === 0 ? `Today, ${date}` : n === 1 ? `Tomorrow, ${date}` : words
}
