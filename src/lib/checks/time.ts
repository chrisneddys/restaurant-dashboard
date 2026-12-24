import { BUSINESS_TIME_ZONE, businessDay } from "@/lib/counter/business-date"

/**
 * Wall-clock arithmetic for store checks, in America/Los_Angeles.
 *
 * A check's window is stored as minutes after LA midnight of its business
 * day (`opensAtMin`, `dueAtMin`), so "due 4:00 pm" survives a DST change
 * without anyone editing it. `dueAtMin` may pass 1440: an evening check due
 * at 12:30 am still belongs to the day its window opened.
 *
 * Everything here is pure, so the window rules are tested without a clock.
 */

export type CheckKindName = "MORNING" | "TRANSITION" | "EVENING"

/**
 * The checks a store runs, in order. TRANSITION stays in the database enum
 * for old rows, but the owner cut checks to Morning and Night on 2026-10-29
 * and nothing offers it any more.
 */
export const CHECK_KINDS: readonly CheckKindName[] = ["MORNING", "EVENING"]

export const CHECK_LABEL: Record<CheckKindName, { en: string; es: string }> = {
  MORNING: { en: "Morning", es: "Mañana" },
  TRANSITION: { en: "Transition", es: "Cambio de turno" },
  EVENING: { en: "Night", es: "Noche" },
}

export type CheckWindow = {
  /** Crew can see the list and tick tasks from here. */
  opensAtMin: number
  /** Submit unlocks here. Null or missing: from `opensAtMin`. */
  submitFromMin?: number | null
  /** Submit locks here (plus any grace). */
  dueAtMin: number
  graceMin: number
  /**
   * Due time per weekday, Sunday first, in the same minutes as `dueAtMin`.
   * Empty means every day uses `dueAtMin`. The weekday is the business day
   * the window opens on, so "Friday, due 2:00 am" is Friday night's close.
   */
  dueByWeekday?: readonly number[]
  /** Thanksgiving: the check is off that day (never missed, crew don't see it). */
  thanksgivingOff: boolean
  /**
   * Thanksgiving hours, in the same minutes. Null `thanksgivingDueMin` means
   * the usual hours. Submit is open from when crew can see the list.
   */
  thanksgivingOpensMin: number | null
  thanksgivingDueMin: number | null
  /** Christmas Day: the same three choices. Missing means the usual hours. */
  christmasOff?: boolean
  christmasOpensMin?: number | null
  christmasDueMin?: number | null
}

/** The window columns every check-template read must select. */
export const WINDOW_SELECT = {
  opensAtMin: true,
  submitFromMin: true,
  dueAtMin: true,
  dueByWeekday: true,
  graceMin: true,
  thanksgivingOff: true,
  thanksgivingOpensMin: true,
  thanksgivingDueMin: true,
  christmasOff: true,
  christmasOpensMin: true,
  christmasDueMin: true,
} as const

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const
/** Spanish weekday shorts, for the bilingual poster. */
const WEEKDAY_SHORT_ES = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] as const

/** 0 = Sunday, for a business day "YYYY-MM-DD". */
export function weekdayOf(day: string): number {
  return new Date(`${day}T12:00:00.000Z`).getUTCDay()
}

/** US Thanksgiving: the fourth Thursday of November, for a business day "YYYY-MM-DD". */
export function isThanksgiving(day: string): boolean {
  const [, m, d] = day.split("-").map(Number)
  return m === 11 && weekdayOf(day) === 4 && d >= 22 && d <= 28
}

/** Christmas Day, for a business day "YYYY-MM-DD". */
export function isChristmas(day: string): boolean {
  return day.endsWith("-12-25")
}

/** The holiday settings that apply on `day`, or null on an ordinary day. */
function holidayOn(day: string, w: CheckWindow): { off: boolean; opens: number | null; due: number | null } | null {
  if (isThanksgiving(day)) return { off: w.thanksgivingOff === true, opens: w.thanksgivingOpensMin ?? null, due: w.thanksgivingDueMin ?? null }
  if (isChristmas(day)) return { off: w.christmasOff === true, opens: w.christmasOpensMin ?? null, due: w.christmasDueMin ?? null }
  return null
}

/** The check is switched off for `day` (a holiday the owner set it off for). */
export function offOn(day: string, w: CheckWindow): boolean {
  return holidayOn(day, w)?.off ?? false
}

