import { currentMarks, type GridStore } from "./data"
import { clockLabel, dueAtFor, laInstant, minutesLabel, weekdayOf, type CheckKindName } from "./time"

/**
 * One task on one store's check, day by day. Read off the same grid as
 * History and the report, so a day here says what those pages say about it.
 * Pure over the grid.
 */

export type TaskDayState = "done" | "late" | "missed" | "not_yet" | "off"

export type TaskDay = {
  day: string
  state: TaskDayState
  by: string | null
  /** The person's crew row, when the tick names one. */
  crewId: string | null
  at: Date | null
  note: string | null
  photo: boolean
  /** Everyone who ticked anything on that check: who was there when it was missed. */
  people: string[]
}

export type TaskHistory = {
  /** The task's words as they were last seen. */
  text: string
  section: string
  itemId: string | null
  days: TaskDay[]
}

export function taskHistory(store: GridStore, kind: CheckKindName, item: string): TaskHistory | null {
  const window = store.templates.find((t) => t.kind === kind)
  if (!window) return null
  const cells = store.cells.filter((c) => c.kind === kind)

  // The link carries the task's id, or its words on records that had no id.
  // Either one finds the other, so a reworded task stays one task.
  const ids = new Set<string>([item])
  const texts = new Set<string>([item])
  const learn = (id: string | null | undefined, text: string) => {
    if ((id && ids.has(id)) || texts.has(text)) {
      if (id) ids.add(id)
      texts.add(text)
    }
  }
  for (let pass = 0; pass < 2; pass += 1) {
    for (const c of cells) {
      c.submission?.tasks.forEach((t) => learn(t.itemId, t.item))
      c.marks.forEach((m) => learn(m.itemId, m.itemText))
    }
  }

  let text: string | null = null
  let section = ""
  let itemId: string | null = null
  const days = cells.map((c): TaskDay => {
    const task = c.submission?.tasks.find((t) => (t.itemId && ids.has(t.itemId)) || texts.has(t.item)) ?? null
    const mark = [...currentMarks(c.marks).values()].find((m) => ids.has(m.itemId) || texts.has(m.itemText)) ?? null
    if (task || mark) {
      text = task?.item ?? mark!.itemText
      section = task?.section ?? mark!.sectionName
      itemId = task?.itemId ?? mark?.itemId ?? itemId
    }
    const at = task?.at ?? (mark?.done ? mark.at : null)
    const base = {
      day: c.day,
      by: task?.by ?? (mark?.done ? mark.crewName : null),
      crewId: mark?.done ? (mark.crewMemberId ?? null) : null,
      at,
      note: task?.note ?? mark?.note ?? null,
      photo: Boolean(task?.photo || mark?.hasPhoto),
      people: c.people,
    }
    if (c.status === "off" || c.status === "closed" || c.status === "paused" || c.status === "before" || c.status === "upcoming") {
      return { ...base, state: "off" }
    }
    const done = task ? task.done : Boolean(mark?.done)
    if (done) {
      const due = laInstant(c.day, dueAtFor(c.day, window)).getTime()
      return { ...base, state: at !== null && at.getTime() > due ? "late" : "done" }
    }
    if (c.status === "open") return { ...base, state: "not_yet" }
    // A record that does not hold the task: it was not on the list that day.
    if (c.submission && !task) return { ...base, state: "off" }
    // Nobody did it. A day with no record at all counts only if the task is
    // known from another day; `text` below decides that.
    return { ...base, state: "missed" }
  })
  return text === null ? null : { text, section, itemId, days }
}

export type TaskSummary = {
  sentence: string
  done: number
  late: number
  missed: number
  counted: number
  usual: string | null
  who: Array<{ name: string; crewId: string | null; times: number }>
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

export function summarizeTask(h: TaskHistory, kind: CheckKindName): TaskSummary {
  const unit = kind === "EVENING" ? ["night", "nights"] : ["morning", "mornings"]
  const missed = h.days.filter((d) => d.state === "missed")
  const late = h.days.filter((d) => d.state === "late")
  const did = h.days.filter((d) => d.state === "done" || d.state === "late")
  const counted = did.length + missed.length

  let sentence: string
  if (counted === 0) sentence = "It hasn’t come up in these two weeks."
  else if (missed.length === 0) sentence = `Done every one of the last ${plural(counted, unit[0], unit[1])}.`
  else {
    sentence = `Missed ${missed.length} of the last ${plural(counted, unit[0], unit[1])}`
    const on = [...new Set(missed.map((d) => weekdayOf(d.day)))]
    if (missed.length > 1 && on.length <= 2) sentence += `, each time on a ${on.map((w) => WEEKDAYS[w]).join(" or ")}`
    sentence += "."
  }
  if (late.length > 0) sentence += ` ${late.length === 1 ? "Once" : late.length === 2 ? "Twice" : `${late.length} times`} it was done late.`

  // The middle tick time, counted from the business day's midnight so a tick
  // at 12:40 am sits after one at 11 pm.
  const mins = did.flatMap((d) => (d.at ? [Math.round((d.at.getTime() - laInstant(d.day, 0).getTime()) / 60_000)] : [])).sort((a, b) => a - b)
  const who = new Map<string, { name: string; crewId: string | null; times: number }>()
  for (const d of did) {
    if (!d.by) continue
    const w = who.get(d.by) ?? { name: d.by, crewId: null, times: 0 }
    w.times += 1
    w.crewId ??= d.crewId
    who.set(d.by, w)
  }
  return {
    sentence,
    done: did.length,
    late: late.length,
    missed: missed.length,
    counted,
    usual: mins.length > 0 ? minutesLabel(mins[Math.floor(mins.length / 2)]) : null,
    who: [...who.values()].sort((a, b) => b.times - a.times || a.name.localeCompare(b.name)),
  }
}

/** "Maria L., 10:48 pm" and the note, or who was there when it was missed. */
export function taskDayWords(d: TaskDay): string {
  if (d.state === "missed") return d.people.length > 0 ? `${d.people.join(", ")} worked that check` : "Nobody ticked anything on that check"
  if (d.state === "not_yet") return "Not ticked yet"
  if (d.state === "off") return "Not on the list that day"
  const who = [d.by, d.at ? clockLabel(d.at) : null].filter(Boolean).join(", ")
  return d.note ? `${who}: “${d.note}”` : who || "Done"
}

