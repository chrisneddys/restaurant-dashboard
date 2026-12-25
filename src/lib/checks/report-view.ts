import { addDays, CHECK_LABEL, dayLabel, minutesLabel, weekdayOf, type CheckKindName } from "./time"

/**
 * What the Checks report says, worked out from one small payload. The server
 * sends the last 30 days of finished checks once (`report-load.ts`); the 7,
 * 14 and 30 day figures, each store, each tab and each picked thing are all
 * counted here, in the browser or on the server's first paint, by the same
 * functions. Pure, and free of the database client, so both can import it.
 *
 * Which checks count, and as what, was already decided by `cellStatus`, the
 * same as History and Today.
 */

export const RANGES = [7, 14, 30] as const
export type ReportRange = (typeof RANGES)[number]

/** Index into `KINDS`. */
type KindIdx = 0 | 1
export const KINDS: readonly CheckKindName[] = ["MORNING", "EVENING"]

/** A finished check: 0 on time, 1 late, 2 some tasks missed, 3 no task done. */
type Outcome = 0 | 1 | 2 | 3

export type ReportCheck = {
  s: number
  k: KindIdx
  /** Days before `to`. */
  d: number
  st: Outcome
  done: number
  of: number
  /** Which list of tasks it held (index into `lists`). -1: nothing was saved and nothing ticked. */
  l: number
  /** One per task on the list: who did it (index into `people`), -1 not done, -2 done with no name saved. Left out when nothing was done. */
  by?: number[]
  /** One per task: minutes after the business day's midnight, -1 when not known. */
  at?: number[]
  /** Places on the list done after the due time, done with a photo. */
  late?: number[]
  ph?: number[]
  /** [place, who wrote it, the note] */
  notes?: Array<[number, number, string]>
  /** The owner sent this task's photo back: [place, what they said]. */
  back?: Array<[number, string]>
  /** Nothing ticked, but these people entered their PIN. */
  op?: number[]
  /** No record was saved: `l` holds only the tasks somebody ticked. */
  bare?: 1
  /** Six or more ticks by one person inside three minutes. */
  rush?: 1
  /** Photos sent back. */
  sb?: number
}

export type ReportTask = {
  s: number
  k: KindIdx
  text: string
  sec: string
  /** Its id on the checklist, while it is still on one. */
  id: string | null
  photo: boolean
}

export type ReportPayload = {
  /** The last day held, `YYYY-MM-DD`: today, unless a link asked for older days. */
  to: string
  /** How many days `checks` and `off` go back. */
  days: number
  stores: Array<{ id: string; name: string }>
  people: Array<{ name: string; id: string | null }>
  tasks: ReportTask[]
  lists: number[][]
  checks: ReportCheck[]
  /** Days a check did not count, and why: [store, kind, days before `to`, index into OFF_WORDS]. */
  off: Array<[number, KindIdx, number, number]>
  /** The days before those, only for the change: [store, days before `to`, tasks done, tasks]. */
  prior: Array<[number, number, number, number]>
}

export const OFF_WORDS = ["Store closed", "Checks were paused", "Check switched off", "Before checks began", "Still open", "Not open yet"] as const

// ─── Words ─────────────────────────────────────────────────────────────────

const LONG_DAY = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const
export const SHORT_DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const

/** "night", "mornings". */
export const each = (k: KindIdx, n: number) => `${k === 1 ? "night" : "morning"}${n === 1 ? "" : "s"}`
export const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`
const kindLabel = (k: KindIdx) => CHECK_LABEL[KINDS[k]].en
/** "Ana, Jose and Luis" */
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`)
/** "Dec 20" */
const shortDate = (day: string) => dayLabel(day).slice(4)

const middle = (xs: number[]): number | null => (xs.length === 0 ? null : [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)])

// ─── The whole range ───────────────────────────────────────────────────────

type Share = { done: number; of: number; pct: number }

