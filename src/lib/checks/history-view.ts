import type { OwnerCheckChat } from "./message-types"
import { addDays, CHECK_LABEL, weekdayOf, type CheckKindName } from "./time"

/**
 * What History sends and how the page reads it. The month is light on
 * purpose: one short row per check, its words already chosen from
 * `cellStatus`, so the page never decides for itself whether a check was
 * missed. The ticks, photos and notes of one check are a separate read
 * (`history-check.ts`), as are the photo wall and the search
 * (`history-more.ts`). Nothing here touches the database, so the server and
 * the page work out the same picks from the same functions.
 */

/**
 * good  every task done, in time       open  crew can work on it now
 * warn  every task done, but late      next  today, not started yet
 * bad   something or all of it missed  rest  nothing was due (closed, paused, off)
 */
export type HistoryTone = "good" | "warn" | "bad" | "open" | "next" | "rest"

export type HistoryCell = {
  /** Its place in `stores`. */
  s: number
  day: string
  kind: CheckKindName
  tone: HistoryTone
  /** "Done", "Late", "Missed", "2 not done", "Closed", "Paused". */
  word: string
  /** "Sent 1:33 am", "Closed itself 2:00 am", "Nobody opened it". */
  how: string
  done: number
  total: number
  /** Tasks nobody did, when some were done. A check with nothing done leaves it out: all of them. */
  missed?: string[]
  /** Nobody ticked anything or put a PIN in. */
  unopened?: true
}

export type HistoryMonth = {
  /** "2026-12" */
  month: string
  today: string
  /** The first month any check was set up: there is nothing before it. */
  firstMonth: string
  stores: Array<{ id: string; name: string }>
  cells: HistoryCell[]
  /** When it was read, so an older copy never replaces a newer one. */
  asOf: number
}

/** The conversations, and the check a message written on one of them now is for. */
export type HistoryChats = { chats: OwnerCheckChat[]; to: { day: string; label: string }; asOf: number }

export type HistoryNote = {
  /** The tick the note is on. */
  id: string
  storeId: string
  kind: CheckKindName
  day: string
  task: string
  note: string
  by: string
}

export type CheckPhotoView = {
  id: string
  /** The task's id, or "" on a photo from before each task had its own. */
  itemId: string
  task: string
  by: string
  at: string
  review: "ok" | "redo" | null
  reviewNote: string | null
}

export type CheckTaskView = {
  item: string
  itemId: string | null
  by: string | null
  crewId: string | null
  at: string | null
  late: boolean
  note: string | null
}

export type CheckDetail = {
  storeId: string
  day: string
  kind: CheckKindName
  /** Tasks nobody did, in list order. */
  notDone: Array<{ item: string; itemId: string | null; section: string; note: string | null }>
  sections: Array<{ name: string; total: number; done: CheckTaskView[] }>
  /** Who was on the schedule, for a check nobody did. Empty when there is no schedule to read. */
  scheduled: Array<{ name: string; crewId: string | null; hours: string }>
  photos: CheckPhotoView[]
  /** Whole-section photos, from before each task had its own. */
  oldPhotos: Array<{ id: string; section: string }>
  photosRemoved: { count: number; on: string } | null
  replay: {
    /** Minutes after midnight of the check's day; past 1440 is after midnight. */
    from: number
    to: number
    due: number
    ticks: Array<{ m: number; by: string; item: string; itemId: string }>
    /** Many tasks ticked by one person within a few minutes. */
    rush: { count: number; minutes: number; by: string } | null
  } | null
  /** Every tick, untick and note in order, then how it ended. */
  log: Array<{ id: string; at: string; by: string; text: string; undone: boolean; note: string | null }>
  asOf: number
}

export type PhotoRow = {
  storeId: string
  kind: CheckKindName
  itemId: string
  task: string
  /** Newest first. */
  shots: Array<{ id: string; day: string; by: string; at: string; review: "ok" | "redo" | null; reviewNote: string | null; gone?: true }>
}
export type PhotoMonth = { month: string; rows: PhotoRow[]; asOf: number }

