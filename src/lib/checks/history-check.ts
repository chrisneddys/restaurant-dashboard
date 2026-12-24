import { prisma } from "@/lib/prisma"
import { currentMarks, loadCheckGrid, shortName, type GridCell, type GridStore } from "./data"
import type { CheckDetail, CheckTaskView } from "./history-view"
import { tickBurst } from "./insights"
import { clockLabel, laInstant, windowBounds, type CheckKindName } from "./time"

/**
 * One check in full, for the panel beside the calendar: what was not done,
 * who did the rest and when, the photos, the replay and, for a check nobody
 * did, who was on the schedule. Read through `loadCheckGrid`, so it agrees
 * with Today. Null when the store is not on the account.
 */
export async function loadCheckDetail(opts: {
  accountId: string
  storeId: string
  day: string
  kind: CheckKindName
  now: Date
  /** The caller knows nothing was done: read the schedule at the same time instead of after. */
  missed?: boolean
}): Promise<CheckDetail | null> {
  const early = opts.missed ? loadShifts(opts) : null
  const [store] = await loadCheckGrid({ accountId: opts.accountId, storeIds: [opts.storeId], fromDay: opts.day, toDay: opts.day, now: opts.now })
  const cell = store?.cells.find((c) => c.kind === opts.kind)
  if (!store || !cell) return null
  const shifts = cell.status === "missed" ? await (early ?? loadShifts(opts)) : []
  return checkDetail(store, cell, shifts, opts.now)
}

export type ShiftRow = {
  userId: number
  startTime: Date
  endTime: Date
  crewId: string | null
  firstName: string | null
  lastName: string | null
}

/** Everyone on the posted schedule that day, named from the crew list or, failing that, from Harri. */
async function loadShifts(opts: { accountId: string; storeId: string; day: string }): Promise<ShiftRow[]> {
  return prisma.$queryRaw<ShiftRow[]>`
    SELECT h."userId", h."startTime", h."endTime", c."id" AS "crewId",
      COALESCE(c."firstName", e."firstName") AS "firstName", COALESCE(c."lastName", e."lastName") AS "lastName"
    FROM "HarriShift" h
    JOIN "Store" st ON st."id" = h."storeId" AND st."accountId" = ${opts.accountId}
    LEFT JOIN "CrewMember" c ON c."storeId" = h."storeId" AND c."harriUserId" = h."userId"
    LEFT JOIN "HarriEmployee" e ON e."storeId" = h."storeId" AND e."userId" = h."userId"
    WHERE h."storeId" = ${opts.storeId} AND h."date" = ${opts.day}::date AND h."userId" IS NOT NULL AND NOT h."isVirtual"
    ORDER BY h."startTime", h."userId"`.catch(() => [])
}

/**
 * The people whose shift was this check's to do: most of the shift, or most
 * of the check's window, falls inside the other. A morning shift that runs an
 * hour into the night is not a night shift.
 */
export function onShift(shifts: ShiftRow[], opens: Date, closes: Date): CheckDetail["scheduled"] {
  const out = new Map<number, { row: ShiftRow; from: number; to: number }>()
  for (const s of shifts) {
    if (!s.firstName?.trim()) continue
    const from = s.startTime.getTime()
    const to = s.endTime.getTime()
    const both = Math.min(to, closes.getTime()) - Math.max(from, opens.getTime())
    if (both <= 0 || both * 2 < Math.min(to - from, closes.getTime() - opens.getTime())) continue
    const was = out.get(s.userId)
    out.set(s.userId, { row: s, from: Math.min(from, was?.from ?? from), to: Math.max(to, was?.to ?? to) })
  }
  const hour = (t: number) => clockLabel(new Date(t)).replace(":00", "")
  return [...out.values()].map(({ row, from, to }) => ({ name: shortName(row.firstName!, row.lastName), crewId: row.crewId, hours: `${hour(from)} to ${hour(to)}` }))
}

const REMOVED_DAY: Intl.DateTimeFormatOptions = { timeZone: "America/Los_Angeles", month: "short", day: "numeric" }