/** Tasks done out of tasks due, from `from` up to (not including) `until` days before the last day. */
function shareOf(p: ReportPayload, s: number | null, from: number, until: number): Share | null {
  let done = 0
  let of = 0
  for (const c of p.checks) {
    if (c.d < from || c.d >= until || (s !== null && c.s !== s)) continue
    done += c.done
    of += c.of
  }
  for (const [store, d, n, total] of p.prior) {
    if (d < from || d >= until || (s !== null && store !== s)) continue
    done += n
    of += total
  }
  return of === 0 ? null : { done, of, pct: Math.round((done / of) * 100) }
}

export type SlipRow = {
  key: string
  /** Index into `tasks`; null is the check nobody did any of. */
  task: number | null
  title: string
  sub: string
  n: number
  of: number
  unit: string
  storeName: string
  /** The last day it was missed. */
  day: string
}

const NEVER = "never"
export const taskKey = (p: ReportPayload, t: number) => `${p.stores[p.tasks[t].s].id}~${KINDS[p.tasks[t].k]}~${p.tasks[t].id ?? p.tasks[t].text}`
const neverKey = (p: ReportPayload, s: number, k: KindIdx) => `${p.stores[s].id}~${KINDS[k]}~${NEVER}`

/** What a check with no task done is called: nobody opened it, or somebody did and ticked nothing. */
function neverTitle(checks: ReportCheck[]): string {
  if (checks.some((c) => c.done > 0)) return "Never sent"
  return checks.some((c) => c.op) ? "Nothing ticked" : "Never opened"
}

/** Two tasks with the same words on one list are told apart by their section. */
function sameWords(p: ReportPayload): Set<number> {
  const seen = new Map<string, number>()
  const out = new Set<number>()
  p.tasks.forEach((t, i) => {
    const k = `${t.s}~${t.k}~${t.text}`
    const first = seen.get(k)
    if (first === undefined) seen.set(k, i)
    else out.add(first).add(i)
  })
  return out
}

/**
 * Tasks left undone, worst first. A check nobody did any of is one row of its
 * own, not one row per task; it still counts against a task that also slips
 * on other days.
 */
function slips(p: ReportPayload, checks: ReportCheck[], twins: Set<number>): SlipRow[] {
  const tasks = new Map<number, { n: number; of: number; last: number; own: boolean }>()
  const whole = new Map<string, { s: number; k: KindIdx; all: number; hit: ReportCheck[] }>()
  for (const c of checks) {
    const wk = `${c.s}~${c.k}`
    const w = whole.get(wk) ?? { s: c.s, k: c.k, all: 0, hit: [] }
    w.all += 1
    if (c.st === 3) w.hit.push(c)
    whole.set(wk, w)
    if (c.l < 0 || c.bare) continue
    p.lists[c.l].forEach((t, i) => {
      const cur = tasks.get(t) ?? { n: 0, of: 0, last: Infinity, own: false }
      cur.of += 1
      if (!c.by || c.by[i] === -1) {
        cur.n += 1
        cur.last = Math.min(cur.last, c.d)
        if (c.st !== 3) cur.own = true
      }
      tasks.set(t, cur)
    })
  }
  const rows: Array<SlipRow & { last: number }> = []
  for (const w of whole.values()) {
    if (w.hit.length === 0) continue
    const recent = w.hit.reduce((a, b) => (b.d < a.d ? b : a))
    const store = p.stores[w.s].name
    rows.push({
      key: neverKey(p, w.s, w.k), task: null, title: neverTitle(w.hit), storeName: store,
      sub: `${store} · ${kindLabel(w.k)}${recent.of > 0 && recent.done === 0 ? `, all ${count(recent.of, "task")}` : ""}`,
      n: w.hit.length, of: w.all, unit: each(w.k, w.all), last: recent.d, day: dayOf(p, recent.d),
    })
  }
  for (const [i, t] of tasks) {
    if (!t.own) continue
    const task = p.tasks[i]
    const store = p.stores[task.s].name
    rows.push({
      key: taskKey(p, i), task: i, title: task.text, storeName: store,
      sub: `${store} · ${kindLabel(task.k)}${twins.has(i) && task.sec ? ` · ${task.sec}` : ""}`,
      n: t.n, of: t.of, unit: each(task.k, t.of), last: t.last, day: dayOf(p, t.last),
    })
  }
  return rows.sort((a, b) => b.n - a.n || Number(b.task === null) - Number(a.task === null) || a.last - b.last || a.title.localeCompare(b.title))
}

