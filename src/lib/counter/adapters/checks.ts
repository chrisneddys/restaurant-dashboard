import { parseIsoDay } from "@/lib/counter/date-range"
import { getAccountStores } from "@/lib/account-stores"
import QRCode from "qrcode"
import { prisma } from "@/lib/prisma"
import { loadCheckGrid, shortName, type GridCell, type GridStore } from "@/lib/checks/data"
import { recordCheckAlerts } from "@/lib/checks/missed-alerts"
import { checkLink } from "@/lib/checks/crew"
import { shortStoreName } from "@/lib/checks/names"
import { checkDayFor, loadOwnerChats } from "@/lib/checks/messages"
import { extraSectionName, type OwnerCheckChat } from "@/lib/checks/message-types"
import { emailConfigured } from "@/lib/checks/email"
import { DEFAULT_TEMPLATES } from "@/lib/checks/defaults"
import { ensureCheckSetup } from "@/lib/checks/setup"
import { countsToward, onTimeRate, type CellStatus } from "@/lib/checks/status"
import { plural } from "@/lib/counter/format"
import { checkReport, taskShare, tickBurst, tickTimeline, type CheckReportFigures, type Timeline } from "@/lib/checks/insights"
import {
  addDays,
  CHECK_KINDS,
  CHECK_LABEL,
  clockLabel,
  dayLabel,
  dayToDb,
  dbToDay,
  durationLabel,
  minutesLabel,
  windowOverrides,
  windowRange,
  windowSummary,
  tileDay,
  visibleDay,
  todayLA,
  weekdayOf,
  windowBounds,
  WINDOW_SELECT,
  type CheckKindName,
} from "@/lib/checks/time"
import { byDay, SCHEDULE_MARGIN_DAYS, unscheduledDays } from "@/lib/checks/closed-days"
import { classify, guardSection, type StreamedSections } from "./types"
import type { SectionData } from "@/lib/counter/section-data"

/**
 * Store checks — the five owner tabs (Today, History, Checklists, Crew & PINs,
 * QR posters). Every query is scoped by `accountId`, the tenancy boundary;
 * the per-cell status comes from `cellStatus` in `src/lib/checks/status.ts`
 * through `loadCheckGrid`, the one place that decides on time / late / missed.
 */

export type StoreOption = { id: string; name: string }

async function accountStores(accountId: string): Promise<StoreOption[]> {
  // The request's one store read (`@/lib/account-stores`): active, by name.
  // Only id and name are used, so a store's check code written during this
  // render (`ensureCheckSetup`) is not read from here.
  return (await getAccountStores(accountId)).map(({ id, name }) => ({ id, name }))
}

function pickStore(stores: StoreOption[], requested: string | undefined): StoreOption | null {
  return stores.find((s) => s.id === requested) ?? stores[0] ?? null
}

export type TaskLine = {
  /** The checklist task, or for an extra task its message. Null on records from before 2026-11-11. */
  itemId: string | null
  item: string
  done: boolean
  by: string | null
  at: string | null
  late: boolean
  note: string | null
  photo: boolean
  /** The photo still kept for it, served by /api/checks/mark-photo/<id>. */
  photoId: string | null
}
export type TaskSection = { section: string; items: TaskLine[] }

export type CellView = {
  kind: CheckKindName
  day: string
  status: CellStatus
  /** "On time", "Late, 12 min", "Missed", "Open", "Opens 9:00 pm", "Closed", "Off". */
  label: string
  /** "9:41 am · Maria G." or a progress line for an open check. */
  meta: string | null
  photos: Array<{ id: string; section: string }>
  flags: Array<{ section: string; item: string; note: string }>
  /** 0..1 of the window used, for an open check. */
  progress: number | null
  started: string | null
  submittedAt: string | null
  startedAt: string | null
  by: string | null
  dueLabel: string
  /** Tasks done out of the list, live for a check in progress. */
  done: number
  total: number
  /** Everyone who ticked a task or submitted. */
  people: string[]
  /** The check closed itself when its window ended; nobody pressed Submit. */
  autoClosed: boolean
  /** Tasks nobody ticked before it closed, in list order. */
  missed: Array<{ section: string; item: string }>
  /** Went wrong: missed, some tasks missed, or late. Worked out here so pages never read `status`. */
  problem: boolean
  /** Counts toward the record (sent, closed or missed), so it is in a day's total. */
  counted: boolean
  /** "9 tasks ticked 1:10–1:13 am by Jose M." when one person ticked many at once. */
  burst: string | null
  /** When the ticks happened, against the due time. */
  timeline: Timeline | null
  /** The record, task by task, by section. Empty while a check is still open. */
  tasks: TaskSection[]
  /** The list as crew see it now, in list order, for the check on Today's page that has no record yet. Null otherwise. */
  plan: TaskSection[] | null
  /** Each task's standing photo, with the owner's look at it. */
  markPhotos: Array<{ id: string; task: string; by: string; at: string; review: "ok" | "redo" | null; reviewNote: string | null }>
  /**
   * Photos this check had that the retention job has since deleted to save
   * space, with the day it happened ("Nov 27"). Null when none. Their tasks
   * still count as done with a photo; only the picture is gone.
   */
  photosRemoved: { count: number; on: string } | null
  /** Open now: crew can still tick and submit it. */
  live: boolean
  /** Open past its due time. */
  overdue: boolean
  /** The Today tile, worked out here so the page never reads `status`. */
  tile: { tone: "ok" | "miss" | "open" | null; headline: string; sub: string | null; meta: string | null; bar: boolean }
  /** Every tick, untick and note, oldest first, then the submit. */
  log: Array<{
    id: string
    at: string
    by: string
    text: string
    /** "done", "undone", "note", "submitted" (crew pressed Submit) or "closed" (it closed itself). */
    action: "done" | "undone" | "note" | "submitted" | "closed"
    note: string | null
    /** The mark's photo, served by /api/checks/mark-photo/<id>. */
    photo: boolean
    /** It had a photo, since deleted to save space. */
    photoGone: boolean
  }>
}