export type SearchMonth = {
  month: string
  tasks: string[]
  people: string[]
  checks: Array<{
    storeId: string
    day: string
    kind: CheckKindName
    /** [task, person or -1, minutes after midnight or -1, done, note]. */
    items: Array<[number, number, number, 0 | 1] | [number, number, number, 0 | 1, string]>
  }>
  asOf: number
}

export type Pick = { storeId: string; day: string; kind: CheckKindName }

export const pickKey = (p: Pick) => `${p.storeId}|${p.day}|${p.kind}`
export const monthOf = (day: string) => day.slice(0, 7)
export const isMonth = (v: unknown): v is string => typeof v === "string" && /^20\d\d-(0[1-9]|1[0-2])$/.test(v)

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
}

export function monthDays(month: string): string[] {
  const out: string[] = []
  for (let d = `${month}-01`; monthOf(d) === month; d = addDays(d, 1)) out.push(d)
  return out
}

const say = (day: string, o: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", { timeZone: "UTC", ...o })
/** "Sun, Dec 20" */
export const dayShort = (day: string) => say(day, { weekday: "short", month: "short", day: "numeric" })
/** "Sunday, Dec 20" */
export const dayLong = (day: string) => say(day, { weekday: "long", month: "short", day: "numeric" })
export const weekdayShort = (day: string) => say(day, { weekday: "short" })
/** "December" */
export const monthName = (month: string) => say(`${month}-01`, { month: "long" })
/** "December 2026" */
export const monthLong = (month: string) => say(`${month}-01`, { month: "long", year: "numeric" })

export const kindName = (kind: CheckKindName) => CHECK_LABEL[kind].en
export const pickOf = (m: HistoryMonth, c: HistoryCell): Pick => ({ storeId: m.stores[c.s].id, day: c.day, kind: c.kind })
export const storeOf = (m: HistoryMonth, c: HistoryCell) => m.stores[c.s].name

/** The month's checks, all stores or one. */
export function cellsOf(m: HistoryMonth, storeId: string | null): HistoryCell[] {
  return storeId ? m.cells.filter((c) => m.stores[c.s].id === storeId) : m.cells
}

export const isProblem = (c: HistoryCell) => c.tone === "bad" || c.tone === "warn"
const counted = (c: HistoryCell) => c.tone === "good" || isProblem(c)

/** Everything that went wrong, newest first; on one day the night before the morning. */
export function problemsOf(cells: HistoryCell[]): HistoryCell[] {
  return cells.filter(isProblem).sort((a, b) => (a.day !== b.day ? (a.day < b.day ? 1 : -1) : a.kind !== b.kind ? (a.kind === "EVENING" ? -1 : 1) : a.s - b.s))
}

/** The check a page opens on: the newest problem, else the newest finished one. */
export function defaultPick(m: HistoryMonth, storeId: string | null): Pick | null {
  const cells = cellsOf(m, storeId)
  const c = problemsOf(cells)[0] ?? cells.filter((x) => x.tone === "good").at(-1) ?? cells.filter((x) => x.day <= m.today).at(-1)
  return c ? pickOf(m, c) : null
}

/** The check a pressed day opens: what went wrong first, else the same check as before, else the last one. */
export function pickOnDay(m: HistoryMonth, storeId: string | null, day: string, was: Pick | null): Pick | null {
  const cells = cellsOf(m, storeId).filter((c) => c.day === day)
  const c =
    cells.find((x) => x.tone === "bad") ??
    cells.find((x) => x.tone === "warn") ??
    cells.find((x) => x.kind === was?.kind && m.stores[x.s].id === was.storeId) ??
    cells.find((x) => x.tone === "open") ??
    cells[0]
  return c ? pickOf(m, c) : null
}

export function findCell(m: HistoryMonth, p: Pick | null): HistoryCell | null {
  return p ? (m.cells.find((c) => c.day === p.day && c.kind === p.kind && m.stores[c.s].id === p.storeId) ?? null) : null
}

export type DayMark = { tone: HistoryTone; word: string }

/** What one day says on the calendar, over the stores on show. Null for a day with nothing to say yet. */
export function dayMark(cells: HistoryCell[]): DayMark | null {
  if (cells.length === 0) return null
  const bad = cells.filter(isProblem)
  if (bad.length > 1) return { tone: bad.some((c) => c.tone === "bad") ? "bad" : "warn", word: `${bad.length} things` }
  if (bad.length === 1) return { tone: bad[0].tone, word: bad[0].missed ? `${bad[0].missed.length} left` : bad[0].word }
  if (cells.some((c) => c.tone === "open")) return { tone: "open", word: "Open" }
  if (cells.some((c) => c.tone === "next")) return { tone: "next", word: "Today" }
  if (cells.some((c) => c.tone === "good")) return { tone: "good", word: "" }
  // Only quiet checks: say the thing they share, or the plainest of them.
  return { tone: "rest", word: cells.every((c) => c.word === cells[0].word) ? cells[0].word : (cells.find((c) => c.word === "Closed") ?? cells[0]).word }
}

/** "132 of 141 checks went fine this month." and what the others were. */
export function monthSentence(m: HistoryMonth, storeId: string | null): { lead: string; rest: string } {
  const cells = cellsOf(m, storeId).filter(counted)
  const when = m.month === monthOf(m.today) ? "this month" : `in ${monthName(m.month)}`
  if (cells.length === 0) return { lead: `No check has finished ${when}.`, rest: "" }
  const bad = cells.filter(isProblem)
  const lead = `${cells.length - bad.length} of ${cells.length} checks went fine ${when}.`
  if (bad.length === 0) return { lead, rest: "Nothing was late or missed." }
  const never = bad.filter((c) => c.unopened).length
  const other = bad.length - never
  const had = `${other} had something late or left undone.`
  if (never === 0) return { lead, rest: had }
  return { lead, rest: `${never} ${never === 1 ? "was" : "were"} never opened${other > 0 ? `, and ${had}` : "."}` }
}

/** "This week", "Last week", then "Earlier in December". Weeks start on Monday, as the schedule's do. */
export function weekGroup(day: string, m: { month: string; today: string }): string {
  if (m.month !== monthOf(m.today)) return monthName(m.month)
  const monday = addDays(m.today, -((weekdayOf(m.today) + 6) % 7))
  if (day >= monday) return "This week"
  if (day >= addDays(monday, -7)) return "Last week"
  return `Earlier in ${monthName(m.month)}`
}

/** "Missed 3 times this month at Hollywood", counted off the same month the calendar shows. */
export function timesMissed(m: HistoryMonth, p: Pick, item: string): string {
  const store = m.stores.find((s) => s.id === p.storeId)
  const n = m.cells.filter((c) => c.kind === p.kind && m.stores[c.s].id === p.storeId && c.tone === "bad" && (c.missed ? c.missed.includes(item) : c.done === 0)).length
  const when = m.month === monthOf(m.today) ? "this month" : `in ${monthName(m.month)}`
  return n > 1 ? `Missed ${n} times ${when} at ${store?.name ?? "this store"}` : `Only time ${when}`
}

export type Hit = { pick: Pick; text: string; what: string; bad: boolean; item: string }

/** Everything in the month that holds the words: notes and undone tasks first, then who did what. Newest first in each. */
export function searchMonth(data: SearchMonth, storeId: string | null, query: string, clock: (min: number) => string): Hit[] {
  const q = query.trim().toLowerCase()
  if (q.length < 2) return []
  const task = data.tasks.map((t) => t.toLowerCase().includes(q))
  const person = data.people.map((t) => t.toLowerCase().includes(q))
  const first: Hit[] = []
  const rest: Hit[] = []
  for (const c of data.checks) {
    if (storeId && c.storeId !== storeId) continue
    const pick: Pick = { storeId: c.storeId, day: c.day, kind: c.kind }
    for (const [t, p, at, done, note] of c.items) {
      const item = data.tasks[t]
      const by = p >= 0 ? data.people[p] : "Crew"
      if (note && (note.toLowerCase().includes(q) || person[p])) first.push({ pick, text: note, what: `${by} wrote it on ${item}`, bad: false, item })
      else if (!done && task[t]) first.push({ pick, text: item, what: "Not done", bad: true, item })
      else if (done && (task[t] || person[p])) rest.push({ pick, text: item, what: `Done${at >= 0 ? ` ${clock(at)}` : ""} by ${by}`, bad: false, item })
    }
  }
  return [...first, ...rest]
}

/** What the address asks for. `store` is the store tab; `at` names the open check's store while the tab says All. */
export type HistoryAsk = { store: string | null; at: string | null; day: string | null; kind: string | null }

/**
 * The check on show for an address. A link that names a check opens that one
 * or nothing: another check would pass for it.
 */
export function resolvePick(m: HistoryMonth, ask: HistoryAsk): Pick | null {
  const filter = m.stores.some((s) => s.id === ask.store) ? ask.store : null
  if (!ask.day || monthOf(ask.day) !== m.month) return defaultPick(m, filter)
  const day = ask.day
  const kind = ask.kind === "MORNING" || ask.kind === "EVENING" ? ask.kind : null
  if (kind) {
    const storeId = filter ?? ask.at
    if (storeId) return findCell(m, { storeId, day, kind }) ? { storeId, day, kind } : null
    const same = cellsOf(m, null).filter((c) => c.day === day && c.kind === kind)
    const c = same.find(isProblem) ?? same[0]
    return c ? pickOf(m, c) : null
  }
  return pickOnDay(m, filter, day, null)
}

/** A check with something in it to read: one still open lives on Today, and a day off has nothing. */
export const hasDetail = (c: HistoryCell) => counted(c) || (c.tone === "rest" && c.done > 0)

export type FixRow = { ids: string[]; note: string; latest: HistoryNote }

/** The notes still to fix, one row per store and wording: the same jammed machine on six nights is one thing to fix. */
export function fixRows(notes: HistoryNote[], storeId: string | null): FixRow[] {
  const out = new Map<string, FixRow>()
  for (const n of notes) {
    if (storeId && n.storeId !== storeId) continue
    const key = `${n.storeId}|${n.note.trim().toLowerCase()}`
    const row = out.get(key)
    // Newest first, so the first one seen is the one to name.
    if (row) row.ids.push(n.id)
    else out.set(key, { ids: [n.id], note: n.note.trim(), latest: n })
  }
  return [...out.values()]
}

export type WallShot = { day: string; photo: PhotoRow["shots"][number] | null }
export type WallRow = { row: PhotoRow; store: string; shots: WallShot[] }

/**
 * The photo wall: a row per task, newest night first. A night the task was
 * due and has no photo says so; a night nothing was due is left out. Over all
 * stores the first photo of each check comes before anyone's second.
 */
export function wallRows(m: HistoryMonth, photos: PhotoMonth, storeId: string | null): WallRow[] {
  const seen = new Map<string, number>()
  const at = (id: string) => m.stores.findIndex((s) => s.id === id)
  return photos.rows
    .filter((r) => at(r.storeId) >= 0 && (!storeId || r.storeId === storeId) && r.shots.some((s) => monthOf(s.day) === m.month))
    .map((row) => {
      const check = `${row.storeId}|${row.kind}`
      const nth = seen.get(check) ?? 0
      seen.set(check, nth + 1)
      const cells = m.cells.filter((c) => c.s === at(row.storeId) && c.kind === row.kind)
      const byDay = new Map(row.shots.map((s) => [s.day, s]))
      const shots = cells
        .flatMap((c): WallShot[] => {
          const photo = byDay.get(c.day)
          if (photo) return [{ day: c.day, photo }]
          return c.tone === "bad" && (c.missed ? c.missed.includes(row.task) : c.done === 0) ? [{ day: c.day, photo: null }] : []
        })
        .reverse()
      return { row, store: m.stores[at(row.storeId)].name, shots, nth }
    })
    .sort((a, b) => a.nth - b.nth || (a.row.kind !== b.row.kind ? (a.row.kind === "EVENING" ? -1 : 1) : at(a.row.storeId) - at(b.row.storeId)))
    .map(({ row, store, shots }) => ({ row, store, shots }))
}
