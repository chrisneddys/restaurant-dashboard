import { getAccountStores } from "@/lib/account-stores"
import { Prisma } from "@/generated/prisma/client"
import { prisma } from "@/lib/prisma"
import { AUTO_CLOSE_LOOKBACK_MS, autoCloseChecks, type AutoCloseCandidate } from "./close"
import { DEFAULT_TEMPLATES } from "./defaults"
import { STEP_MARK } from "./help"
import { addMonths, monthOf, type HistoryCell, type HistoryMonth } from "./history-view"
import { shortStoreName } from "./names"
import { isDue } from "./repeats"
import { loadRepeats } from "./repeats-read"
import { ensureCheckSetup } from "./setup"
import { skippedTasks } from "./paused-tasks"
import { cellStatus, countsSince, type CellStatus, type PauseSpan } from "./status"
import { addDays, CHECK_KINDS, clockLabel, dayToDb, dbToDay, durationLabel, todayLA, windowBounds, WINDOW_SELECT, type CheckKindName } from "./time"

/**
 * One month of store checks for the calendar: how each one went, and nothing
 * else. The database counts each record's tasks and names the undone ones, so
 * no record and no tick crosses the wire for a check that is already closed;
 * ticks are counted only for checks with no record yet. Every status still
 * comes from `cellStatus`, the same as Today and the report.
 */
export async function loadHistoryMonth(opts: { accountId: string; month: string; now: Date }): Promise<HistoryMonth> {
  const stores = await getAccountStores(opts.accountId)
  const today = todayLA(opts.now)
  const out: HistoryMonth = {
    month: opts.month,
    today,
    firstMonth: monthOf(today),
    stores: stores.map((s) => ({ id: s.id, name: shortStoreName(s.name) })),
    cells: [],
    asOf: opts.now.getTime(),
  }
  if (stores.length === 0) return out
  const ids = stores.map((s) => s.id)
  let reads = await readMonth(opts.accountId, ids, opts.month)

  // A store still short of a checklist is set up the first time anyone looks, as on Today.
  const unfinished = stores.filter((s) => !s.checkCode || reads.templates.filter((t) => t.storeId === s.id).length < DEFAULT_TEMPLATES.length)
  if (unfinished.length > 0) {
    await Promise.all(unfinished.map((s) => ensureCheckSetup(s.id)))
    reads = await readMonth(opts.accountId, ids, opts.month)
  }

  let built = build(stores, reads, opts.month, today, opts.now)
  // A check whose window just ended closes itself the first time a screen reads it.
  if (built.ended.length > 0) {
    const wrote = await Promise.all(
      built.ended.map((e) => autoCloseChecks({ store: { id: e.storeId, accountId: opts.accountId }, candidates: e.candidates, now: opts.now })),
    )
    if (wrote.some((n) => n > 0)) built = build(stores, await readMonth(opts.accountId, ids, opts.month), opts.month, today, opts.now)
  }
  const first = reads.templates.reduce<Date | null>((a, t) => (!a || t.createdAt < a ? t.createdAt : a), null)
  return { ...out, firstMonth: first ? monthOf(todayLA(first)) : out.firstMonth, cells: built.cells }
}

type RecordRow = {
  storeId: string
  kind: CheckKindName
  day: string
  submittedAt: Date
  lateMinutes: number
  autoClosed: boolean
  done: number
  total: number
  missed: string[]
  opened: boolean
}

type Reads = Awaited<ReturnType<typeof readMonth>>