function cellView(store: GridStore, cell: GridCell, now: Date, plan: TaskSection[] | null = null): CellView {
  const tpl = store.templates.find((t) => t.kind === cell.kind)!
  const b = windowBounds(cell.day, tpl)
  const sub = cell.submission
  let label: string
  let meta: string | null = null
  let progress: number | null = null
  const log: CellView["log"] = cell.marks.map((m) => ({
    id: m.id,
    at: clockLabel(m.at),
    by: m.crewName,
    text: m.itemText,
    action: !m.done ? "undone" : m.note ? "note" : "done",
    note: m.note,
    photo: m.hasPhoto && !m.photoGoneAt,
    photoGone: m.hasPhoto && Boolean(m.photoGoneAt),
  }))
  if (sub) {
    log.push(
      sub.autoClosed
        ? { id: sub.id, at: clockLabel(sub.submittedAt), by: "", text: closedLine(sub), action: "closed", note: null, photo: false, photoGone: false }
        : { id: sub.id, at: clockLabel(sub.submittedAt), by: sub.crewName, text: "Submitted", action: "submitted", note: null, photo: false, photoGone: false },
    )
  }
  switch (cell.status) {
    case "on_time":
      label = "On time"
      break
    case "late":
      label = `Late, ${durationLabel((sub?.lateMinutes ?? 0) * 60_000)}`
      break
    case "partial":
      label = `${cell.done} of ${cell.total} done`
      break
    case "missed":
      label = "Missed"
      meta = sub?.autoClosed ? "Nothing was ticked" : `Due ${clockLabel(b.due)} · nobody submitted`
      break
    case "closed":
      label = store.preOpen ? "Not open yet" : "Store closed"
      break
    case "off":
      label = "Switched off"
      break
    case "before":
      label = "Before checks began"
      break
    case "paused":
      label = "Paused for training"
      meta = cell.done > 0 ? `Practice: ${cell.done} of ${cell.total} ticked` : null
      break
    case "upcoming":
      label = `Opens ${clockLabel(b.opens)}`
      break
    case "open": {
      const t = now.getTime()
      progress = cell.total > 0 ? cell.done / cell.total : 0
      if (t < b.submitFrom.getTime()) {
        label = `${cell.done} of ${cell.total} done`
        meta = `Submit opens ${clockLabel(b.submitFrom)}`
      } else if (t <= b.due.getTime()) {
        label = `${cell.done} of ${cell.total} · not sent`
        meta = `Closes ${clockLabel(b.due)} · ${durationLabel(b.due.getTime() - t)} left`
      } else {
        label = "Overdue"
        meta = `Late now · takes it until ${clockLabel(b.closes)}`
      }
      break
    }
  }
  // The record the app wrote by itself, on a day the owner then marked closed.
  const moot = cell.status === "closed" && Boolean(sub?.autoClosed)
  if (sub && !moot) {
    meta = sub.autoClosed
      ? `Closed itself ${clockLabel(sub.submittedAt)}${sub.missed.length > 0 ? ` · ${sub.missed.length} missed` : ""}`
      : `${clockLabel(sub.submittedAt)} · ${sub.crewName}`
  }
  const sent = cell.status === "on_time" || cell.status === "late"
  const short = cell.status === "partial" || (cell.status === "missed" && Boolean(sub))
  const live = cell.status === "open"
  const tile: CellView["tile"] = {
    tone: sent ? "ok" : cell.status === "missed" || cell.status === "partial" ? "miss" : live ? "open" : null,
    headline: sent && sub
      ? sub.autoClosed ? `All ${cell.total} done` : `Sent ${clockLabel(sub.submittedAt)}`
      : cell.status === "partial"
        ? `${sub?.missed.length ?? 0} missed`
        : cell.status === "paused" ? "Paused" : label,
    sub: short
      ? missedPreview(sub?.missed ?? [])
      : sent
      ? cell.people.join(", ") || sub?.crewName || null
      : live
        ? cell.people.length > 0
          ? `On it: ${cell.people.join(", ")}`
          : "Nobody has started"
        : null,
    meta: sent ? null : meta,
    bar: live && progress !== null,
  }
  return {
    kind: cell.kind,
    day: cell.day,
    status: cell.status,
    label,
    meta,
    photos: sub?.photos.filter((p) => !p.purgedAt).map((p) => ({ id: p.id, section: p.sectionName })) ?? [],
    flags: sub?.flags ?? [],
    progress,
    started: !sub && cell.startedBy ? `${cell.startedBy.name} started ${clockLabel(cell.startedBy.at)}` : null,
    submittedAt: sub ? clockLabel(sub.submittedAt) : null,
    startedAt: sub?.startedAt ? clockLabel(sub.startedAt) : null,
    by: sub && !sub.autoClosed ? sub.crewName : null,
    dueLabel: clockLabel(b.due),
    done: cell.done,
    total: cell.total,
    people: cell.people,
    autoClosed: Boolean(sub?.autoClosed),
    missed: moot ? [] : (sub?.missed ?? []),
    problem: cell.status === "missed" || cell.status === "partial" || cell.status === "late",
    counted: countsToward(cell.status) !== null,
    burst: burstLine(cell),
    timeline: tickTimeline(cell.day, tpl, cell.marks),
    tasks: recordBySection(cell, b.due.getTime()),
    plan: sub ? null : plan,
    markPhotos: [...currentMarksOf(cell)]
      .filter((m) => m.done && m.hasPhoto && !m.photoGoneAt)
      .map((m) => ({ id: m.id, task: m.itemText, by: m.crewName, at: clockLabel(m.at), review: m.review, reviewNote: m.reviewNote })),
    photosRemoved: removedPhotos(cell),
    live,
    overdue: live && now.getTime() > b.due.getTime(),
    tile,
    log,
  }
}

const REMOVED_DAY: Intl.DateTimeFormatOptions = { timeZone: "America/Los_Angeles", month: "short", day: "numeric" }

/**
 * The check's photos the retention job deleted: the standing task photos, or
 * for a check from before per-task photos, its section photos.
 */
function removedPhotos(cell: GridCell): CellView["photosRemoved"] {
  const fromMarks = [...currentMarksOf(cell)].filter((m) => m.done && m.hasPhoto && m.photoGoneAt).map((m) => m.photoGoneAt!)
  const dates =
    cell.marks.length > 0
      ? fromMarks
      : (cell.submission?.photos ?? []).filter((p) => p.purgedAt).map((p) => p.purgedAt!)
  if (dates.length === 0) return null
  const last = new Date(Math.max(...dates.map((d) => d.getTime())))
  return { count: dates.length, on: last.toLocaleDateString("en-US", REMOVED_DAY) }
}