/** Holiday hours for `day`, or null when the usual hours apply. */
function holidayHours(day: string, w: CheckWindow): { opens: number; due: number } | null {
  const h = holidayOn(day, w)
  return h?.due == null ? null : { opens: h.opens ?? w.opensAtMin, due: h.due }
}

/** When crew can see the list on `day`. */
export function opensAtFor(day: string, w: CheckWindow): number {
  return holidayHours(day, w)?.opens ?? w.opensAtMin
}

/** When Submit unlocks on `day`. Thanksgiving hours take submissions from the open. */
export function submitFromOn(day: string, w: CheckWindow): number {
  return holidayHours(day, w)?.opens ?? submitFromFor(w)
}

/** The due minute that applies on `day`, after any Thanksgiving or weekday override. */
export function dueAtFor(day: string, w: CheckWindow): number {
  const holiday = holidayHours(day, w)
  if (holiday) return holiday.due
  const byDay = w.dueByWeekday
  return byDay && byDay.length === 7 ? byDay[weekdayOf(day)] : w.dueAtMin
}

/** When Submit unlocks, in the same minutes as `opensAtMin`. */
function submitFromFor(w: CheckWindow): number {
  return w.submitFromMin ?? w.opensAtMin
}

/**
 * "Submit 4:30 – 5:30 pm", or with weekday overrides
 * "Submit 12:30 – 2:00 am · 3:00 am Fri, Sat, Sun".
 */
export function windowSummary(w: CheckWindow, lang: "en" | "es" = "en"): string {
  return [windowRange(w), ...windowOverrides(w, lang)].join(" · ")
}

/** The usual submit range, "12:30 am – 2:00 am", without weekday overrides. */
export function windowRange(w: CheckWindow): string {
  return `${minutesLabel(submitFromFor(w))} – ${minutesLabel(w.dueAtMin)}`
}

/** The days that close at another time: ["3:00 am Fri, Sat, Sun"] (Spanish day names with "es"). */
export function windowOverrides(w: CheckWindow, lang: "en" | "es" = "en"): string[] {
  const shorts = lang === "es" ? WEEKDAY_SHORT_ES : WEEKDAY_SHORT
  const byDay = w.dueByWeekday
  if (!byDay || byDay.length !== 7) return []
  const groups = new Map<number, string[]>()
  // Monday first reads naturally for a week of closes.
  for (const d of [1, 2, 3, 4, 5, 6, 0]) {
    if (byDay[d] === w.dueAtMin) continue
    groups.set(byDay[d], [...(groups.get(byDay[d]) ?? []), shorts[d]])
  }
  return [...groups].map(([min, days]) => `${minutesLabel(min)} ${days.join(", ")}`)
}

const offsetFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: BUSINESS_TIME_ZONE,
  hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
})

/** LA's offset from UTC at `instant`, in minutes (-420 or -480). */
function laOffsetMin(instant: number): number {
  const parts = offsetFmt.formatToParts(new Date(instant))
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value)
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"))
  return Math.round((asUtc - instant) / 60_000)
}

/**
 * The instant at `minutes` past LA midnight of business day `day`
 * ("YYYY-MM-DD"). Minutes may exceed 1440.
 */
export function laInstant(day: string, minutes: number): Date {
  const [y, m, d] = day.split("-").map(Number)
  const naive = Date.UTC(y, m - 1, d, 0, minutes)
  let instant = naive - laOffsetMin(naive) * 60_000
  // A second pass settles the hour either side of a DST change.
  instant = naive - laOffsetMin(instant) * 60_000
  return new Date(instant)
}

/** "YYYY-MM-DD" shifted by `delta` days. */
export function addDays(day: string, delta: number): string {
  const [y, m, d] = day.split("-").map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + delta))
  return t.toISOString().slice(0, 10)
}