export type WeekCell = { key: string; k: KindIdx; weekday: number; checks: ReportCheck[]; left: number; of: number }

export type CrewRow = {
  key: string
  name: string
  /** Their crew row, for the link to the person. */
  id: string | null
  stores: string
  checks: number
  tasks: number
  /** Checks they worked on that finished late. */
  late: number
  /** "10:14 am to 3:24 pm", the middle first and last tick. Null when they never work it. */
  hours: [string | null, string | null]
  most: Array<{ text: string; times: number }>
}

export type ReportView = {
  range: ReportRange
  /** Index into `stores`, null for all of them. */
  store: number | null
  share: Share | null
  prev: number | null
  rows: SlipRow[]
  week: WeekCell[]
  worst: WeekCell
  /** Every task left undone in the range. */
  left: number
  crew: CrewRow[]
  numbers: { due: number; complete: number; partial: number; missed: number; late: number; rushed: number; sentBack: number }
  flags: Array<{ key: string; item: string; store: string; times: number }>
  /** The latest check that was sent late, for a range with nothing missed. */
  lastLate: { title: string; storeId: string; day: string; kind: CheckKindName } | null
}

export const dayOf = (p: ReportPayload, d: number) => addDays(p.to, -d)
export const inStore = (v: ReportView, p: ReportPayload) => (v.store === null ? "" : ` at ${p.stores[v.store].name}`)

export function reportView(p: ReportPayload, range: ReportRange, storeId: string): ReportView {
  const at = p.stores.findIndex((s) => s.id === storeId)
  const store = at < 0 ? null : at
  const checks = p.checks.filter((c) => c.d < range && (store === null || c.s === store))
  const numbers = { due: checks.length, complete: 0, partial: 0, missed: 0, late: 0, rushed: 0, sentBack: 0 }
  const flags = new Map<string, { key: string; item: string; store: string; times: number }>()
  const weekday = new Map<number, number>()
  const cell = new Map<string, WeekCell>()
  const week = ([0, 1] as const).flatMap((k) =>
    SHORT_DAY.map((_, w): WeekCell => {
      const c: WeekCell = { key: `${KINDS[k]}~${w}`, k, weekday: w, checks: [], left: 0, of: 0 }
      cell.set(c.key, c)
      return c
    }),
  )
  let left = 0
  let late: ReportCheck | null = null
  for (const c of checks) {
    if (c.st <= 1) numbers.complete += 1
    if (c.st === 1) {
      numbers.late += 1
      if (!late || c.d < late.d || (c.d === late.d && c.k > late.k)) late = c
    }
    if (c.st === 2) numbers.partial += 1
    if (c.st === 3) numbers.missed += 1
    if (c.rush) numbers.rushed += 1
    numbers.sentBack += c.sb ?? 0
    for (const [i] of c.notes ?? []) {
      const t = p.lists[c.l][i]
      const cur = flags.get(String(t)) ?? { key: taskKey(p, t), item: p.tasks[t].text, store: p.stores[c.s].name, times: 0 }
      cur.times += 1
      flags.set(String(t), cur)
    }
    let w = weekday.get(c.d)
    if (w === undefined) weekday.set(c.d, (w = weekdayOf(dayOf(p, c.d))))
    const wk = cell.get(`${KINDS[c.k]}~${w}`)!
    wk.checks.push(c)
    wk.left += c.of - c.done
    wk.of += c.of
    left += c.of - c.done
  }
  return {
    range,
    store,
    share: shareOf(p, store, 0, range),
    prev: shareOf(p, store, range, range * 2)?.pct ?? null,
    rows: slips(p, checks, sameWords(p)),
    week,
    worst: week.reduce((a, b) => (b.left > a.left ? b : a)),
    left,
    crew: crewRows(p, checks),
    numbers,
    flags: [...flags.values()].sort((a, b) => b.times - a.times || a.item.localeCompare(b.item)).slice(0, 6),
    lastLate: late && { title: `${p.stores[late.s].name} ${kindLabel(late.k)}`, storeId: p.stores[late.s].id, day: dayOf(p, late.d), kind: KINDS[late.k] },
  }
}