/** The latest mark per task, plus any photo the owner sent back since (so a redo stays visible). */
function currentMarksOf(cell: GridCell) {
  const latest = new Map<string, GridCell["marks"][number]>()
  for (const m of cell.marks) latest.set(m.itemId, m)
  const sentBack = cell.marks.filter((m) => m.review === "redo" && latest.get(m.itemId) !== m)
  return [...latest.values(), ...sentBack.map((m) => ({ ...m, done: true }))]
}

function burstLine(cell: GridCell): string | null {
  const b = tickBurst(cell.marks)
  if (!b) return null
  const from = clockLabel(b.from)
  const to = clockLabel(b.to)
  return `${b.count} tasks ticked ${from === to ? `at ${from}` : `${from}–${to}`} by ${b.by}`
}

function recordBySection(cell: GridCell, due: number): CellView["tasks"] {
  const out: CellView["tasks"] = []
  const kept = new Map(cell.marks.filter((m) => m.done && m.hasPhoto && !m.photoGoneAt).map((m) => [m.itemId, m.id]))
  for (const t of cell.submission?.tasks ?? []) {
    let sec = out.find((s) => s.section === t.section)
    if (!sec) {
      sec = { section: t.section, items: [] }
      out.push(sec)
    }
    sec.items.push({
      itemId: t.itemId ?? null,
      item: t.item,
      done: t.done,
      by: t.by,
      at: t.at ? clockLabel(t.at) : null,
      late: Boolean(t.done && t.at && t.at.getTime() > due),
      note: t.note,
      photo: t.photo,
      photoId: (t.done && t.itemId && kept.get(t.itemId)) || null,
    })
  }
  // Missed first in each section, as the owner reads it.
  for (const s of out) s.items.sort((a, b) => Number(a.done) - Number(b.done))
  return out
}

/** "Closed itself · 18 of 21 done" for the log's last line. */
function closedLine(sub: NonNullable<GridCell["submission"]>): string {
  if (sub.done === 0) return "Closed itself · nothing ticked"
  if (sub.missed.length === 0) return `Closed itself · all ${sub.total} done`
  return `Closed itself · ${sub.done} of ${sub.total} done`
}

/** "Mop floors, Wipe soda machine +1 more" */
function missedPreview(missed: Array<{ item: string }>): string | null {
  if (missed.length === 0) return null
  const shown = missed.slice(0, 2).map((m) => m.item).join(", ")
  return missed.length > 2 ? `${shown} +${missed.length - 2} more` : shown
}

// ─── Today ──────────────────────────────────────────────────────────────────

/** One day, "Fri Dec 25", and the stores it holds for: "Glendale and Van Nuys". */
export type ClosedDayRow = { day: string; label: string; names: string; storeIds: string[] }

/** How many days ahead the schedule is checked for a day nobody works. */
const OFFER_DAYS = 7

/**
 * One day on the strip. `tone` is worked out here, so the page never reads
 * `status`: something is open now, a check was missed or cut short, one came
 * late, all sent on time, or (null) nothing was due.
 */
export type TodayDay = { day: string; top: string; date: number; tone: "now" | "bad" | "late" | "ok" | null; sentence: string }

export type TodayData = {
  day: string
  columns: Array<{ kind: CheckKindName; label: string; window: string }>
  stores: Array<{
    id: string
    name: string
    preOpen: boolean
    /** "Paused since Tue 2:15 pm" while the owner trains crew, else null. */
    paused: string | null
    rate7: number | null
    closedToday: boolean
    cells: Array<CellView | null>
    /** One conversation per check, in the same order as `cells`. */
    chats: OwnerCheckChat[]
    /** Per check: the day a message sent now is for, and how to say it ("tonight's Night check"). */
    writesTo: Array<{ day: string; label: string }>
    /** The last seven days, oldest first, one cell per check. */
    week: Array<{ day: string; top: string; cells: Array<CellView | null> }>
  }>
  /** The last seven days, oldest first: the strip, and what each day comes to in a sentence. */
  days: TodayDay[]
  /** Days a store is shut, set ahead: what is marked, and days the schedule suggests. */
  closedDays: {
    /** Coming days marked closed, after today. */
    set: ClosedDayRow[]
    /** Days with nobody on the posted schedule and not marked yet, a week ahead. */
    offers: ClosedDayRow[]
    stores: StoreOption[]
    /** The first and last day the form takes. */
    min: string
    max: string
  }
  /** Missed checks yesterday and today, folded into one summary. */
  missed: {
    count: number
    /** "Hollywood: Wed morning, Wed night. Van Nuys: Wed night." */
    line: string
    days: Array<{ day: string; label: string }>
    stores: Array<{ id: string; name: string; cells: Array<{ day: string; kind: CheckKindName; status: CellStatus; label: string }> }>
  } | null
}

export type TodaySections = { today: SectionData<TodayData> }

