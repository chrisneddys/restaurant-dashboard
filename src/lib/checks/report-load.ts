import { isPrepOfPaused } from "./paused-tasks"
import { loadNotBuying } from "@/lib/inventory/not-buying"
import { getAccountStores } from "@/lib/account-stores"
import { prisma } from "@/lib/prisma"
import { AUTO_CLOSE_LOOKBACK_MS } from "./close"
import { currentMarks, loadCheckGrid, shortName, type SubmissionContent } from "./data"
import { DEFAULT_TEMPLATES } from "./defaults"
import { isStepMark } from "./help"
import { tickBurst } from "./insights"
import { shortStoreName } from "./names"
import { KINDS, type ReportCheck, type ReportPayload } from "./report-view"
import { cellStatus, countsSince, countsToward, type CellStatus, type PauseSpan } from "./status"
import { addDays, dayToDb, dbToDay, laInstant, todayLA, windowBounds, WINDOW_SELECT, type CheckKindName } from "./time"

/**
 * The Checks report's one read: `days` days of finished checks, task by task,
 * plus done and due counts alone for `priorDays` before them (the change).
 *
 * `loadCheckGrid` answers the same question for Today and History, but it
 * carries every tick, photo and record in full and looks each one up by
 * scanning. This reads less and looks up by key. What a check counts as still
 * comes from `cellStatus` with the same inputs, and the work the grid does on
 * the side (first setup of a store, closing a check whose window just ended)
 * is still the grid's: when there is some to do, it is asked to, and this
 * reads again. `tests/lib/checks/report-view.test.ts` holds the two equal.
 */

export type LoadedReport = {
  payload: ReportPayload
  /** The task a link names, by its id or by any words it has had, as an index into `payload.tasks`. */
  find: (storeId: string, kind: CheckKindName, item: string) => number | null
}

type PriorRow = { storeId: string; kind: string; day: string; lateMinutes: number; autoClosed: boolean; done: number; total: number }
type MarkRow = {
  storeId: string; kind: string; day: string; itemId: string; itemText: string; sectionName: string; done: boolean; note: string | null
  crewName: string; crewMemberId: string | null; at: Date; photo: boolean; review: string | null; reviewNote: string | null
}

const OFF_INDEX: Partial<Record<CellStatus, number>> = { closed: 0, paused: 1, off: 2, before: 3, open: 4, upcoming: 5 }
const OUTCOME: Partial<Record<CellStatus, ReportCheck["st"]>> = { on_time: 0, late: 1, partial: 2, missed: 3 }

function grouped<T>(rows: T[], key: (r: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const r of rows) {
    const k = key(r)
    const cur = out.get(k)
    if (cur) cur.push(r)
    else out.set(k, [r])
  }
  return out
}

export async function loadReport(opts: {
  accountId: string
  storeIds?: string[]
  /** Only this check. */
  kind?: CheckKindName
  to: string
  days: number
  priorDays: number
  now: Date
}): Promise<LoadedReport> {
  const first = await read(opts)
  if (!first.chores) return first.loaded
  const today = todayLA(opts.now)
  await loadCheckGrid({ accountId: opts.accountId, storeIds: opts.storeIds, fromDay: addDays(today, -3), toDay: today, now: opts.now })
  return (await read(opts)).loaded
}