/** The @db.Date encoding of a business day. */
export function dayToDb(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`)
}

export function dbToDay(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function todayLA(now: Date): string {
  return businessDay(now)
}

type WindowBounds = { opens: Date; submitFrom: Date; due: Date; closes: Date }

export function windowBounds(day: string, w: CheckWindow): WindowBounds {
  const dueAtMin = dueAtFor(day, w)
  return {
    opens: laInstant(day, opensAtFor(day, w)),
    submitFrom: laInstant(day, submitFromOn(day, w)),
    due: laInstant(day, dueAtMin),
    closes: laInstant(day, dueAtMin + w.graceMin),
  }
}

/**
 * Where `now` sits against one day's window:
 *   upcoming  before it opens
 *   preview   crew can see the list and tick tasks; Submit is still locked
 *   open      Submit is open, not yet due
 *   late      past due, inside the grace period — still takes a submission
 *   closed    past due plus grace
 */
type WindowPhase = "upcoming" | "preview" | "open" | "late" | "closed"

export function windowPhase(day: string, w: CheckWindow, now: Date): WindowPhase {
  const b = windowBounds(day, w)
  const t = now.getTime()
  if (t < b.opens.getTime()) return "upcoming"
  if (t < b.submitFrom.getTime()) return "preview"
  if (t <= b.due.getTime()) return "open"
  if (t <= b.closes.getTime()) return "late"
  return "closed"
}

/**
 * Minutes a submission at `at` is late, 0 when on time. Rounded up, so a
 * check in 20 seconds after the due minute says "late, 1 min" rather than
 * "late, 0 min".
 */
export function lateMinutes(day: string, w: CheckWindow, at: Date): number {
  const due = windowBounds(day, w).due.getTime()
  const over = at.getTime() - due
  return over <= 0 ? 0 : Math.ceil(over / 60_000)
}

/**
 * The business day whose window for `w` is taking submissions at `now`, if
 * any. Yesterday is checked first: an evening window open past midnight
 * belongs to the day it started on.
 */
export function acceptingDay(w: CheckWindow, now: Date): string | null {
  const today = todayLA(now)
  for (const day of [addDays(today, -1), today]) {
    if (offOn(day, w)) continue
    const phase = windowPhase(day, w, now)
    if (phase === "open" || phase === "late") return day
  }
  return null
}

/**
 * The business day whose list crew can work on at `now`: the same as
 * `acceptingDay`, plus the stretch before Submit unlocks.
 */
export function visibleDay(w: CheckWindow, now: Date): string | null {
  const today = todayLA(now)
  for (const day of [addDays(today, -1), today]) {
    if (offOn(day, w)) continue
    const phase = windowPhase(day, w, now)
    if (phase === "preview" || phase === "open" || phase === "late") return day
  }
  return null
}

/**
 * The business day the owner's Today tile shows for `w` at `now`: last
 * night's check until its window has fully closed, then today's. Night runs
 * past midnight (submit 12:30-2 am, later on weekends), so right after
 * midnight the calendar day has already turned while the night that is
 * still going belongs to yesterday. Without this, the Night tile jumped to
 * tonight's "Opens 5:30 pm" at 12:00 am and the live check vanished from
 * Today.
 */
export function tileDay(w: CheckWindow, now: Date): string {
  const today = todayLA(now)
  const yesterday = addDays(today, -1)
  return now.getTime() <= windowBounds(yesterday, w).closes.getTime() ? yesterday : today
}

/** "9:41 am" in LA. */
export function clockLabel(instant: Date): string {
  return instant
    .toLocaleTimeString("en-US", { timeZone: BUSINESS_TIME_ZONE, hour: "numeric", minute: "2-digit" })
    .replace(" AM", " am")
    .replace(" PM", " pm")
}

/** "4:00 pm" from minutes past midnight, wrapping past 1440. */
export function minutesLabel(min: number): string {
  const m = ((min % 1440) + 1440) % 1440
  const h24 = Math.floor(m / 60)
  const mm = m % 60
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12
  return `${h12}:${String(mm).padStart(2, "0")} ${h24 < 12 ? "am" : "pm"}`
}

/** "1 hr 29 min" / "12 min". */
export function durationLabel(ms: number): string {
  const total = Math.max(0, Math.round(ms / 60_000))
  const h = Math.floor(total / 60)
  const m = total % 60
  if (h === 0) return `${m} min`
  return m === 0 ? `${h} hr` : `${h} hr ${m} min`
}

/** "Sun Oct 25" for a business day. */
export function dayLabel(day: string): string {
  return new Date(`${day}T12:00:00.000Z`).toLocaleDateString("en-US", {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).replace(",", "")
}