export function getChecksTodaySectionPromises(opts: { accountId: string; userId: string; now?: Date }): StreamedSections<TodaySections> {
  const now = opts.now ?? new Date()
  return {
    today: guardSection(
      classify(async () => {
        const today = todayLA(now)
        // Eight days back: yesterday is compared with the same night a week before.
        const storeIds = (await getAccountStores(opts.accountId)).map((s) => s.id)
        const [grid, ahead, chats, lists] = await Promise.all([
          loadCheckGrid({ accountId: opts.accountId, fromDay: addDays(today, -8), toDay: today, now }),
          loadDaysAhead(opts.accountId, today),
          loadOwnerChats({ accountId: opts.accountId, userId: opts.userId, storeIds, now }),
          loadLists(opts.accountId, storeIds),
        ])
        // Keep Needs you in step with what this page is about to show.
        await recordCheckAlerts({ accountId: opts.accountId, now, days: 2, grid }).catch(() => undefined)

        const columns = CHECK_KINDS.map((kind) => {
          const t = grid.flatMap((s) => s.templates).find((x) => x.kind === kind)
          return {
            kind,
            label: CHECK_LABEL[kind].en,
            window: t ? windowSummary(t) : "",
          }
        })
        const yesterday = addDays(today, -1)
        const recent = [yesterday, today]
        const short = (day: string, kind: CheckKindName) =>
          `${new Date(`${day}T12:00:00.000Z`).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "short" })} ${CHECK_LABEL[kind].en.toLowerCase()}`
        const missedParts: string[] = []
        let missedCount = 0
        for (const s of grid) {
          const m = s.cells.filter((c) => (c.status === "missed" || c.status === "partial") && recent.includes(c.day))
          if (m.length === 0) continue
          missedCount += m.length
          missedParts.push(
            `${shortStoreName(s.name)}: ${m
              .map((c) => (c.status === "partial" ? `${short(c.day, c.kind)} (${c.submission?.missed.length ?? 0} tasks missed)` : short(c.day, c.kind)))
              .join(", ")}.`,
          )
        }
        const missed: TodayData["missed"] = missedCount === 0
          ? null
          : {
              count: missedCount,
              line: missedParts.join(" "),
              days: recent.map((d) => ({ day: d, label: d === today ? "Today" : "Yesterday" })),
              stores: grid.filter((s) => !s.preOpen).map((s) => ({
                id: s.id,
                name: s.name,
                cells: recent.flatMap((day) =>
                  CHECK_KINDS.flatMap((kind) => {
                    const c = s.cells.find((x) => x.day === day && x.kind === kind)
                    return c ? [{ day, kind, status: c.status, label: short(day, kind) }] : []
                  }),
                ),
              })),
            }
        const planFor = (storeId: string, cell: GridCell) =>
          openPlan(cell, lists.filter((l) => l.storeId === storeId && l.kind === cell.kind), chats.find((c) => c.storeId === storeId && c.kind === cell.kind))
        const weekDays: string[] = []
        for (let d = addDays(today, -6); d <= today; d = addDays(d, 1)) weekDays.push(d)
        return {
          day: today,
          columns,
          days: weekDays.map((day) => dayView(grid, day, today)),
          missed,
          closedDays: closedDaysView(grid, ahead, today),
          stores: grid.map((s) => {
            const week = weekDays.map((day) => ({
              day,
              top: weekdayShort(day),
              cells: CHECK_KINDS.map((kind) => {
                const c = s.cells.find((x) => x.day === day && x.kind === kind)
                // Last night's check is still being ticked after midnight.
                return c ? cellView(s, c, now, day === today || c.status === "open" ? planFor(s.id, c) : null) : null
              }),
            }))
            return {
              id: s.id,
              name: s.name,
              preOpen: s.preOpen,
              paused: s.pausedSince
                ? `Paused since ${dayLabel(todayLA(s.pausedSince))} ${clockLabel(s.pausedSince)}`
                : null,
              closedToday: s.closedDays.includes(today),
              chats: CHECK_KINDS.map(
                (kind) => chats.find((c) => c.storeId === s.id && c.kind === kind) ?? { storeId: s.id, kind, messages: [], reads: [], unread: 0 },
              ),
              writesTo: CHECK_KINDS.map((kind) => {
                const tpl = s.templates.find((t) => t.kind === kind)
                const gone = new Set([
                  ...s.cells.filter((c) => c.kind === kind && c.submission).map((c) => c.day),
                  ...s.closedDays,
                  ...ahead.closed.filter((c) => c.storeId === s.id).map((c) => c.day),
                ])
                const day = tpl ? checkDayFor(tpl, gone, now) : today
                return { day, label: writesToLabel(kind, day, today, tpl ? visibleDay(tpl, now) === day : false) }
              }),
              week,
              rate7: onTimeRate(s.cells.filter((c) => c.day !== today || c.status !== "open").map((c) => c.status)),
              // The check that is going now: last night's Night until its window
              // closes after midnight. The same objects as `week`, so the page
              // is sent each one once.
              cells: CHECK_KINDS.map((kind, i) => {
                const tpl = s.templates.find((t) => t.kind === kind)
                const day = tpl ? tileDay(tpl, now) : today
                return week.find((w) => w.day === day)?.cells[i] ?? null
              }),
            }
          }),
        }
      }, { retryAction: "checks.today", isEmpty: (d) => d.stores.length === 0, emptyReason: "no_stores" }),
      "checks.today",
    ),
  }
}

/** Every check's list as it stands now, one read for all stores. */
async function loadLists(accountId: string, storeIds: string[]) {
  const rows = await prisma.checkSection.findMany({
    where: { enabled: true, template: { storeId: { in: storeIds }, store: { accountId } } },
    orderBy: { position: "asc" },
    select: {
      nameEn: true,
      template: { select: { storeId: true, kind: true } },
      items: { orderBy: { position: "asc" }, select: { id: true, textEn: true } },
    },
  })
  return rows.map((r) => ({ storeId: r.template.storeId, kind: r.template.kind as CheckKindName, section: r.nameEn, items: r.items.map((i) => ({ id: i.id, text: i.textEn })) }))
}

/** A check still to be sent, task by task as crew see it: that day's extra tasks first, then the list. */
function openPlan(
  cell: GridCell,
  lists: Array<{ section: string; items: Array<{ id: string; text: string }> }>,
  chat: OwnerCheckChat | undefined,
): TaskSection[] {
  const marks = new Map(cell.marks.map((m) => [m.itemId, m]))
  const line = (id: string, text: string): TaskLine => {
    const m = marks.get(id)
    const done = Boolean(m?.done)
    return {
      itemId: id,
      item: text,
      done,
      by: done ? m!.crewName : null,
      at: done ? clockLabel(m!.at) : null,
      late: false,
      note: m?.note ?? null,
      photo: Boolean(done && m!.hasPhoto),
      photoId: done && m!.hasPhoto && !m!.photoGoneAt ? m!.id : null,
    }
  }
  const extras = (chat?.messages ?? []).filter((m) => m.extra && m.day === cell.day)
  return [
    ...(extras.length > 0
      ? [{ section: extraSectionName(cell.kind).en, items: extras.map((m) => line(m.id, m.lang === "es" ? (m.translation ?? m.text) : m.text)) }]
      : []),
    ...lists.filter((l) => l.items.length > 0).map((l) => ({ section: l.section, items: l.items.map((i) => line(i.id, i.text)) })),
  ]
}