async function readMonth(accountId: string, ids: string[], month: string) {
  const from = `${month}-01`
  const to = addDays(`${addMonths(month, 1)}-01`, -1)
  const range = { gte: dayToDb(from), lte: dayToDb(to) }
  const inScope = (t: Prisma.Sql) => Prisma.sql`${t}."storeId" IN (${Prisma.join(ids)}) AND ${t}."businessDate" BETWEEN ${from}::date AND ${to}::date AND st."accountId" = ${accountId}`
  const [templates, closures, pauses, records, unsent, extras, repeats, skipped] = await Promise.all([
    prisma.checkTemplate.findMany({
      where: { storeId: { in: ids }, store: { accountId } },
      select: {
        id: true, storeId: true, kind: true, ...WINDOW_SELECT, enabled: true, createdAt: true, activeSince: true,
        sections: { where: { enabled: true }, select: { _count: { select: { items: true } } } },
      },
    }),
    prisma.checkClosure.findMany({ where: { storeId: { in: ids }, businessDate: range, store: { accountId } }, select: { storeId: true, businessDate: true } }),
    prisma.checkPause.findMany({
      where: { storeId: { in: ids }, store: { accountId }, OR: [{ resumedAt: null }, { resumedAt: { gte: range.gte } }] },
      select: { storeId: true, pausedAt: true, resumedAt: true },
    }),
    // Each record's tasks counted where it is stored, and the undone ones named only when some were done.
    prisma.$queryRaw<RecordRow[]>`
      SELECT s."storeId", s."kind"::text AS "kind", s."businessDate"::text AS "day", s."submittedAt", s."lateMinutes", s."autoClosed",
        c."done", c."total", CASE WHEN c."done" = 0 THEN '[]'::jsonb ELSE c."missed" END AS "missed",
        (c."done" > 0 OR s."startedAt" IS NOT NULL OR EXISTS (
          SELECT 1 FROM "CheckStart" o WHERE o."storeId" = s."storeId" AND o."businessDate" = s."businessDate" AND o."kind" = s."kind"
        )) AS "opened"
      FROM "CheckSubmission" s
      JOIN "Store" st ON st."id" = s."storeId"
      CROSS JOIN LATERAL (
        SELECT count(i.v)::int AS "total",
          (count(i.v) FILTER (WHERE i.v->>'done' = 'true'))::int AS "done",
          COALESCE(jsonb_agg(i.v->>'text' ORDER BY sec.n, i.n) FILTER (WHERE i.v->>'done' IS DISTINCT FROM 'true'), '[]'::jsonb) AS "missed"
        FROM jsonb_array_elements(COALESCE(s."content"->'sections', '[]'::jsonb)) WITH ORDINALITY AS sec(v, n)
        CROSS JOIN LATERAL jsonb_array_elements(COALESCE(sec.v->'items', '[]'::jsonb)) WITH ORDINALITY AS i(v, n)
      ) c
      WHERE ${inScope(Prisma.sql`s`)}`,
    // Ticks so far, for checks with no record only.
    prisma.$queryRaw<Array<{ storeId: string; kind: CheckKindName; day: string; done: number }>>`
      SELECT "storeId", "kind"::text AS "kind", "businessDate"::text AS "day", (count(*) FILTER (WHERE "done"))::int AS "done"
      FROM (
        SELECT DISTINCT ON (m."storeId", m."businessDate", m."kind", m."itemId") m."storeId", m."businessDate", m."kind", m."done"
        FROM "CheckMark" m
        JOIN "Store" st ON st."id" = m."storeId"
        WHERE ${inScope(Prisma.sql`m`)}
          AND position(${STEP_MARK} in m."itemId") = 0
          AND NOT EXISTS (SELECT 1 FROM "CheckSubmission" s WHERE s."storeId" = m."storeId" AND s."businessDate" = m."businessDate" AND s."kind" = m."kind")
        ORDER BY m."storeId", m."businessDate", m."kind", m."itemId", m."at" DESC, m."id" DESC
      ) t
      GROUP BY 1, 2, 3`,
    // Tasks the owner added for one day (messages.ts) are on that day's list too.
    prisma.checkMessage.findMany({
      where: { storeId: { in: ids }, businessDate: range, extra: true, deletedAt: null, store: { accountId } },
      select: { storeId: true, kind: true, businessDate: true },
    }),
    loadRepeats({ accountId, storeIds: ids, fromDay: from, toDay: to }),
    skippedTasks(ids),
  ])
  return { templates, closures, pauses, records, unsent, extras, repeats, skipped }
}