async function read(opts: Parameters<typeof loadReport>[0]): Promise<{ loaded: LoadedReport; chores: boolean }> {
  const stores = (await getAccountStores(opts.accountId)).filter((s) => !opts.storeIds || opts.storeIds.includes(s.id))
  const storeIds = stores.map((s) => s.id)
  const kinds = opts.kind ? [opts.kind] : [...KINDS]
  const from = addDays(opts.to, -(opts.days - 1))
  const start = addDays(from, -opts.priorDays)
  const scope = { storeId: { in: storeIds }, store: { accountId: opts.accountId } }
  const recent = { gte: dayToDb(from), lte: dayToDb(opts.to) }

  const [listedTemplates, records, prior, marks, starts, closures, pauses, crew, notBuying] =
    storeIds.length === 0
      ? [[], [], [], [], [], [], [], [], null]
      : await Promise.all([
          prisma.checkTemplate.findMany({
            where: scope,
            select: {
              storeId: true, kind: true, enabled: true, createdAt: true, activeSince: true, ...WINDOW_SELECT,
              sections: { where: { enabled: true }, select: { nameEn: true, items: { select: { id: true, textEn: true, photoRequired: true } } } },
            },
          }),
          prisma.checkSubmission.findMany({
            where: { ...scope, kind: { in: kinds }, businessDate: recent },
            select: { storeId: true, kind: true, businessDate: true, lateMinutes: true, autoClosed: true, content: true },
          }),
          // The days before count only as done out of due, so the records stay in the database.
          opts.priorDays === 0
            ? Promise.resolve([] as PriorRow[])
            : prisma.$queryRaw<PriorRow[]>`
                SELECT s."storeId", s.kind::text AS kind, to_char(s."businessDate", 'YYYY-MM-DD') AS day, s."lateMinutes", s."autoClosed", n.done, n.total
                FROM "CheckSubmission" s
                JOIN "Store" st ON st.id = s."storeId" AND st."accountId" = ${opts.accountId}
                CROSS JOIN LATERAL (
                  SELECT count(*)::int AS total, count(*) FILTER (WHERE i->>'done' = 'true')::int AS done
                  FROM jsonb_path_query(s.content, '$.sections[*].items[*]') i
                ) n
                WHERE s."storeId" = ANY(${storeIds}) AND s."businessDate" >= ${start}::date AND s."businessDate" < ${from}::date`,
          // Ticks: all of them for the days shown; before that only where no record was saved.
          prisma.$queryRaw<MarkRow[]>`
            SELECT m."storeId", m.kind::text AS kind, to_char(m."businessDate", 'YYYY-MM-DD') AS day, m."itemId", m."itemText", m."sectionName", m.done, m.note,
              m."crewName", m."crewMemberId", m.at, m."photoKey" IS NOT NULL AS photo, m.review, m."reviewNote"
            FROM "CheckMark" m
            JOIN "Store" st ON st.id = m."storeId" AND st."accountId" = ${opts.accountId}
            WHERE m."storeId" = ANY(${storeIds}) AND m.kind::text = ANY(${kinds}) AND m."businessDate" >= ${start}::date AND m."businessDate" <= ${opts.to}::date
              AND (m."businessDate" >= ${from}::date OR NOT EXISTS (
                SELECT 1 FROM "CheckSubmission" s WHERE s."storeId" = m."storeId" AND s.kind = m.kind AND s."businessDate" = m."businessDate"))
            ORDER BY m.at, m.id`,
          prisma.checkStart.findMany({
            where: { ...scope, kind: { in: kinds }, businessDate: recent },
            select: { storeId: true, kind: true, businessDate: true, crewMemberId: true },
            orderBy: { startedAt: "asc" },
          }),
          prisma.checkClosure.findMany({
            where: { ...scope, businessDate: { gte: dayToDb(start), lte: dayToDb(opts.to) } },
            select: { storeId: true, businessDate: true },
          }),
          prisma.checkPause.findMany({
            where: { ...scope, OR: [{ resumedAt: null }, { resumedAt: { gte: dayToDb(start) } }] },
            select: { storeId: true, pausedAt: true, resumedAt: true },
            orderBy: { pausedAt: "asc" },
          }),
          prisma.crewMember.findMany({
            where: scope,
            select: { id: true, storeId: true, harriUserId: true, firstName: true, lastName: true },
          }),
          loadNotBuying({ storeIds }),
        ])
  // As crew see it: the prep of an item the store is not buying for now is off the list.
  const hidden = new Set<string>()
  const templates = listedTemplates.map((t) => ({
    ...t,
    sections: t.sections.map((sec) => ({
      ...sec,
      items: sec.items.filter((i) => {
        if (!isPrepOfPaused(i.textEn, notBuying?.names(t.storeId) ?? [])) return true
        hidden.add(i.id)
        return false
      }),
    })),
  }))


  const cellKey = (r: { storeId: string; kind: string; businessDate: Date }) => `${r.storeId}~${r.kind}~${dbToDay(r.businessDate)}`
  const recordAt = new Map(records.map((r) => [cellKey(r), r]))
  const priorAt = new Map(prior.map((r) => [`${r.storeId}~${r.kind}~${r.day}`, r]))
  const marksAt = grouped(marks.filter((m) => !isStepMark(m.itemId)), (m) => `${m.storeId}~${m.kind}~${m.day}`)
  const startsAt = grouped(starts, cellKey)
  const closed = new Set(closures.map((c) => `${c.storeId}~${dbToDay(c.businessDate)}`))
  const pausesAt = grouped(pauses, (p) => p.storeId)
  const templateAt = new Map(templates.map((t) => [`${t.storeId}~${t.kind}`, t]))

  const people = peopleIndex(crew)
  const tasks = taskIndex()
  const lists: number[][] = []
  const listAt = new Map<string, number>()
  const listOf = (ids: number[]) => {
    const key = ids.join()
    const at = listAt.get(key) ?? lists.push(ids) - 1
    listAt.set(key, at)
    return at
  }
  const checks: ReportCheck[] = []
  const off: ReportPayload["off"] = []
  const before = new Map<string, [number, number, number, number]>()
  let chores = false

  stores.forEach((store, s) => {
    if (!store.checkCode || KINDS.some((k) => !templateAt.has(`${store.id}~${k}`)) || templates.filter((t) => t.storeId === store.id).length < DEFAULT_TEMPLATES.length) chores = true
    const storePauses: PauseSpan[] = pausesAt.get(store.id) ?? []
    for (const kind of kinds) {
      const t = templateAt.get(`${store.id}~${kind}`)
      if (!t) continue
      const k = KINDS.indexOf(kind) as 0 | 1
      const items = t.sections.flatMap((sec) => sec.items.map((i) => ({ ...i, sec: sec.nameEn })))
      const taskOf = tasks.forList(s, k, items)
      // Newest first, so a reworded task keeps its latest words.
      for (let d = 0; d < opts.days + opts.priorDays; d += 1) {
        const day = addDays(opts.to, -d)
        const at = `${store.id}~${kind}~${day}`
        const old = d >= opts.days ? priorAt.get(at) : undefined
        const rec = d < opts.days ? recordAt.get(at) : undefined
        const log = marksAt.get(at) ?? []
        const standing = currentMarks(log)
        const listed = rec ? recordItems(rec.content) : []
        const sub = old ?? rec
        const counts = old ?? (rec ? { done: listed.filter((i) => i.done).length, total: listed.length } : null)
        const status = cellStatus({
          day,
          window: t,
          enabled: t.enabled,
          closed: store.lifecycleStage === "pre_open" || closed.has(`${store.id}~${day}`),
          submission: sub && counts ? { lateMinutes: sub.lateMinutes, autoClosed: sub.autoClosed, done: counts.done, total: counts.total } : null,
          now: opts.now,
          since: countsSince(t),
          pauses: storePauses,
        })
        if (countsToward(status) === null) {
          if (d < opts.days) off.push([s, k, d, OFF_INDEX[status] ?? 2])
          continue
        }
        const done = counts ? counts.done : [...standing.values()].filter((m) => m.done && !hidden.has(m.itemId)).length
        const of = counts ? counts.total : items.length
        if (d >= opts.days) {
          const row = before.get(`${s}~${d}`) ?? [s, d, 0, 0]
          row[2] += done
          row[3] += of
          before.set(`${s}~${d}`, row)
          continue
        }
        const bounds = windowBounds(day, t)
        if (!rec) {
          const ended = opts.now.getTime() - bounds.closes.getTime()
          if (ended >= 0 && ended <= AUTO_CLOSE_LOOKBACK_MS) chores = true
        }

        const c: ReportCheck = { s, k, d, st: OUTCOME[status]!, done, of, l: -1 }
        const sentBack = log.filter((m) => m.review === "redo").length
        if (sentBack > 0) c.sb = sentBack
        if (tickBurst(log)) c.rush = 1

        // With no record, what was ticked is all that is known about the list.
        const rows = rec
          ? listed
          : [...standing.values()].filter((m) => m.done).map((m) => ({ itemId: m.itemId, text: m.itemText, sec: m.sectionName, done: true, flag: m.note, by: m.crewName, at: m.at, photo: m.photo }))
        if (!rec) c.bare = 1
        if (rows.length > 0) {
          const ids = taskOf(rows)
          c.l = listOf(ids)
          // Noon anchors the clock: the hour moves at 2 am on two nights a year, and midnight may sit on the other side of it.
          const midnight = laInstant(day, 720).getTime() - 720 * 60_000
          // Records from before 2026-10-29 name nobody: the ticks say who.
          const named = rows.some((r) => r.done && r.by)
          const markFor = (r: (typeof rows)[number]) => (r.itemId ? standing.get(r.itemId) : undefined) ?? [...standing.values()].find((m) => m.itemText === r.text)
          const by: number[] = []
          const times: number[] = []
          rows.forEach((r, i) => {
            const m = markFor(r)
            const note = r.flag ?? (rec && !r.done ? m?.note : null)
            const writer = r.by ?? m?.crewName
            const crewId = (name: string) => (m?.crewName === name ? m.crewMemberId : (log.find((x) => x.crewName === name)?.crewMemberId ?? null))
            if (note) (c.notes ??= []).push([i, writer ? people.of(s, store.id, writer, crewId(writer)) : -1, note])
            if (!r.done) {
              by.push(-1)
              times.push(-1)
              const redo = log.filter((x) => x.review === "redo" && (x.itemId === r.itemId || x.itemText === r.text)).at(-1)
              if (redo) (c.back ??= []).push([i, redo.reviewNote ?? ""])
              return
            }
            const name = r.by ?? (named ? null : m?.done ? m.crewName : null)
            by.push(name ? people.of(s, store.id, name, crewId(name)) : -2)
            const when = r.at ?? (m?.done ? m.at : null)
            times.push(when ? Math.max(0, Math.floor((when.getTime() - midnight) / 60_000)) : -1)
            if (when && when.getTime() > bounds.due.getTime()) (c.late ??= []).push(i)
            if (r.photo || m?.photo) (c.ph ??= []).push(i)
          })
          if (by.some((x) => x !== -1)) {
            c.by = by
            c.at = times
          }
        }
        if (done === 0) {
          const opened = (startsAt.get(at) ?? []).map((x) => people.byId(x.crewMemberId)).filter((x) => x !== null)
          if (opened.length > 0) c.op = [...new Set(opened)]
        }
        checks.push(c)
      }
    }
  })

  return {
    chores,
    loaded: {
      payload: {
        to: opts.to,
        days: opts.days,
        stores: stores.map((s) => ({ id: s.id, name: shortStoreName(s.name) })),
        people: people.list,
        tasks: tasks.list,
        lists,
        checks,
        off,
        prior: [...before.values()],
      },
      find: (storeId, kind, item) => tasks.find(stores.findIndex((x) => x.id === storeId), KINDS.indexOf(kind), item),
    },
  }
}

