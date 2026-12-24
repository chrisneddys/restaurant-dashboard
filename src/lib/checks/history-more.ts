import { prisma } from "@/lib/prisma"
import type { SubmissionContent } from "./data"
import { STEP_MARK } from "./help"
import { minutesOf } from "./history-check"
import { addMonths, type HistoryNote, type PhotoMonth, type PhotoRow, type SearchMonth } from "./history-view"
import { addDays, clockLabel, dayToDb, dbToDay, todayLA, type CheckKindName } from "./time"

/** How far back a note the crew wrote still asks to be fixed. */
const FIX_DAYS = 30
/** Days before the month that the photo wall also reads, so the 1st has a night to compare with. */
const COMPARE_DAYS = 7

/**
 * What crew wrote on a task ("needs attention") that nobody has marked fixed:
 * the note that stands on each task of each check, from the last 30 days,
 * newest first. A task unticked or redone since has a newer row, so its old
 * note is not standing.
 */
export async function loadNotesToFix(opts: { accountId: string; now: Date }): Promise<HistoryNote[]> {
  const from = addDays(todayLA(opts.now), -FIX_DAYS)
  return prisma.$queryRaw<HistoryNote[]>`
    SELECT m."id", m."storeId", m."kind"::text AS "kind", m."businessDate"::text AS "day", m."itemText" AS "task", m."note", m."crewName" AS "by"
    FROM "CheckMark" m
    JOIN "Store" st ON st."id" = m."storeId" AND st."accountId" = ${opts.accountId} AND st."isActive"
    WHERE m."businessDate" >= ${from}::date AND m."done" AND m."fixedAt" IS NULL AND btrim(m."note") <> ''
      AND position(${STEP_MARK} in m."itemId") = 0
      AND NOT EXISTS (
        SELECT 1 FROM "CheckMark" n
        WHERE n."storeId" = m."storeId" AND n."businessDate" = m."businessDate" AND n."kind" = m."kind" AND n."itemId" = m."itemId"
          AND (n."at", n."id") > (m."at", m."id")
      )
    ORDER BY m."businessDate" DESC, m."at" DESC
    LIMIT 60`
}

type ShotRow = {
  id: string
  storeId: string
  kind: CheckKindName
  day: string
  itemId: string
  itemText: string
  crewName: string
  at: Date
  gone: boolean
  review: string | null
  reviewNote: string | null
}

/** The month's photos, one row per task, night after night. */
export async function loadPhotoMonth(opts: { accountId: string; month: string; now: Date }): Promise<PhotoMonth> {
  const from = addDays(`${opts.month}-01`, -COMPARE_DAYS)
  const to = `${addMonths(opts.month, 1)}-01`
  const shots = await prisma.$queryRaw<ShotRow[]>`
    SELECT m."id", m."storeId", m."kind"::text AS "kind", m."businessDate"::text AS "day", m."itemId", m."itemText", m."crewName", m."at",
      m."photoPurgedAt" IS NOT NULL AS "gone", m."review", m."reviewNote"
    FROM "CheckMark" m
    JOIN "Store" st ON st."id" = m."storeId" AND st."accountId" = ${opts.accountId} AND st."isActive"
    WHERE m."businessDate" >= ${from}::date AND m."businessDate" < ${to}::date AND m."photoKey" IS NOT NULL AND m."done"
      AND NOT EXISTS (
        SELECT 1 FROM "CheckMark" n
        WHERE n."storeId" = m."storeId" AND n."businessDate" = m."businessDate" AND n."kind" = m."kind" AND n."itemId" = m."itemId"
          AND (n."at", n."id") > (m."at", m."id") AND (n."photoKey" IS NOT NULL OR m."review" IS DISTINCT FROM 'redo')
      )
    ORDER BY m."businessDate" DESC, m."at" DESC`
  const rows = new Map<string, PhotoRow>()
  for (const m of shots) {
    const key = `${m.storeId}|${m.kind}|${m.itemId}`
    let row = rows.get(key)
    // Newest first, so the row takes the task's latest words.
    if (!row) rows.set(key, (row = { storeId: m.storeId, kind: m.kind, itemId: m.itemId, task: m.itemText, shots: [] }))
    row.shots.push({
      id: m.id, day: m.day, by: m.crewName, at: clockLabel(m.at),
      review: m.review === "ok" || m.review === "redo" ? m.review : null, reviewNote: m.reviewNote,
      ...(m.gone ? { gone: true as const } : {}),
    })
  }
  return { month: opts.month, rows: [...rows.values()], asOf: opts.now.getTime() }
}

/** Every task on every record of the month with who did it, packed small, so typing searches in the page. */
export async function loadSearchMonth(opts: { accountId: string; month: string; now: Date }): Promise<SearchMonth> {
  const records = await prisma.checkSubmission.findMany({
    where: {
      businessDate: { gte: dayToDb(`${opts.month}-01`), lt: dayToDb(`${addMonths(opts.month, 1)}-01`) },
      store: { accountId: opts.accountId, isActive: true },
    },
    select: { storeId: true, kind: true, businessDate: true, content: true },
    orderBy: [{ businessDate: "desc" }, { kind: "desc" }],
  })
  const list = () => {
    const at = new Map<string, number>()
    const all: string[] = []
    return { all, of: (s: string) => at.get(s) ?? (at.set(s, all.length), all.push(s) - 1) }
  }
  const tasks = list()
  const people = list()
  return {
    month: opts.month,
    checks: records.map((r) => {
      const day = dbToDay(r.businessDate)
      const min = minutesOf(day)
      const content = r.content as SubmissionContent | null
      return {
        storeId: r.storeId,
        day,
        kind: r.kind as CheckKindName,
        items: (content?.sections ?? []).flatMap((s) => s.items ?? []).map((i): SearchMonth["checks"][number]["items"][number] => {
          const row: [number, number, number, 0 | 1] = [tasks.of(i.text), i.by ? people.of(i.by) : -1, i.at ? Math.floor(min(new Date(i.at))) : -1, i.done ? 1 : 0]
          return i.flag ? [...row, i.flag] : row
        }),
      }
    }),
    tasks: tasks.all,
    people: people.all,
    asOf: opts.now.getTime(),
  }
}
