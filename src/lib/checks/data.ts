import { prisma } from "@/lib/prisma"
import { cellStatus, countsSince, type CellStatus, type PauseSpan } from "./status"
import { addDays, CHECK_KINDS, dayToDb, dbToDay, windowBounds, WINDOW_SELECT, type CheckKindName, type CheckWindow } from "./time"
import { getAccountStores } from "@/lib/account-stores"
import { DEFAULT_TEMPLATES } from "./defaults"
import { isDue } from "./repeats"
import { loadRepeats, type RepeatTask } from "./repeats-read"
import { ensureCheckSetup } from "./setup"
import { skippedTasks } from "./paused-tasks"
import { AUTO_CLOSE_LOOKBACK_MS, autoCloseChecks, type AutoCloseCandidate } from "./close"
import { isStepMark } from "./help"

/**
 * The one loader behind Today, History and the missed-check alerts: every
 * active store in the account, by check, by business day, each cell
 * classified by `cellStatus`.
 */

export type GridSubmission = {
  id: string
  /** Who sent it; for a check that closed itself, everyone who ticked (may be empty). */
  crewName: string
  /** The app closed it when the window ended; nobody pressed Submit. */
  autoClosed: boolean
  /** Tasks done and on the list, from the record. */
  done: number
  total: number
  /** Tasks nobody ticked, in list order. Empty on a check crew sent. */
  missed: Array<{ section: string; item: string }>
  /** Every task on the record, in list order, as it stood when it was sent or closed. */
  tasks: RecordTask[]
  submittedAt: Date
  startedAt: Date | null
  lateMinutes: number
  flaggedCount: number
  flags: Array<{ section: string; item: string; note: string }>
  /** `purgedAt` is set once the retention job deleted the file. */
  photos: Array<{ id: string; sectionName: string; purgedAt?: Date | null }>
}

/** One task on a check's record. `at` and `by` are on records from 2026-10-29 on, `itemId` from 2026-11-11 on. */
export type RecordTask = { itemId?: string | null; section: string; item: string; done: boolean; note: string | null; by: string | null; at: Date | null; photo: boolean }

/** One row of a check's log: a tick, an untick or a note, by whom and when. */
export type GridMark = {
  id: string
  itemId: string
  itemText: string
  sectionName: string
  done: boolean
  note: string | null
  crewName: string
  /** Their crew row, for a link to the person. */
  crewMemberId?: string | null
  at: Date
  hasPhoto: boolean
  /** When the retention job deleted this mark's photo file (the task keeps "had a photo"). */
  photoGoneAt?: Date | null
  /** The owner's look at this mark's photo. */
  review: "ok" | "redo" | null
  reviewNote: string | null
}

export type GridCell = {
  day: string
  kind: CheckKindName
  status: CellStatus
  submission: GridSubmission | null
  /** First person to enter a PIN for a check not in yet. */
  startedBy: { name: string; at: Date } | null
  /** Every tick, untick and note on a task, oldest first. */
  marks: GridMark[]
  /**
   * Ticks on the steps inside a task (`help.ts`, `stepMarkId`), oldest first.
   * Kept apart so nothing that counts, credits or times tasks counts a step.
   */
  stepMarks: GridMark[]
  /** Tasks done so far (the latest mark per task), out of the list's tasks. */
  done: number
  total: number
  /** Everyone who ticked a task done or submitted, in the order they joined. An owner who only sent a photo back is not on it. */
  people: string[]
}

export type GridTemplate = CheckWindow & { id: string; kind: CheckKindName; enabled: boolean; createdAt: Date; activeSince?: Date | null; itemCount: number }

export type GridStore = {
  id: string
  name: string
  /** Set to "Not open yet" in store settings: checks are paused, never missed. */
  preOpen: boolean
  /**
   * When the owner paused this store's checks to train crew, if they still
   * are. Set and cleared in Stores settings; see `CheckPause`.
   */
  pausedSince: Date | null
  templates: GridTemplate[]
  closedDays: string[]
  /** Tasks on certain days only; `isDue` says which. */
  repeats: RepeatTask[]
  cells: GridCell[]
}

/** Latest mark per task, from a log in time order. */
export function currentMarks<M extends { itemId: string }>(marks: M[]): Map<string, M> {
  const out = new Map<string, M>()
  for (const m of marks) out.set(m.itemId, m)
  return out
}