type Item = { itemId: string | null; text: string; sec: string; done: boolean; flag: string | null; by: string | null; at: Date | null; photo: boolean }

function recordItems(content: unknown): Item[] {
  return ((content as SubmissionContent | null)?.sections ?? []).flatMap((sec) =>
    (sec.items ?? []).map((i) => ({
      itemId: i.itemId ?? null, text: i.text, sec: sec.name, done: Boolean(i.done), flag: i.flag ?? null, by: i.by ?? null, at: i.at ? new Date(i.at) : null, photo: Boolean(i.photo),
    })),
  )
}

/**
 * Everyone named on a check, once each. A crew row is the person; two rows
 * with one Harri id are one person at two stores. A name with no crew row
 * behind it (an owner, somebody deleted) stays its own, per store.
 */
function peopleIndex(crew: Array<{ id: string; storeId: string; harriUserId: number | null; firstName: string; lastName: string | null }>) {
  const list: ReportPayload["people"] = []
  const at = new Map<string, number>()
  const rows = new Map(crew.map((c) => [c.id, c]))
  const byName = grouped(crew, (c) => `${c.storeId}~${shortName(c.firstName, c.lastName)}`)
  const add = (key: string, name: string, id: string | null) => {
    const i = at.get(key) ?? list.push({ name, id }) - 1
    at.set(key, i)
    return i
  }
  const byRow = (c: (typeof crew)[number]) => add(c.harriUserId === null ? c.id : `h${c.harriUserId}`, shortName(c.firstName, c.lastName), c.id)
  return {
    list,
    byId: (id: string) => {
      const c = rows.get(id)
      return c ? byRow(c) : null
    },
    of: (s: number, storeId: string, name: string, crewId: string | null) => {
      const sameName = byName.get(`${storeId}~${name}`)
      const c = (crewId ? rows.get(crewId) : undefined) ?? (sameName?.length === 1 ? sameName[0] : undefined)
      return c ? byRow(c) : add(`${s}~${name}`, name, null)
    },
  }
}