function crewRows(p: ReportPayload, checks: ReportCheck[]): CrewRow[] {
  type Acc = { checks: number; tasks: number; late: number; stores: Set<number>; first: [number[], number[]]; last: [number[], number[]]; most: Map<string, number> }
  const all = new Map<number, Acc>()
  for (const c of checks) {
    if (!c.by) continue
    const here = new Map<number, number[]>()
    c.by.forEach((who, i) => {
      if (who < 0) return
      const a: Acc = all.get(who) ?? { checks: 0, tasks: 0, late: 0, stores: new Set(), first: [[], []], last: [[], []], most: new Map() }
      a.tasks += 1
      const text = p.tasks[p.lists[c.l][i]].text
      a.most.set(text, (a.most.get(text) ?? 0) + 1)
      all.set(who, a)
      const times = here.get(who) ?? []
      if (c.at && c.at[i] >= 0) times.push(c.at[i])
      here.set(who, times)
    })
    for (const [who, times] of here) {
      const a = all.get(who)!
      a.checks += 1
      if (c.st === 1) a.late += 1
      a.stores.add(c.s)
      if (times.length > 0) {
        a.first[c.k].push(Math.min(...times))
        a.last[c.k].push(Math.max(...times))
      }
    }
  }
  const hours = (a: Acc, k: KindIdx) => {
    const from = middle(a.first[k])
    const to = middle(a.last[k])
    if (from === null || to === null) return null
    return from === to ? minutesLabel(from) : `${minutesLabel(from)} to ${minutesLabel(to)}`
  }
  return [...all]
    .map(([who, a]): CrewRow => ({
      key: p.people[who].id ?? `${[...a.stores][0]}~${p.people[who].name}`,
      name: p.people[who].name,
      id: p.people[who].id,
      stores: list([...a.stores].sort((x, y) => x - y).map((s) => p.stores[s].name)),
      checks: a.checks,
      tasks: a.tasks,
      late: a.late,
      hours: [hours(a, 0), hours(a, 1)],
      most: [...a.most].map(([text, times]) => ({ text, times })).sort((x, y) => y.times - x.times || x.text.localeCompare(y.text)),
    }))
    .sort((a, b) => b.tasks - a.tasks || a.name.localeCompare(b.name))
}

/** The sentence beside the big number, in the parts the page colours. */
export function reportSentence(p: ReportPayload, v: ReportView): { lead: string; change: string; tone: "good" | "bad" | null; end: string; point: string } {
  const at = inStore(v, p)
  if (!v.share) return { lead: `No check was due${at} in the last ${v.range} days.`, change: "", tone: null, end: "", point: "" }
  const lead = `of tasks got done${at} in the last ${v.range} days`
  const top = v.rows[0]
  const point = !top
    ? v.left === 0 ? `Nothing was missed${at}.` : ""
    : top.task === null
      ? `${top.storeName} ${top.key.includes("~EVENING~") ? "Night" : "Morning"} ${top.title === "Never opened" ? "was not opened" : top.title === "Never sent" ? "was not sent" : "had nothing ticked"} ${top.n === 1 ? `on ${dayLabel(top.day)}` : `${top.n} times`}.`
      : `${top.title} slips most${v.store === null ? ` at ${top.storeName}` : ""}: ${top.n} of ${top.of} ${top.unit}.`
  const before = ` the ${v.range} days before.`
  if (v.prev === null) return { lead: `${lead}.`, change: "", tone: null, end: "", point }
  if (v.prev === v.share.pct) return { lead: `${lead}, the same as`, change: "", tone: null, end: before, point }
  const down = v.share.pct < v.prev
  return { lead: `${lead}, `, change: `${down ? "down" : "up"} from ${v.prev}%`, tone: down ? "bad" : "good", end: before, point }
}

// ─── The picked weekday ────────────────────────────────────────────────────