/** Tasks on a record, tasks done, and the ones nobody ticked. */
export function recordCounts(content: unknown): { done: number; total: number; missed: GridSubmission["missed"] } {
  const tasks = recordTasks(content)
  return {
    done: tasks.filter((t) => t.done).length,
    total: tasks.length,
    missed: tasks.filter((t) => !t.done).map((t) => ({ section: t.section, item: t.item })),
  }
}

/** Every task on a record, in list order. */
function recordTasks(content: unknown): RecordTask[] {
  const c = content as SubmissionContent | null
  const out: RecordTask[] = []
  for (const s of c?.sections ?? []) {
    for (const i of s.items ?? []) {
      out.push({
        itemId: i.itemId ?? null,
        section: s.name,
        item: i.text,
        done: Boolean(i.done),
        note: i.flag ?? null,
        by: i.by ?? null,
        at: i.at ? new Date(i.at) : null,
        photo: Boolean(i.photo),
      })
    }
  }
  return out
}

export type SubmissionContent = {
  sections: Array<{
    name: string
    photoRequired: boolean
    /**
     * `by`, `at` and `photo` are on checks submitted from the shared form (2026-10-29 on).
     * `itemId` is the checklist task, on records from 2026-11-11 on; older ones match by text.
     */
    items: Array<{ itemId?: string; text: string; done: boolean; flag: string | null; by?: string | null; at?: string | null; photo?: boolean }>
  }>
}

function flagsOf(content: unknown): GridSubmission["flags"] {
  const c = content as SubmissionContent | null
  const out: GridSubmission["flags"] = []
  for (const s of c?.sections ?? []) {
    for (const i of s.items ?? []) {
      if (i.flag) out.push({ section: s.name, item: i.text, note: i.flag })
    }
  }
  return out
}