/**
 * Tasks by id, or by their words where a record carries no id or the task was
 * removed and added again. Two tasks on one list never become one, even with
 * the same words.
 */
function taskIndex() {
  const list: ReportPayload["tasks"] = []
  const known = new Map<string, { ids: Map<string, number>; texts: Map<string, number[]> }>()
  return {
    list,
    find: (s: number, k: number, item: string) => {
      const l = known.get(`${s}~${k}`)
      return l?.ids.get(item) ?? l?.texts.get(item)?.[0] ?? null
    },
    forList: (s: number, k: 0 | 1, items: Array<{ id: string; textEn: string; photoRequired: boolean; sec: string }>) => {
      const ids = new Map<string, number>()
      const texts = new Map<string, number[]>()
      known.set(`${s}~${k}`, { ids, texts })
      const learn = (i: number, id: string | null, text: string) => {
        if (id) ids.set(id, i)
        const same = texts.get(text)
        if (!same) texts.set(text, [i])
        else if (!same.includes(i)) same.push(i)
        return i
      }
      for (const i of items) learn(list.push({ s, k, text: i.textEn, sec: i.sec, id: i.id, photo: i.photoRequired }) - 1, i.id, i.textEn)
      return (rows: Array<{ itemId: string | null; text: string; sec: string }>): number[] => {
        const out = rows.map((r) => (r.itemId ? ids.get(r.itemId) : undefined))
        const used = new Set(out.filter((x) => x !== undefined))
        return rows.map((r, n) => {
          const i = out[n]
            ?? texts.get(r.text)?.find((x) => !used.has(x) && list[x].sec === r.sec)
            ?? texts.get(r.text)?.find((x) => !used.has(x))
            ?? list.push({ s, k, text: r.text, sec: r.sec, id: null, photo: false }) - 1
          used.add(i)
          return learn(i, r.itemId, r.text)
        })
      }
    },
  }
}