/** "tonight's Night check", "tomorrow's Morning check", "Saturday's Night check". */
function writesToLabel(kind: CheckKindName, day: string, today: string, open: boolean): string {
  const night = kind === "EVENING"
  const when =
    open || day === today ? (night ? "tonight's" : "today's") : day === addDays(today, 1) ? "tomorrow's" : `${WEEKDAY_LONG[weekdayOf(day)]}'s`
  return `${when} ${CHECK_LABEL[kind].en} check`
}

/** Closures from today on, and which store-days have anyone on the posted schedule. */
async function loadDaysAhead(accountId: string, today: string) {
  const [closures, shifts] = await Promise.all([
    prisma.checkClosure.findMany({
      where: { businessDate: { gte: dayToDb(today) }, store: { accountId } },
      select: { storeId: true, businessDate: true },
      orderBy: { businessDate: "asc" },
    }),
    prisma.harriShift.groupBy({
      by: ["storeId", "date"],
      where: {
        store: { accountId },
        date: { gte: dayToDb(addDays(today, -SCHEDULE_MARGIN_DAYS)), lte: dayToDb(addDays(today, OFFER_DAYS + SCHEDULE_MARGIN_DAYS)) },
      },
    }),
  ])
  return {
    closed: closures.map((c) => ({ storeId: c.storeId, day: dbToDay(c.businessDate) })),
    scheduled: shifts.map((s) => ({ storeId: s.storeId, day: dbToDay(s.date) })),
  }
}

function closedDaysView(
  grid: GridStore[],
  ahead: Awaited<ReturnType<typeof loadDaysAhead>>,
  today: string,
): TodayData["closedDays"] {
  // A store not open yet has no checks to close.
  const stores = grid.filter((s) => !s.preOpen).map((s) => ({ id: s.id, name: shortStoreName(s.name) }))
  const view = (rows: Array<{ day: string; id: string; name: string }>): ClosedDayRow[] =>
    byDay(rows).map((d) => ({
      day: d.day,
      label: dayLabel(d.day),
      names: andList(d.stores.map((s) => s.name)),
      storeIds: d.stores.map((s) => s.id),
    }))
  const isClosed = (id: string, day: string) => ahead.closed.some((c) => c.storeId === id && c.day === day)
  return {
    set: view(stores.flatMap((s) => ahead.closed.filter((c) => c.storeId === s.id && c.day > today).map((c) => ({ day: c.day, ...s })))),
    offers: view(
      stores.flatMap((s) =>
        unscheduledDays(new Set(ahead.scheduled.filter((x) => x.storeId === s.id).map((x) => x.day)), today, addDays(today, OFFER_DAYS))
          .filter((day) => !isClosed(s.id, day))
          .map((day) => ({ day, ...s })),
      ),
    ),
    stores,
    min: today,
    max: addDays(today, 365),
  }
}

const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const