function build(stores: Array<{ id: string; lifecycleStage: string }>, r: Reads, month: string, today: string, now: Date) {
  const key = (storeId: string, kind: string, day: string) => `${storeId}|${kind}|${day}`
  const records = new Map(r.records.map((x) => [key(x.storeId, x.kind, x.day), x]))
  const unsent = new Map(r.unsent.map((x) => [key(x.storeId, x.kind, x.day), x.done]))
  const closed = new Set(r.closures.map((c) => key(c.storeId, "", dbToDay(c.businessDate))))
  const cells: HistoryCell[] = []
  const ended: Array<{ storeId: string; candidates: AutoCloseCandidate[] }> = []
  const plans = stores.map((store) => ({
    store,
    preOpen: store.lifecycleStage === "pre_open",
    pauses: r.pauses.filter((p) => p.storeId === store.id) as PauseSpan[],
    templates: CHECK_KINDS.flatMap((kind) => r.templates.filter((t) => t.storeId === store.id && t.kind === kind)),
    candidates: [] as AutoCloseCandidate[],
  }))
  for (let day = `${month}-01`; monthOf(day) === month; day = addDays(day, 1)) {
    plans.forEach((p, s) => {
      for (const t of p.templates) {
        const kind = t.kind as CheckKindName
        const rec = records.get(key(p.store.id, kind, day)) ?? null
        const ticked = unsent.get(key(p.store.id, kind, day))
        const status = cellStatus({
          day,
          window: t,
          enabled: t.enabled,
          closed: p.preOpen || closed.has(key(p.store.id, "", day)),
          submission: rec && { lateMinutes: rec.lateMinutes, done: rec.done, total: rec.total, autoClosed: rec.autoClosed },
          now,
          since: countsSince(t),
          pauses: p.pauses,
        })
        // A day still to come says something only when it is already marked closed or off.
        if (status === "upcoming" && day > today) continue
        const b = windowBounds(day, t)
        if (status === "missed" && !rec) {
          const ago = now.getTime() - b.closes.getTime()
          if (ago >= 0 && ago <= AUTO_CLOSE_LOOKBACK_MS) p.candidates.push({ kind, day, window: t, templateId: t.id })
        }
        const total = rec
          ? rec.total
          : t.sections.reduce((n, x) => n + x._count.items, 0) - (r.skipped.get(t.id)?.size ?? 0) +
            r.extras.filter((x) => key(x.storeId, x.kind, dbToDay(x.businessDate)) === key(p.store.id, kind, day)).length +
            r.repeats.filter((x) => x.storeId === p.store.id && x.kind === kind && isDue(x, day)).length
        // A tick from before its task was left off the list is not one more.
        const done = rec ? rec.done : Math.min(ticked ?? 0, total)
        cells.push({
          s, day, kind, done, total,
          ...cellWords(status, { rec, done, total, opened: rec ? rec.opened : ticked !== undefined, preOpen: p.preOpen, opens: b.opens, closes: b.closes }),
        })
      }
    })
  }
  for (const p of plans) if (p.candidates.length > 0) ended.push({ storeId: p.store.id, candidates: p.candidates })
  return { cells, ended }
}

type Words = Omit<HistoryCell, "s" | "day" | "kind" | "done" | "total">

/** A status in the owner's words. The one place History names them. */
export function cellWords(
  status: CellStatus,
  c: {
    rec: Pick<RecordRow, "submittedAt" | "lateMinutes" | "autoClosed" | "missed"> | null
    done: number
    total: number
    opened: boolean
    preOpen: boolean
    opens: Date
    closes: Date
  },
): Words {
  const sent = c.rec ? `${c.rec.autoClosed ? "Closed itself" : "Sent"} ${clockLabel(c.rec.submittedAt)}` : ""
  switch (status) {
    case "on_time":
      return { tone: "good", word: "Done", how: sent }
    case "late": {
      const by = durationLabel((c.rec?.lateMinutes ?? 0) * 60_000)
      return { tone: "warn", word: "Late", how: c.rec?.autoClosed ? `Finished ${by} late` : `${sent}, ${by} late` }
    }
    case "partial":
      return { tone: "bad", word: `${c.total - c.done} not done`, how: sent, missed: c.rec?.missed ?? [] }
    case "missed":
      return c.opened
        ? { tone: "bad", word: "Missed", how: c.done > 0 ? `${c.done} of ${c.total} done, never sent` : "Opened, but nothing was ticked" }
        : { tone: "bad", word: "Missed", how: "Nobody opened it", unopened: true }
    case "open":
      return { tone: "open", word: "Open now", how: `Closes ${clockLabel(c.closes)}` }
    case "upcoming":
      return { tone: "next", word: "Later today", how: `Opens ${clockLabel(c.opens)}` }
    case "closed":
      return c.preOpen
        ? { tone: "rest", word: "Not open", how: "This store is not open yet, so nothing is due" }
        : { tone: "rest", word: "Closed", how: "The store was closed, so nothing was due" }
    case "paused":
      return { tone: "rest", word: "Paused", how: c.done > 0 ? `Paused for training. ${c.done} of ${c.total} ticked for practice` : "Paused for training, so it does not count" }
    case "off":
      return { tone: "rest", word: "Off", how: "This check was switched off" }
    case "before":
      return { tone: "rest", word: "", how: "Before store checks began here" }
  }
}