export function checkDetail(store: GridStore, cell: GridCell, shifts: ShiftRow[], now: Date): CheckDetail {
  const b = windowBounds(cell.day, store.templates.find((t) => t.kind === cell.kind)!)
  const due = b.due.getTime()
  const sub = cell.submission
  const latest = currentMarks(cell.marks)
  const standing = [...latest.values()].filter((m) => m.done)
  const crewId = new Map(cell.marks.flatMap((m) => (m.crewMemberId ? [[m.crewName, m.crewMemberId] as const] : [])))

  // The record when there is one, else the ticks that stand.
  const tasks = sub
    ? sub.tasks
    : standing.map((m) => ({ itemId: m.itemId, section: m.sectionName, item: m.itemText, done: true, note: m.note, by: m.crewName, at: m.at, photo: m.hasPhoto }))
  const notDone: CheckDetail["notDone"] = []
  const sections: CheckDetail["sections"] = []
  for (const t of tasks) {
    let sec = sections.find((s) => s.name === t.section)
    if (!sec) sections.push((sec = { name: t.section, total: 0, done: [] }))
    sec.total += 1
    if (!t.done) {
      notDone.push({ item: t.item, itemId: t.itemId ?? null, section: t.section, note: t.note })
      continue
    }
    const task: CheckTaskView = {
      item: t.item,
      itemId: t.itemId ?? null,
      by: t.by,
      crewId: (t.itemId && t.by && latest.get(t.itemId)?.crewName === t.by && latest.get(t.itemId)?.crewMemberId) || (t.by && crewId.get(t.by)) || null,
      at: t.at ? clockLabel(t.at) : null,
      late: Boolean(t.at && t.at.getTime() > due),
      note: t.note,
    }
    sec.done.push(task)
  }

  // Each task's photo, plus any the owner sent back since, so a redo stays in view.
  const withPhoto = [...standing, ...cell.marks.filter((m) => m.review === "redo" && latest.get(m.itemId) !== m)]
    .filter((m) => m.hasPhoto)
    // By time, so one sent back keeps its place.
    .sort((a, b) => a.at.getTime() - b.at.getTime())
  const gone = cell.marks.length > 0 ? withPhoto.flatMap((m) => (m.photoGoneAt ? [m.photoGoneAt] : [])) : (sub?.photos ?? []).flatMap((p) => (p.purgedAt ? [p.purgedAt] : []))

  const log: CheckDetail["log"] = cell.marks.map((m) => ({ id: m.id, at: clockLabel(m.at), by: m.crewName, text: m.itemText, undone: !m.done, note: m.note }))
  if (sub) log.push({ id: sub.id, at: clockLabel(sub.submittedAt), by: sub.autoClosed ? "" : sub.crewName, text: sub.autoClosed ? "Closed itself" : "Sent", undone: false, note: null })

  return {
    storeId: store.id,
    day: cell.day,
    kind: cell.kind,
    notDone,
    sections: sections.filter((s) => s.done.length > 0),
    scheduled: cell.status === "missed" ? onShift(shifts, b.opens, b.closes) : [],
    photos: withPhoto
      .filter((m) => !m.photoGoneAt)
      .map((m) => ({ id: m.id, itemId: m.itemId, task: m.itemText, by: m.crewName, at: clockLabel(m.at), review: m.review, reviewNote: m.reviewNote })),
    oldPhotos: cell.marks.length > 0 ? [] : (sub?.photos ?? []).filter((p) => !p.purgedAt).map((p) => ({ id: p.id, section: p.sectionName })),
    photosRemoved: gone.length > 0 ? { count: gone.length, on: new Date(Math.max(...gone.map((d) => d.getTime()))).toLocaleDateString("en-US", REMOVED_DAY) } : null,
    replay: replayOf(cell, tasks, b.submitFrom, b.due, b.closes),
    log,
    asOf: now.getTime(),
  }
}

/**
 * Turns a time into minutes on the wall clock after the day's midnight, to a
 * tenth. Made once per check, as reading the time zone is the slow part; a
 * second look is needed only on the two nights a year the clocks change.
 */
export function minutesOf(day: string): (at: Date) => number {
  const since = (at: Date, min: number) => (at.getTime() - laInstant(day, min).getTime()) / 60_000
  const noon = laInstant(day, 720).getTime()
  const plain = laInstant(day, 2160).getTime() - noon === 86_400_000
  return (at) => {
    const near = 720 + (at.getTime() - noon) / 60_000
    return Math.floor((plain ? near : Math.floor(near) + since(at, Math.floor(near))) * 10) / 10
  }
}

function replayOf(
  cell: GridCell,
  tasks: Array<{ item: string; itemId?: string | null; done: boolean; by: string | null; at: Date | null }>,
  submitFrom: Date,
  due: Date,
  closes: Date,
): CheckDetail["replay"] {
  const standing = [...currentMarks(cell.marks).values()].filter((m) => m.done)
  const ticks = (standing.length > 0
    ? standing.map((m) => ({ at: m.at, by: m.crewName, item: m.itemText, itemId: m.itemId }))
    : // A record with no ticks behind it still knows who did each task and when.
      tasks.flatMap((t) => (t.done && t.at ? [{ at: t.at, by: t.by ?? "Crew", item: t.item, itemId: t.itemId ?? t.item }] : []))
  ).sort((a, b) => a.at.getTime() - b.at.getTime())
  if (ticks.length === 0) return null
  const min = minutesOf(cell.day)
  // A quarter hour of air on each side, so the first and last ticks are not on the edge.
  const from = Math.min(min(ticks[0].at), min(submitFrom)) - 15
  const to = Math.max(min(ticks[ticks.length - 1].at), min(closes)) + 15
  const burst = tickBurst(cell.marks)
  return {
    from: Math.floor(from),
    to: Math.ceil(to),
    due: min(due),
    ticks: ticks.map((t) => ({ m: min(t.at), by: t.by, item: t.item, itemId: t.itemId })),
    rush: burst ? { count: burst.count, minutes: Math.max(1, Math.ceil((burst.to.getTime() - burst.from.getTime()) / 60_000)), by: burst.by } : null,
  }
}