/** Names in a sentence: "A", "A and B", "A, B and C". */
function andList(xs: string[]): string {
  return xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`
}

const weekdayShort = (day: string) => WEEKDAY_LONG[weekdayOf(day)].slice(0, 3)
const checksWord = (n: number) => (n === 1 ? "check is" : "checks are")

/** One day of the strip, from the same cells the list shows. */
export function dayView(grid: GridStore[], day: string, today: string): TodayDay {
  const counting = grid.filter((s) => !s.preOpen && !s.pausedSince)
  const cells = counting.flatMap((s) => s.cells.filter((c) => c.day === day).map((c) => ({ s, c })))
  const has = (...st: CellStatus[]) => cells.some(({ c }) => st.includes(c.status))
  const tone = has("open") ? "now" : has("missed", "partial") ? "bad" : has("late") ? "late" : has("on_time") ? "ok" : null
  const parts: string[] = []
  for (const kind of [...CHECK_KINDS].reverse()) {
    const open = cells.filter(({ c }) => c.kind === kind && c.status === "open")
    if (open.length === 0) continue
    const where = open.length === counting.length && open.length > 2 ? `all ${open.length} stores` : andList(open.map(({ s }) => shortStoreName(s.name)))
    parts.push(`${CHECK_LABEL[kind].en} ${checksWord(open.length)} open at ${where}.`)
  }
  const on = day === today ? "" : ` on ${WEEKDAY_LONG[weekdayOf(day)]}`
  const wrong = cells.flatMap(({ s, c }) => {
    const whose = `${shortStoreName(s.name)}\u2019s ${CHECK_LABEL[c.kind].en} check`
    if (c.status === "missed") return [`${whose} was missed${on}.`]
    if (c.status === "partial") return [`${whose} had ${plural(c.submission?.missed.length ?? 0, "task")} missed${on}.`]
    if (c.status === "late") return [`${whose} was ${durationLabel((c.submission?.lateMinutes ?? 0) * 60_000)} late${on}.`]
    return []
  })
  parts.push(...wrong.slice(0, 2))
  if (wrong.length > 2) parts.push(`${wrong.length - 2} more went wrong.`)
  if (day === today) parts.push(yesterdayLine(counting, today))
  else if (parts.length === 0) parts.push(tone === "ok" ? `Every check was sent on time${on}.` : `Nothing was due${on}.`)
  if (day === today) {
    const paused = grid.filter((s) => s.pausedSince).map((s) => shortStoreName(s.name))
    if (paused.length > 0) parts.push(`${andList(paused)} ${paused.length === 1 ? "is" : "are"} paused for training.`)
  }
  return { day, top: day === today ? "Today" : weekdayShort(day), date: Number(day.slice(8)), tone, sentence: parts.join(" ") }
}

/** Yesterday's share of tasks done, against the same weekday a week before. */
function yesterdayLine(counting: GridStore[], today: string): string {
  const yesterday = addDays(today, -1)
  const on = (day: string) => taskShare(counting.flatMap((s) => s.cells.filter((c) => c.day === day)))
  const share = on(yesterday)
  if (!share) return "Nothing was due yesterday."
  if (share.done === share.total) return "Yesterday every task was done."
  const before = on(addDays(today, -8))
  const delta = before ? share.pct - before.pct : 0
  const than = delta === 0 ? "" : `, ${plural(Math.abs(delta), "point")} ${delta > 0 ? "up on" : "down on"} last ${WEEKDAY_LONG[weekdayOf(yesterday)]}`
  return `Yesterday ${share.done} of ${share.total} tasks were done${than}.`
}

// ─── History ────────────────────────────────────────────────────────────────

export type HistoryData = {
  range: 7 | 14 | 30
  storeId: string | null
  stores: StoreOption[]
  days: Array<{ day: string; top: string; bottom: string; weekend: boolean }>
  rows: Array<{
    storeId: string
    store: string
    first: boolean
    kind: CheckKindName
    label: string
    rate: number | null
    cells: CellView[]
  }>
  topFlags: Array<{ store: string; item: string; count: number }>
  /** "11 of 14 checks fully done in the last 7 days." */
  sentence: string
}

export type HistorySections = { history: SectionData<HistoryData> }

/** The days History shows: the last `range`, stretched or moved back so a day a link asked for is always in it. */
export function historyWindow(today: string, asked: number | undefined, day: string | null): { range: 7 | 14 | 30; toDay: string } {
  const range = asked === 7 || asked === 30 ? asked : 14
  if (day === null || day > today || day >= addDays(today, -(range - 1))) return { range, toDay: today }
  return day >= addDays(today, -29) ? { range: 30, toDay: today } : { range, toDay: day }
}

export function getChecksHistorySectionPromises(opts: {
  accountId: string
  range?: number
  storeId?: string
  /** The day a link asked for. */
  day?: string
  now?: Date
}): StreamedSections<HistorySections> {
  const now = opts.now ?? new Date()
  const { range, toDay } = historyWindow(todayLA(now), opts.range, opts.day && parseIsoDay(opts.day) ? opts.day : null)
  return {
    history: guardSection(
      classify(async () => {
        const stores = await accountStores(opts.accountId)
        const only = stores.find((s) => s.id === opts.storeId)
        const fromDay = addDays(toDay, -(range - 1))
        const grid = await loadCheckGrid({
          accountId: opts.accountId,
          storeIds: only ? [only.id] : undefined,
          fromDay,
          toDay,
          now,
        })
        const days: HistoryData["days"] = []
        for (let d = fromDay; d <= toDay; d = addDays(d, 1)) {
          const dt = new Date(`${d}T12:00:00.000Z`)
          const wd = dt.getUTCDay()
          days.push({
            day: d,
            top: dt.toLocaleDateString("en-US", { timeZone: "UTC", weekday: "narrow" }),
            bottom: String(dt.getUTCDate()),
            weekend: wd === 0 || wd === 6,
          })
        }
        const rows: HistoryData["rows"] = []
        for (const s of grid) {
          s.templates.forEach((t, i) => {
            const cells = days.map((d) => cellView(s, s.cells.find((x) => x.day === d.day && x.kind === t.kind)!, now))
            rows.push({
              storeId: s.id,
              store: shortStoreName(s.name),
              first: i === 0,
              kind: t.kind,
              label: CHECK_LABEL[t.kind].en,
              rate: onTimeRate(cells.map((c) => c.status)),
              cells,
            })
          })
        }
        const topFlags = topFlagsOf(grid, days.map((d) => d.day))
        return { range, storeId: only?.id ?? null, stores, days, rows, topFlags, sentence: historySentence(grid, toDay === todayLA(now) ? `in the last ${range} days` : `in the ${range} days to ${dayLabel(toDay)}`) }
      }, { retryAction: "checks.history", isEmpty: (d) => d.rows.length === 0, emptyReason: "no_stores" }),
      "checks.history",
    ),
  }
}

/** The items crew flagged most on the given days, per store; History's phone page and the Report show it. */
function topFlagsOf(grid: GridStore[], days: string[]): Array<{ store: string; item: string; count: number }> {
  const inRange = new Set(days)
  const count = new Map<string, { store: string; item: string; count: number }>()
  for (const s of grid) {
    const kinds = new Set(s.templates.map((t) => t.kind))
    for (const c of s.cells) {
      if (!inRange.has(c.day) || !kinds.has(c.kind)) continue
      for (const f of c.submission?.flags ?? []) {
        const k = `${s.id}:${f.item}`
        const cur = count.get(k) ?? { store: shortStoreName(s.name), item: f.item, count: 0 }
        cur.count += 1
        count.set(k, cur)
      }
    }
  }
  return [...count.values()].sort((a, b) => b.count - a.count).slice(0, 6)
}

function historySentence(grid: GridStore[], when: string): string {
  const cells = grid.flatMap((s) => s.cells).filter((c) => countsToward(c.status) !== null)
  if (cells.length === 0) return `Nothing was due ${when}.`
  const full = cells.filter((c) => c.status === "on_time" || c.status === "late").length
  const bad = cells.filter((c) => c.status === "missed" || c.status === "partial")
  const head = `${full} of ${cells.length} checks fully done ${when}.`
  if (bad.length === 0) return `${head} Nothing was missed.`
  const kinds = [...new Set(bad.map((c) => c.kind))]
  return kinds.length === 1 ? `${head} Every miss was on a ${CHECK_LABEL[kinds[0]].en} check.` : head
}

// ─── Report ─────────────────────────────────────────────────────────────────

export type ReportData = {
  range: 7 | 14 | 30
  storeId: string | null
  stores: StoreOption[]
  sentence: string
  figures: CheckReportFigures
  /** The share of tasks done in the range before, for the change. */
  prevPct: number | null
  /** The items crew flagged most in the range. */
  topFlags: Array<{ store: string; item: string; count: number }>
}

export type ReportSections = { report: SectionData<ReportData> }

export function getChecksReportSectionPromises(opts: {
  accountId: string
  range?: number
  storeId?: string
  now?: Date
}): StreamedSections<ReportSections> {
  const now = opts.now ?? new Date()
  const range = (opts.range === 7 || opts.range === 30 ? opts.range : 14) as 7 | 14 | 30
  return {
    report: guardSection(
      classify(async () => {
        const stores = await accountStores(opts.accountId)
        const only = stores.find((s) => s.id === opts.storeId)
        const toDay = todayLA(now)
        const fromDay = addDays(toDay, -(range - 1))
        // Twice the range: the second half is the comparison.
        const grid = await loadCheckGrid({
          accountId: opts.accountId,
          storeIds: only ? [only.id] : undefined,
          fromDay: addDays(fromDay, -range),
          toDay,
          now,
        })
        const span = (from: string, n: number) => Array.from({ length: n }, (_, i) => addDays(from, i))
        const days = span(fromDay, range)
        const figures = checkReport(grid, days)
        const prev = checkReport(grid, span(addDays(fromDay, -range), range)).share
        return {
          range,
          storeId: only?.id ?? null,
          stores,
          sentence: reportSentence(figures, range),
          figures,
          prevPct: prev?.pct ?? null,
          topFlags: topFlagsOf(grid, days),
        }
      }, { retryAction: "checks.report", isEmpty: (d) => d.stores.length === 0, emptyReason: "no_stores" }),
      "checks.report",
    ),
  }
}

function reportSentence(f: CheckReportFigures, range: number): string {
  if (!f.share) return `No check with a task list was due in the last ${range} days.`
  const top = f.mostMissed[0]
  const head = `${f.share.pct}% of tasks done in the last ${range} days.`
  if (!top) return `${head} No task was missed.`
  // The weekday that slips most for the top task's check.
  const wk = f.weekdays.find((w) => w.label === top.check)
  const worst = wk?.days.filter((d) => d.pct !== null).sort((a, b) => (a.pct ?? 0) - (b.pct ?? 0))[0]
  return `${head} "${top.item}" is missed most (${top.missed} of ${top.of} ${top.check} checks)${
    worst && (worst.pct ?? 100) < 100 ? `, and ${top.check} slips most on ${worst.short}` : ""
  }.`
}

// ─── Checklists ─────────────────────────────────────────────────────────────

export type EditorItem = {
  id: string
  en: string
  es: string
  photoRequired: boolean
  /** How-to steps, one per line; "" when none. */
  helpEn: string
  helpEs: string
  /** Reference photo storage keys, in order. */
  helpPhotos: string[]
  /** Crew tick each step on the list; the task ticks itself after the last. */
  helpTicks: boolean
}
export type EditorSection = {
  id: string
  nameEn: string
  nameEs: string
  /** Off: hidden from crew, tasks kept. */
  enabled: boolean
  items: EditorItem[]
}
export type EditorTemplate = {
  kind: CheckKindName
  label: string
  /** Crew can see the list from here. */
  opensAtMin: number
  /** Submit unlocks here. */
  submitFromMin: number
  /** Submit locks here. */
  dueAtMin: number
  /** Empty, or seven due times, Sunday first. */
  dueByWeekday: number[]
  graceMin: number
  enabled: boolean
  /** Thanksgiving: off that day. */
  thanksgivingOff: boolean
  /** Thanksgiving hours; null due means the usual hours. */
  thanksgivingOpensMin: number | null
  thanksgivingDueMin: number | null
  sections: EditorSection[]
}
export type ChecklistsData = { stores: StoreOption[]; store: StoreOption; templates: EditorTemplate[] }
export type ChecklistsSections = { checklists: SectionData<ChecklistsData> }

export function getChecksChecklistsSectionPromises(opts: {
  accountId: string
  storeId?: string
}): StreamedSections<ChecklistsSections> {
  return {
    checklists: guardSection(
      classify(async () => {
        const stores = await accountStores(opts.accountId)
        const store = pickStore(stores, opts.storeId)
        if (!store) return null
        await ensureCheckSetup(store.id)
        const templates = await prisma.checkTemplate.findMany({
          where: { storeId: store.id, store: { accountId: opts.accountId } },
          include: {
            sections: {
              orderBy: { position: "asc" },
              include: { items: { orderBy: { position: "asc" } } },
            },
          },
        })
        return {
          stores,
          store,
          templates: CHECK_KINDS.flatMap((kind) => {
            const t = templates.find((x) => x.kind === kind)
            if (!t) return []
            return [{
              kind,
              label: CHECK_LABEL[kind].en,
              opensAtMin: t.opensAtMin,
              submitFromMin: t.submitFromMin ?? t.opensAtMin,
              dueAtMin: t.dueAtMin,
              dueByWeekday: t.dueByWeekday,
              graceMin: t.graceMin,
              enabled: t.enabled,
              thanksgivingOff: t.thanksgivingOff,
              thanksgivingOpensMin: t.thanksgivingOpensMin,
              thanksgivingDueMin: t.thanksgivingDueMin,
              sections: t.sections.map((s) => ({
                id: s.id,
                nameEn: s.nameEn,
                nameEs: s.nameEs ?? "",
                enabled: s.enabled,
                items: s.items.map((i) => ({
                  id: i.id,
                  en: i.textEn,
                  es: i.textEs ?? "",
                  photoRequired: i.photoRequired,
                  helpEn: i.helpEn ?? "",
                  helpEs: i.helpEs ?? "",
                  helpPhotos: i.helpPhotos,
                  helpTicks: i.helpTicks,
                })),
              })),
            }]
          }),
        }
      }, { retryAction: "checks.checklists", isEmpty: (d) => d === null, emptyReason: "no_stores" }) as Promise<
        SectionData<ChecklistsData>
      >,
      "checks.checklists",
    ),
  }
}

// ─── Crew & PINs ────────────────────────────────────────────────────────────

export type CrewRow = {
  id: string
  name: string
  firstName: string
  lastName: string
  email: string
  /** +1XXXXXXXXXX, or "" when none is on file. */
  phone: string
  pin: string | null
  source: "HARRI" | "MANUAL"
  active: boolean
  /** Switched on to count inventory with this PIN at the store's count link. */
  canCount: boolean
  inactiveReason: string | null
  lastCheck: string | null
  pinEmailedAt: string | null
}
export type CrewData = {
  stores: StoreOption[]
  store: StoreOption
  crew: CrewRow[]
  harriSyncedAt: string | null
  harriLinked: boolean
  emailReady: boolean
  /** The store's crew check link, for the PIN text. "" until the store has a check code. */
  checkLink: string
}
export type CrewSections = { crew: SectionData<CrewData> }

export function getChecksCrewSectionPromises(opts: { accountId: string; storeId?: string }): StreamedSections<CrewSections> {
  return {
    crew: guardSection(
      classify(async () => {
        const stores = await accountStores(opts.accountId)
        const store = pickStore(stores, opts.storeId)
        if (!store) return null
        const [crew, synced, lastSync, brand, code] = await Promise.all([
          prisma.crewMember.findMany({
            where: { storeId: store.id, store: { accountId: opts.accountId } },
            orderBy: [{ active: "desc" }, { firstName: "asc" }],
            include: {
              submissions: { orderBy: { submittedAt: "desc" }, take: 1, select: { submittedAt: true, kind: true } },
            },
          }),
          prisma.harriEmployee.findFirst({
            where: { storeId: store.id, store: { accountId: opts.accountId } },
            orderBy: { syncedAt: "desc" },
            select: { syncedAt: true },
          }),
          // The roster sync now writes only people who changed, so a row's
          // syncedAt says when the roster last changed; the job log says when
          // it was last checked.
          prisma.jobRun.findFirst({
            // A run where every Harri fetch failed still ends SUCCESS with
            // nothing read; only a run that read people counts as a sync.
            where: { jobName: "harri-employee-sync", storeId: store.id, status: "SUCCESS", rowsWritten: { gt: 0 } },
            orderBy: { startedAt: "desc" },
            select: { completedAt: true, startedAt: true },
          }),
          prisma.harriBrand.findFirst({ where: { storeId: store.id }, select: { id: true } }),
          prisma.store.findFirst({ where: { id: store.id, accountId: opts.accountId }, select: { checkCode: true } }),
        ])
        return {
          stores,
          store,
          checkLink: code?.checkCode ? checkLink(code.checkCode) : "",
          harriSyncedAt: latestOf(lastSync?.completedAt ?? lastSync?.startedAt ?? null, synced?.syncedAt ?? null),
          harriLinked: Boolean(brand),
          emailReady: emailConfigured(),
          crew: crew.map((c) => {
            const last = c.submissions[0]
            return {
              id: c.id,
              name: shortName(c.firstName, c.lastName),
              firstName: c.firstName,
              lastName: c.lastName ?? "",
              email: c.email ?? "",
              phone: c.phone ?? "",
              pin: c.pin,
              source: c.source,
              active: c.active,
              canCount: c.canCount,
              inactiveReason: c.inactiveReason,
              lastCheck: last
                ? `${dayLabel(last.submittedAt.toISOString().slice(0, 10))} ${clockLabel(last.submittedAt)} · ${CHECK_LABEL[last.kind as CheckKindName].en}`
                : null,
              pinEmailedAt: c.pinEmailedAt ? c.pinEmailedAt.toISOString() : null,
            }
          }),
        }
      }, { retryAction: "checks.crew", isEmpty: (d) => d === null, emptyReason: "no_stores" }) as Promise<
        SectionData<CrewData>
      >,
      "checks.crew",
    ),
  }
}

// ─── QR posters ─────────────────────────────────────────────────────────────

export type PosterData = {
  /** Where every submitted check is emailed. */
  reportEmails: string[]
  emailReady: boolean
  /** Days crew photos are kept before the nightly cleanup deletes them; null keeps them forever. */
  photoKeepDays: number | null
  stores: Array<{
    id: string
    name: string
    link: string
    /** QR modules, row-major, true = dark. */
    qr: { size: number; cells: string }
    /** Morning and Night, for the poster: names and submit windows in English and Spanish. */
    windows: Array<{
      label: string
      labelEs: string
      opens: string
      /** The usual submit range, "12:30 am – 2:00 am". */
      submit: string
      /** Days that close later or earlier, "3:00 am Fri, Sat, Sun", and the same in Spanish. */
      until: string[]
      untilEs: string[]
    }>
  }>
}
export type PostersSections = { posters: SectionData<PosterData> }

export function getChecksPostersSectionPromises(opts: { accountId: string }): StreamedSections<PostersSections> {
  return {
    posters: guardSection(
      classify(async () => {
        // The account's report emails do not depend on the stores: read them
        // beside the store reads instead of after them.
        const accountP = prisma.account.findUnique({ where: { id: opts.accountId }, select: { checkReportEmails: true, checkPhotoKeepDays: true } })
        accountP.catch(() => {})
        const readRows = () =>
          prisma.store.findMany({
            where: { accountId: opts.accountId, isActive: true },
            select: {
              id: true, name: true, checkCode: true,
              checkTemplates: { select: { kind: true, ...WINDOW_SELECT, enabled: true } },
            },
            orderBy: { name: "asc" },
          })
        // One read of the stores with their windows. Only a store still missing
        // its code or a checklist is set up (and the read repeated); a set-up
        // account, the usual case, no longer reads each store a second time.
        let rows = await readRows()
        const unfinished = rows.filter((r) => !r.checkCode || r.checkTemplates.length < DEFAULT_TEMPLATES.length)
        if (unfinished.length > 0) {
          await Promise.all(unfinished.map((r) => ensureCheckSetup(r.id)))
          rows = await readRows()
        }
        const account = await accountP
        return {
          reportEmails: account?.checkReportEmails ?? [],
          photoKeepDays: account?.checkPhotoKeepDays ?? null,
          emailReady: emailConfigured(),
          stores: rows.filter((r) => r.checkCode).map((r) => {
            const link = checkLink(r.checkCode!)
            // Error correction H: the logo covers the middle and the code still reads.
            const qr = QRCode.create(link, { errorCorrectionLevel: "H" })
            const size = qr.modules.size
            let cells = ""
            for (let i = 0; i < size * size; i++) cells += qr.modules.data[i] ? "1" : "0"
            return {
              id: r.id,
              name: r.name,
              link,
              qr: { size, cells },
              windows: CHECK_KINDS.flatMap((kind) => {
                const t = r.checkTemplates.find((x) => x.kind === kind)
                // Every poster shows Morning and Night, the same on all three
                // stores (owner 2026-11-25), even while one is switched off.
                if (!t) return []
                return [{
                  label: CHECK_LABEL[kind].en,
                  labelEs: CHECK_LABEL[kind].es,
                  opens: minutesLabel(t.opensAtMin),
                  submit: windowRange(t),
                  until: windowOverrides(t),
                  untilEs: windowOverrides(t, "es"),
                }]
              }),
            }
          }),
        }
      }, { retryAction: "checks.posters", isEmpty: (d) => d.stores.length === 0, emptyReason: "no_stores" }),
      "checks.posters",
    ),
  }
}

/** The later of two times, as ISO; null when neither is known. */
function latestOf(a: Date | null, b: Date | null): string | null {
  const t = Math.max(a?.getTime() ?? -Infinity, b?.getTime() ?? -Infinity)
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}