export async function loadCheckGrid(opts: {
  accountId: string
  storeIds?: string[]
  fromDay: string
  toDay: string
  now: Date
  /**
   * Close any check whose window just ended with nothing sent (see
   * `close.ts`), then read again. On by default; the second read turns it off.
   */
  autoClose?: boolean
  /**
   * Run `ensureCheckSetup` for each store first. On by default; off when the
   * caller already did (the crew view), so a request runs it once.
   */
  setup?: boolean
}): Promise<GridStore[]> {
  // The request's one store read (`@/lib/account-stores`: active, by name),
  // narrowed here, instead of a second `Store` query of this function's own.
  const stores = (await getAccountStores(opts.accountId)).filter(
    (s) => !opts.storeIds || opts.storeIds.includes(s.id),
  )
  if (stores.length === 0) return []

  const storeIds = stores.map((s) => s.id)
  const range = { gte: dayToDb(opts.fromDay), lte: dayToDb(opts.toDay) }
  let [templates, submissions, closures, starts, marks, pauses, extras, repeats, skipped] = await Promise.all([
    prisma.checkTemplate.findMany({
      where: { storeId: { in: storeIds }, store: { accountId: opts.accountId } },
      select: {
        id: true, storeId: true, kind: true, ...WINDOW_SELECT, enabled: true, createdAt: true, activeSince: true,
        sections: { where: { enabled: true }, select: { _count: { select: { items: true } } } },
      },
    }),
    prisma.checkSubmission.findMany({
      where: { storeId: { in: storeIds }, businessDate: range, store: { accountId: opts.accountId } },
      select: {
        id: true, storeId: true, kind: true, businessDate: true, crewName: true,
        submittedAt: true, startedAt: true, lateMinutes: true, flaggedCount: true, autoClosed: true, content: true,
        photos: { select: { id: true, sectionName: true, purgedAt: true }, orderBy: { createdAt: "asc" } },
      },
    }),
    prisma.checkClosure.findMany({
      where: { storeId: { in: storeIds }, businessDate: range, store: { accountId: opts.accountId } },
      select: { storeId: true, businessDate: true },
    }),
    prisma.checkStart.findMany({
      where: { storeId: { in: storeIds }, businessDate: range, store: { accountId: opts.accountId } },
      select: {
        storeId: true, kind: true, businessDate: true, startedAt: true,
        crewMember: { select: { firstName: true, lastName: true } },
      },
      orderBy: { startedAt: "asc" },
    }),
    prisma.checkMark.findMany({
      where: { storeId: { in: storeIds }, businessDate: range, store: { accountId: opts.accountId } },
      select: {
        id: true, storeId: true, kind: true, businessDate: true, itemId: true, itemText: true, sectionName: true,
        done: true, note: true, crewName: true, crewMemberId: true, at: true, photoKey: true, photoPurgedAt: true, review: true, reviewNote: true,
      },
      orderBy: [{ at: "asc" }, { id: "asc" }],
    }),
    // Every pause that could cover a window in range: one still on, or one
    // that ended after the range began.
    prisma.checkPause.findMany({
      where: {
        storeId: { in: storeIds },
        store: { accountId: opts.accountId },
        OR: [{ resumedAt: null }, { resumedAt: { gte: dayToDb(opts.fromDay) } }],
      },
      select: { storeId: true, pausedAt: true, resumedAt: true },
      orderBy: { pausedAt: "asc" },
    }),
    // Tasks the owner added for one day (messages.ts): they are on that day's list too.
    prisma.checkMessage.findMany({
      where: { storeId: { in: storeIds }, businessDate: range, extra: true, deletedAt: null, store: { accountId: opts.accountId } },
      select: { storeId: true, kind: true, businessDate: true },
    }),
    // And the repeating ones, on the days they fall on.
    loadRepeats({ accountId: opts.accountId, storeIds, fromDay: opts.fromDay, toDay: opts.toDay }),
    skippedTasks(storeIds),
  ])

  // Setup runs after the reads, and only for a store still short of its code or
  // a checklist (read it off the rows already in hand: the code from the store,
  // the checklists from the template read). The usual load, every store set up,
  // makes no read for it; a store that was just set up gets its templates again.
  if (opts.setup !== false) {
    const unfinished = stores.filter(
      (s) => !s.checkCode || templates.filter((t) => t.storeId === s.id).length < DEFAULT_TEMPLATES.length,
    )
    if (unfinished.length > 0) {
      await Promise.all(unfinished.map((s) => ensureCheckSetup(s.id)))
      templates = await prisma.checkTemplate.findMany({
        where: { storeId: { in: storeIds }, store: { accountId: opts.accountId } },
        select: {
          id: true, storeId: true, kind: true, ...WINDOW_SELECT, enabled: true, createdAt: true, activeSince: true,
          sections: { where: { enabled: true }, select: { _count: { select: { items: true } } } },
        },
      })
    }
  }

  const days: string[] = []
  for (let d = opts.fromDay; d <= opts.toDay; d = addDays(d, 1)) days.push(d)

  const out = stores.map((store) => {
    const tpls = CHECK_KINDS.map((kind) => templates.find((t) => t.storeId === store.id && t.kind === kind))
      .filter((t): t is NonNullable<typeof t> => Boolean(t))
      .map((t) => ({
        id: t.id,
        kind: t.kind as CheckKindName,
        opensAtMin: t.opensAtMin,
        submitFromMin: t.submitFromMin,
        dueAtMin: t.dueAtMin,
        dueByWeekday: t.dueByWeekday,
        graceMin: t.graceMin,
        thanksgivingOff: t.thanksgivingOff,
        thanksgivingOpensMin: t.thanksgivingOpensMin,
        thanksgivingDueMin: t.thanksgivingDueMin,
        christmasOff: t.christmasOff,
        christmasOpensMin: t.christmasOpensMin,
        christmasDueMin: t.christmasDueMin,
        enabled: t.enabled,
        createdAt: t.createdAt,
        activeSince: t.activeSince,
        itemCount: t.sections.reduce((n, s) => n + s._count.items, 0) - (skipped.get(t.id)?.size ?? 0),
      }))
    const preOpen = store.lifecycleStage === "pre_open"
    const storePauses: PauseSpan[] = pauses
      .filter((p) => p.storeId === store.id)
      .map((p) => ({ pausedAt: p.pausedAt, resumedAt: p.resumedAt }))
    const pausedSince = storePauses.find((p) => p.resumedAt === null)?.pausedAt ?? null
    const closedDays = closures.filter((c) => c.storeId === store.id).map((c) => dbToDay(c.businessDate))
    const cells: GridCell[] = []
    for (const day of days) {
      for (const t of tpls) {
        const sub = submissions.find(
          (s) => s.storeId === store.id && s.kind === t.kind && dbToDay(s.businessDate) === day,
        )
        const start = starts.find(
          (s) => s.storeId === store.id && s.kind === t.kind && dbToDay(s.businessDate) === day,
        )
        const all: GridMark[] = marks
          .filter((m) => m.storeId === store.id && m.kind === t.kind && dbToDay(m.businessDate) === day)
          .map((m) => ({
            id: m.id,
            itemId: m.itemId,
            itemText: m.itemText,
            sectionName: m.sectionName,
            done: m.done,
            note: m.note,
            crewName: m.crewName,
            crewMemberId: m.crewMemberId,
            at: m.at,
            hasPhoto: Boolean(m.photoKey),
            photoGoneAt: m.photoPurgedAt,
            review: m.review === "ok" || m.review === "redo" ? m.review : null,
            reviewNote: m.reviewNote,
          }))
        const log = all.filter((m) => !isStepMark(m.itemId))
        const stepMarks = all.filter((m) => isStepMark(m.itemId))
        const done = [...currentMarks(log).values()].filter((m) => m.done && !skipped.get(t.id)?.has(m.itemId)).length
        const rec = sub ? recordCounts(sub.content) : null
        // An auto-closed record names everyone who ticked; it is not a person.
        const people = [...new Set([...all.filter((m) => m.done).map((m) => m.crewName), ...(sub && !sub.autoClosed && sub.crewName ? [sub.crewName] : [])])]
        cells.push({
          day,
          kind: t.kind,
          marks: log,
          stepMarks,
          done: rec ? rec.done : done,
          total: rec
            ? rec.total
            : t.itemCount +
              extras.filter((x) => x.storeId === store.id && x.kind === t.kind && dbToDay(x.businessDate) === day).length +
              repeats.filter((x) => x.storeId === store.id && x.kind === t.kind && isDue(x, day)).length,
          people,
          status: cellStatus({
            day,
            window: t,
            enabled: t.enabled,
            // A store that isn't open yet has nothing to miss.
            closed: preOpen || closedDays.includes(day),
            submission: sub && rec ? { lateMinutes: sub.lateMinutes, done: rec.done, total: rec.total, autoClosed: sub.autoClosed } : null,
            now: opts.now,
            since: countsSince(t),
            pauses: storePauses,
          }),
          submission: sub
            ? {
                id: sub.id,
                crewName: sub.crewName,
                autoClosed: sub.autoClosed,
                done: rec!.done,
                total: rec!.total,
                missed: rec!.missed,
                tasks: recordTasks(sub.content),
                submittedAt: sub.submittedAt,
                startedAt: sub.startedAt,
                lateMinutes: sub.lateMinutes,
                flaggedCount: sub.flaggedCount,
                flags: flagsOf(sub.content),
                photos: sub.photos,
              }
            : null,
          startedBy: start
            ? { name: shortName(start.crewMember.firstName, start.crewMember.lastName), at: start.startedAt }
            : null,
        })
      }
    }
    return { id: store.id, name: store.name, preOpen, pausedSince, templates: tpls, closedDays, repeats: repeats.filter((r) => r.storeId === store.id), cells }
  })

  if (opts.autoClose === false) return out
  // A window that just ended with nothing sent: close it from the shared form,
  // then read again so every screen sees the record.
  let wrote = 0
  for (const store of out) {
    const candidates: AutoCloseCandidate[] = []
    for (const c of store.cells) {
      if (c.status !== "missed" || c.submission) continue
      const t = store.templates.find((x) => x.kind === c.kind)
      if (!t) continue
      const ended = opts.now.getTime() - windowBounds(c.day, t).closes.getTime()
      if (ended < 0 || ended > AUTO_CLOSE_LOOKBACK_MS) continue
      candidates.push({ kind: c.kind, day: c.day, window: t, templateId: t.id })
    }
    if (candidates.length === 0) continue
    wrote += await autoCloseChecks({ store: { id: store.id, accountId: opts.accountId }, candidates, now: opts.now })
  }
  return wrote > 0 ? loadCheckGrid({ ...opts, autoClose: false, setup: false }) : out
}

/** "Maria G." */
export function shortName(first: string, last: string | null): string {
  const l = last?.trim()
  return l ? `${first.trim()} ${l[0].toUpperCase()}.` : first.trim()
}