export type WeekPanel = {
  /** "Sunday night" */
  title: string
  done: number
  of: number
  left: number
  dates: Array<{ day: string; label: string; left: number }>
  /** "All 20 were at Hollywood.", said only over all stores. */
  where: string | null
  rows: SlipRow[]
}

export const weekTitle = (c: WeekCell) => `${LONG_DAY[c.weekday]} ${each(c.k, 1)}`

export function weekPanel(p: ReportPayload, v: ReportView, c: WeekCell): WeekPanel {
  const byDay = new Map<number, number>()
  const byStore = new Map<number, number>()
  for (const x of c.checks) {
    byDay.set(x.d, (byDay.get(x.d) ?? 0) + x.of - x.done)
    if (x.of > x.done) byStore.set(x.s, (byStore.get(x.s) ?? 0) + x.of - x.done)
  }
  const stores = [...byStore].sort((a, b) => b[1] - a[1])
  let where: string | null = null
  if (v.store === null && c.left > 0) {
    where = stores.length === 1
      ? c.left === 1 ? `It was at ${p.stores[stores[0][0]].name}.` : `All ${c.left} were at ${p.stores[stores[0][0]].name}.`
      : `${list(stores.map(([s, n]) => `${p.stores[s].name} left ${n}`))}.`
  }
  return {
    title: weekTitle(c),
    done: c.of - c.left,
    of: c.of,
    left: c.left,
    dates: [...byDay].sort((a, b) => b[0] - a[0]).map(([d, left]) => ({ day: dayOf(p, d), label: shortDate(dayOf(p, d)), left })),
    where,
    rows: slips(p, c.checks, sameWords(p)),
  }
}

// ─── The picked task ───────────────────────────────────────────────────────

export const TASK_DAYS = 14

export type TaskDayTile = {
  day: string
  weekday: string
  date: string
  /** "Sun Dec 13" */
  label: string
  tone: "ok" | "late" | "no" | "off"
  /** "Done 6:20 pm by Ana M." */
  what: string
  note: string | null
}

export type TaskView = {
  key: string
  title: string
  storeId: string
  store: string
  kind: CheckKindName
  k: KindIdx
  section: string
  /** The check nobody did any of, rather than one task. */
  whole: boolean
  /** Missed out of the checks it was on, in the range. */
  n: number
  of: number
  days: TaskDayTile[]
  done: number
  /** The day the panel opens on. */
  open: string
  who: Array<{ name: string; id: string | null; times: number }>
  usual: string | null
  /** Its checklist row, null when it is no longer on one. */
  itemId: string | null
  photo: boolean
}

/** One task (or a store's check as a whole) over its last 14 days, whatever range the page shows. `range` is what "missed 3 of 28" counts over; null counts the days drawn. Null when the payload has never seen it. */
export function taskView(p: ReportPayload, key: string, range: number | null): TaskView | null {
  const [storeId, kindName, ...rest] = key.split("~")
  const ref = rest.join("~")
  const s = p.stores.findIndex((x) => x.id === storeId)
  const k = KINDS.indexOf(kindName as CheckKindName)
  if (s < 0 || k < 0 || !ref) return null
  const whole = ref === NEVER
  const t = whole ? -1 : p.tasks.findIndex((x) => x.s === s && x.k === k && (x.id ?? x.text) === ref)
  if (!whole && t < 0) return null
  const task = whole ? null : p.tasks[t]
  const mine = p.checks.filter((c) => c.s === s && c.k === k)
  const byD = new Map(mine.map((c) => [c.d, c]))
  const offBy = new Map(p.off.filter((o) => o[0] === s && o[1] === k).map((o) => [o[2], OFF_WORDS[o[3]]]))
  const place = (c: ReportCheck) => (c.l < 0 ? -1 : p.lists[c.l].indexOf(t))

  // Today's check joins once it is finished; until then the last tile is yesterday's.
  const end = byD.has(0) || p.days <= TASK_DAYS ? 0 : 1
  const counts = (c: ReportCheck) => (range === null ? c.d >= end && c.d < end + TASK_DAYS : c.d < range)
  let n = 0
  let of = 0
  for (const c of mine) {
    if (!counts(c)) continue
    if (whole) {
      of += 1
      if (c.st === 3) n += 1
    } else if (!c.bare && place(c) >= 0) {
      of += 1
      if (!c.by || c.by[place(c)] === -1) n += 1
    }
  }

  const who = new Map<number, number>()
  const times: number[] = []
  let done = 0
  const days = Array.from({ length: TASK_DAYS }, (_, i): TaskDayTile & { whole: boolean } => {
    const d = end + TASK_DAYS - 1 - i
    const day = dayOf(p, d)
    const label = dayLabel(day)
    const base = { day, weekday: label.slice(0, 3), date: String(Number(day.slice(8))), label, note: null, whole: false }
    const c = byD.get(d)
    if (!c) return { ...base, tone: "off", what: offBy.get(d) ?? "No check that day" }
    const tick = (i: number) => (c.at && c.at[i] >= 0 ? ` ${minutesLabel(c.at[i])}` : "")
    if (c.st === 3) {
      if (!whole && place(c) < 0 && !c.bare && c.l >= 0) return { ...base, tone: "off", what: "Not on the list that day" }
      const opened = c.op ? `${list(c.op.map((x) => p.people[x].name))} opened the check, nothing ticked` : "Nobody opened the check"
      return { ...base, tone: "no", whole: true, what: c.done > 0 ? `Never sent, ${c.done} of ${c.of} ticked` : opened }
    }
    if (whole) {
      done += 1
      const last = Math.max(-1, ...(c.at ?? []))
      if (last >= 0) times.push(last)
      for (const x of new Set(c.by?.filter((b) => b >= 0))) who.set(x, (who.get(x) ?? 0) + 1)
      return { ...base, tone: c.st === 1 ? "late" : "ok", what: `Opened, ${c.done} of ${c.of} done${c.st === 1 ? ", late" : ""}` }
    }
    const at = place(c)
    if (at < 0) return { ...base, tone: "off", what: "Not on the list that day" }
    const wrote = c.notes?.find((x) => x[0] === at)
    const said = wrote ? `${wrote[1] >= 0 ? p.people[wrote[1]].name : "Crew"} wrote: ${wrote[2]}` : null
    if (c.by && c.by[at] !== -1) {
      done += 1
      const by = c.by[at]
      if (by >= 0) who.set(by, (who.get(by) ?? 0) + 1)
      if (c.at && c.at[at] >= 0) times.push(c.at[at])
      const late = c.late?.includes(at)
      return {
        ...base,
        tone: late ? "late" : "ok",
        what: `Done${tick(at)}${by >= 0 ? ` by ${p.people[by].name}` : ""}${late ? ", late" : ""}${c.ph?.includes(at) ? ", with a photo" : ""}`,
        note: said,
      }
    }
    const back = c.back?.find((x) => x[0] === at)
    if (back) return { ...base, tone: "no", what: "Photo sent back", note: back[1] ? `You wrote: ${back[1]}` : said }
    const there = [...new Set(c.by?.filter((b) => b >= 0))].map((b) => p.people[b].name)
    return { ...base, tone: "no", what: "Not done", note: said ?? (there.length > 0 ? `${list(there)} worked that check.` : null) }
  })
  const missed = days.filter((d) => d.tone === "no")
  const open = missed.filter((d) => whole || !d.whole).at(-1) ?? missed.at(-1) ?? days.filter((d) => d.tone !== "off").at(-1) ?? days[days.length - 1]
  const usual = middle(times)
  return {
    key,
    title: task ? task.text : neverTitle(mine.filter((c) => c.st === 3 && counts(c))),
    storeId,
    store: p.stores[s].name,
    kind: KINDS[k],
    k: k as KindIdx,
    section: task?.sec ?? "",
    whole,
    n,
    of,
    days: days.map(({ whole: _, ...d }) => d),
    done,
    open: open.day,
    who: [...who].map(([i, times]) => ({ ...p.people[i], times })).sort((a, b) => b.times - a.times || a.name.localeCompare(b.name)),
    usual: usual === null ? null : minutesLabel(usual),
    itemId: task?.id ?? null,
    photo: task?.photo ?? false,
  }
}
