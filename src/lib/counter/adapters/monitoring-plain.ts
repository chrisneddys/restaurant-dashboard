import { prisma } from "@/lib/prisma"
import { getAccountStoreRows } from "@/lib/account-stores"
import { BUSINESS_TIME_ZONE } from "@/lib/counter/business-date"
import { bytes, money } from "@/lib/counter/format"
import { isFarOverdue, isOverdue, isStalledRunning } from "@/lib/monitoring/job-schedules"
import { RENEW_COMMAND, signinCountdown, SIGNIN_AGE_JOB, type SigninCountdown } from "@/lib/harri-rotation-health"
import {
  causeOf,
  featureWords,
  JOB_GROUP_TITLES,
  jobRank,
  jobWords,
  pageName,
  type JobGroup,
  type MonIcon,
} from "@/lib/counter/monitoring-words"
import { awaitSections, classify, guardSection, lazy, type StreamedSections } from "@/lib/counter/adapters/types"
import type { SectionData } from "@/lib/counter/section-data"
import type { MonitoringInput } from "@/lib/counter/adapters/monitoring"

/**
 * Monitoring, made plain (mock https://claude.ai/artifact/2ssAGD4xF8ron1V511nDuk,
 * owner go 2026-11-29). One question: "is everything running, and does
 * anything need me?". Five tabs, each said in words:
 *
 *   Summary   — the answer, how fresh each kind of data is, Needs you
 *   Syncs     — every automatic job by plain name, with a 7-day heartbeat
 *   Problems  — the week's errors grouped by what they mean
 *   Spending  — what the AI cost (the Usage page's limits sit under it)
 *   Forecasts — are forecasts current, and how close they land
 *
 * Every figure comes from a table the older monitoring tabs already read; the
 * difference is the words. Two rules the old tabs did not keep:
 *
 * - A job is red only when its LATEST try failed (or it has stopped running).
 *   A failure earlier in the week is a grey line under a green status and a
 *   red square on its heartbeat, so a bad Tuesday no longer looks like a job
 *   that is down now. (PR #221 made the same call for Infrastructure.)
 * - A forecast run that "failed" because the new model was not better than
 *   the current one is not a failure: the app kept the current model, and the
 *   page says so.
 *
 * Tenancy follows `MonitoringInput`: `JobRun`, `ErrorEvent` and
 * `AiUsageEvent` describe the deployment and stay global; `PageView` (through
 * `User`), `Store`, `MlTrainingRun` (`scope` is a store id) and
 * `ForecastDailyRevenue` are filtered by `accountId`.
 *
 * Each load is `lazy`, so a tab only runs the queries its own sections read:
 * Summary reads jobs, page views and AI cost; Forecasts reads only the
 * forecast tables.
 */

export type MonitoringPlainInput = MonitoringInput & { now?: Date }

export type Tone = "good" | "warn" | "bad" | "off"

/* ── time, in the business's own zone ─────────────────────────────────── */

const DAY = 86_400_000
const dayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: BUSINESS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
})
const clockFmt = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TIME_ZONE, hour: "numeric", minute: "2-digit" })
const shortFmt = new Intl.DateTimeFormat("en-US", { timeZone: BUSINESS_TIME_ZONE, month: "short", day: "numeric" })

/** "2026-11-28", in Pacific time. */
export function dayKey(d: Date): string {
  return dayFmt.format(d)
}

/** Noon UTC on a day key, so weekday and date arithmetic never cross a zone edge. */
function noonOf(key: string): Date {
  const [y, m, d] = key.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12))
}

function addDays(key: string, n: number): string {
  return new Date(noonOf(key).getTime() + n * DAY).toISOString().slice(0, 10)
}

/** "6:01 PM" today, "yesterday 6:01 PM", else "Nov 26, 6:01 PM". */
export function whenText(d: Date, now: Date): string {
  const k = dayKey(d)
  const today = dayKey(now)
  const clock = clockFmt.format(d)
  if (k === today) return clock
  if (k === addDays(today, -1)) return `yesterday ${clock}`
  return `${shortFmt.format(d)}, ${clock}`
}

/** "Nov 26". */
function dateText(d: Date): string {
  return shortFmt.format(d)
}

export interface DayLabel {
  key: string
  /** "Sat" */
  wd: string
  /** "28" */
  d: string
}

/** The last seven days, oldest first, ending today. */
export function lastDays(now: Date, n = 7): DayLabel[] {
  const today = dayKey(now)
  return Array.from({ length: n }, (_, i) => {
    const key = addDays(today, i - (n - 1))
    const at = noonOf(key)
    return {
      key,
      wd: at.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }),
      d: String(at.getUTCDate()),
    }
  })
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`
const list = (xs: string[]) =>
  xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`

/* ── loaded rows ──────────────────────────────────────────────────────── */

export interface JobsData {
  now: Date
  /** Runs per job per Pacific day, last 8 days. */
  days: Array<{ job: string; day: string; runs: number; bad: number; partial: number }>
  /** The newest run that finished, per job, over 30 days. */
  lastDone: Array<{ job: string; status: string; startedAt: Date; error: string | null }>
  /** Newest start and newest success per job, over 30 days. */
  spans: Array<{ job: string; lastAt: Date; lastOk: Date | null }>
  /** When the Harri sign-in was last renewed, as the daily heartbeat last recorded it (#383). */
  harriRenewedAt?: string | null
}

export interface ErrorsData {
  now: Date
  /** The newest 1000 errors, for grouping by cause. */
  rows: Array<{ source: string; route: string | null; message: string; at: Date }>
  /** Every error per Pacific day, counted in SQL so a storm past the row cap still adds up. */
  perDay?: Array<{ day: string; n: number }>
}

export interface AiData {
  now: Date
  /** Cost per feature per Pacific day, last 60 days. */
  rows: Array<{ feature: string; day: string; usd: number; calls: number }>
  dbBytes: number | null
}

export interface PeopleData {
  opens: number
  people: number
  routes: Array<{ route: string; n: number }>
}

export interface ForecastData {
  now: Date
  stores: Array<{ id: string; name: string }>
  /** Training runs, last 14 days, for the account's stores. */
  runs: Array<{ target: string; scope: string | null; status: string; startedAt: Date; error: string | null }>
  /** Next-day sales forecasts, last 15 days, newest forecast per store and day. */
  points: Array<{ storeId: string; day: string; pred: number | null; p10: number | null; p90: number | null; actual: number | null }>
}

async function loadJobs(now: Date): Promise<JobsData> {
  const since8 = new Date(now.getTime() - 8 * DAY)
  // A year back, so a job that stopped more than a month ago still shows as stopped.
  const sinceYear = new Date(now.getTime() - 365 * DAY)
  const [days, lastDone, spans, signin] = await Promise.all([
    prisma.$queryRaw<Array<{ job: string; day: string; runs: number; bad: number; partial: number }>>`
      SELECT "jobName" AS job,
             to_char(("startedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${BUSINESS_TIME_ZONE}, 'YYYY-MM-DD') AS day,
             COUNT(*)::int AS runs,
             COUNT(*) FILTER (WHERE status = 'FAILURE')::int AS bad,
             COUNT(*) FILTER (WHERE status = 'PARTIAL')::int AS partial
      FROM "JobRun"
      WHERE "startedAt" >= ${since8}
      GROUP BY 1, 2`,
    prisma.$queryRaw<Array<{ job: string; status: string; startedAt: Date; error: string | null }>>`
      SELECT DISTINCT ON ("jobName") "jobName" AS job, status::text AS status, "startedAt", "errorMessage" AS error
      FROM "JobRun"
      WHERE "startedAt" >= ${sinceYear} AND status <> 'RUNNING'
      ORDER BY "jobName", "startedAt" DESC`,
    prisma.$queryRaw<Array<{ job: string; lastAt: Date; lastOk: Date | null }>>`
      SELECT "jobName" AS job,
             MAX("startedAt") AS "lastAt",
             MAX("startedAt") FILTER (WHERE status = 'SUCCESS') AS "lastOk"
      FROM "JobRun"
      WHERE "startedAt" >= ${sinceYear}
      GROUP BY 1`,
    prisma.jobRun.findFirst({
      where: { jobName: SIGNIN_AGE_JOB, status: "SUCCESS", startedAt: { gte: sinceYear } },
      orderBy: { startedAt: "desc" },
      select: { metadata: true },
    }),
  ])
  const renewed = (signin?.metadata as { renewedAt?: unknown } | null)?.renewedAt
  return { now, days, lastDone, spans, harriRenewedAt: typeof renewed === "string" ? renewed : null }
}

async function loadErrors(now: Date): Promise<ErrorsData> {
  const since = new Date(now.getTime() - 7 * DAY)
  const [rows, perDay] = await Promise.all([
    prisma.$queryRaw<ErrorsData["rows"]>`
      SELECT source, route, message, "occurredAt" AS at
      FROM "ErrorEvent"
      WHERE "occurredAt" >= ${since}
      ORDER BY "occurredAt" DESC
      LIMIT 1000`,
    prisma.$queryRaw<NonNullable<ErrorsData["perDay"]>>`
      SELECT to_char(("occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE ${BUSINESS_TIME_ZONE}, 'YYYY-MM-DD') AS day,
             COUNT(*)::int AS n
      FROM "ErrorEvent"
      WHERE "occurredAt" >= ${since}
      GROUP BY 1`,
  ])
  return { now, rows, perDay }
}

async function loadAi(now: Date): Promise<AiData> {
  const since = new Date(now.getTime() - 60 * DAY)
  const [rows, snap] = await Promise.all([
    prisma.$queryRaw<AiData["rows"]>`
      SELECT feature,
             to_char(("occurredAt" AT TIME ZONE 'UTC') AT TIME ZONE ${BUSINESS_TIME_ZONE}, 'YYYY-MM-DD') AS day,
             SUM("estimatedCostUsd")::float AS usd,
             COUNT(*)::int AS calls
      FROM "AiUsageEvent"
      WHERE "occurredAt" >= ${since}
      GROUP BY 1, 2`,
    prisma.dbSnapshot.findFirst({ orderBy: { date: "desc" }, select: { totalBytes: true } }),
  ])
  return { now, rows, dbBytes: snap ? Number(snap.totalBytes) : null }
}

async function loadPeople(accountId: string, now: Date): Promise<PeopleData> {
  const since = new Date(now.getTime() - 7 * DAY)
  const [totals, routes] = await Promise.all([
    prisma.$queryRaw<Array<{ opens: number; people: number }>>`
      SELECT COUNT(*)::int AS opens, COUNT(DISTINCT "userId")::int AS people
      FROM "PageView"
      WHERE "enteredAt" >= ${since}
        AND "userId" IN (SELECT id FROM "User" WHERE "accountId" = ${accountId})`,
    prisma.$queryRaw<Array<{ route: string; n: number }>>`
      SELECT route, COUNT(*)::int AS n
      FROM "PageView"
      WHERE "enteredAt" >= ${since}
        AND "userId" IN (SELECT id FROM "User" WHERE "accountId" = ${accountId})
      GROUP BY route
      ORDER BY n DESC
      LIMIT 3`,
  ])
  return { opens: totals[0]?.opens ?? 0, people: totals[0]?.people ?? 0, routes }
}

async function loadForecasts(accountId: string, now: Date): Promise<ForecastData> {
  // The request's one `Store` read (`getAccountStoreRows`), which the Counter
  // layout has already asked for this account: every store, active or not,
  // by name, the same rows and order the `where: { accountId }` read here had.
  const stores = (await getAccountStoreRows(accountId)).map((s) => ({ id: s.id, name: s.name }))
  const ids = stores.map((s) => s.id)
  const since14 = new Date(now.getTime() - 14 * DAY)
  const from = addDays(dayKey(now), -14)
  const [runs, points] = await Promise.all([
    prisma.mlTrainingRun.findMany({
      where: { scope: { in: ids }, startedAt: { gte: since14 } },
      select: { target: true, scope: true, status: true, startedAt: true, errorMessage: true },
      orderBy: { startedAt: "desc" },
    }),
    prisma.$queryRaw<ForecastData["points"]>`
      SELECT DISTINCT ON ("storeId", "forecastDate")
             "storeId",
             to_char("forecastDate", 'YYYY-MM-DD') AS day,
             "predictedRevenue"::float AS pred, p10::float AS p10, p90::float AS p90,
             "actualRevenue"::float AS actual
      FROM "ForecastDailyRevenue"
      WHERE "storeId" = ANY(${ids}::text[])
        AND "horizonDay" = 1 AND "hourBucket" = 0
        AND "forecastDate" >= ${from}::date
        AND "forecastDate" <= ${dayKey(now)}::date
      ORDER BY "storeId", "forecastDate", "generatedAt" DESC`,
  ])
  return {
    now,
    stores,
    runs: runs.map((r) => ({
      target: String(r.target),
      scope: r.scope,
      status: String(r.status),
      startedAt: r.startedAt,
      error: r.errorMessage,
    })),
    points,
  }
}

/* ── jobs ─────────────────────────────────────────────────────────────── */

export type CellState = "ok" | "bad" | "mixed" | "none"

export interface JobState {
  code: string
  name: string
  group: JobGroup
  icon: MonIcon
  does: string
  tone: Tone
  word: string
  lastAt: Date
  lastOk: Date | null
  runs7: number
  bad7: number
  cells: CellState[]
}

const TONE_RANK: Record<Tone, number> = { bad: 0, warn: 1, good: 2, off: 3 }
const GROUP_ORDER: JobGroup[] = ["in", "figures", "safe"]

export function jobStates(d: JobsData): JobState[] {
  const days = lastDays(d.now)
  const done = new Map(d.lastDone.map((r) => [r.job, r]))
  return d.spans.map((s) => {
    const w = jobWords(s.job)
    const last = done.get(s.job)
    const running = !last || s.lastAt.getTime() > last.startedAt.getTime()
    let tone: Tone = "good"
    let word = "Working"
    if (running && isStalledRunning(s.job, s.lastAt, d.now)) {
      tone = "bad"
      word = "Stopped partway"
    } else if (last?.status === "FAILURE") {
      tone = "bad"
      word = "Not working"
    } else if (isFarOverdue(s.job, s.lastAt, d.now)) {
      tone = "bad"
      word = "Stopped running"
    } else if (isOverdue(s.job, s.lastAt, d.now)) {
      tone = "warn"
      word = "Running late"
    } else if (last?.status === "PARTIAL") {
      tone = "warn"
      word = "Partly worked"
    } else if (running && !last) {
      word = "Running now"
    }
    const mine = d.days.filter((r) => r.job === s.job)
    const cells = days.map((day): CellState => {
      const r = mine.find((x) => x.day === day.key)
      if (!r || r.runs === 0) return "none"
      if (r.bad === 0 && r.partial === 0) return "ok"
      return r.bad >= r.runs ? "bad" : "mixed"
    })
    const inWeek = mine.filter((r) => days.some((x) => x.key === r.day))
    return {
      code: s.job,
      name: w.name,
      group: w.group,
      icon: w.icon,
      does: w.does,
      tone,
      word,
      lastAt: s.lastAt,
      lastOk: s.lastOk,
      runs7: inWeek.reduce((t, r) => t + r.runs, 0),
      bad7: inWeek.reduce((t, r) => t + r.bad, 0),
      cells,
    }
  })
}

/* ── head ─────────────────────────────────────────────────────────────── */

export interface MonHead {
  sentence: string
  working: number
  total: number
  tone: Tone
  statusWord: string
  chips: Array<{ text: string; tone: Tone }>
}

function headOf(d: JobsData): MonHead {
  const jobs = jobStates(d)
  const bad = jobs.filter((j) => j.tone === "bad")
  const warn = jobs.filter((j) => j.tone === "warn")
  const working = jobs.filter((j) => j.tone === "good").length
  const tries = jobs.reduce((t, j) => t + j.bad7, 0)
  const flaky = jobs.filter((j) => j.bad7 > 0)
  const chips: MonHead["chips"] = []
  if (tries > 0) {
    const fixed = flaky.every((j) => j.tone === "good")
    chips.push({ text: `${plural(tries, "failed try", "failed tries")} this week${fixed ? ", all fixed" : ""}`, tone: "off" })
  }
  if (jobs.length === 0) {
    return {
      sentence: "No automatic job has run in the last 30 days, so nothing is bringing data in.",
      working: 0,
      total: 0,
      tone: "bad",
      statusWord: "Nothing running",
      chips,
    }
  }
  if (bad.length > 0) {
    return {
      sentence: `${bad.length} of ${jobs.length} automatic jobs ${bad.length === 1 ? "needs" : "need"} a look: ${list(bad.map((j) => j.name))}.`,
      working,
      total: jobs.length,
      tone: "bad",
      statusWord: `${bad.length} not working`,
      chips,
    }
  }
  if (warn.length > 0) {
    return {
      sentence: `Everything works, but ${list(warn.map((j) => j.name))} ${warn.length === 1 ? "is" : "are"} running late.`,
      working,
      total: jobs.length,
      tone: "warn",
      statusWord: `${warn.length} running late`,
      chips,
    }
  }
  return {
    sentence: `Everything is running. All ${jobs.length} automatic jobs worked on their last try, and nothing needs you.`,
    working,
    total: jobs.length,
    tone: "good",
    statusWord: "All running",
    chips,
  }
}

/* ── summary ──────────────────────────────────────────────────────────── */

export interface Feed {
  key: string
  label: string
  /** "Otter · 6:01 PM" */
  line: string
  icon: MonIcon
  tone: Tone
  word: string
}

export interface NeedsGroup {
  key: string
  what: string
  why: string
}

export interface MonSummary {
  feeds: Feed[]
  needs: NeedsGroup[]
  people: { opens: number; people: number; top: Array<{ name: string; n: number }> }
  ai: { last30: number; prev30: number }
}

const FEEDS: Array<{ key: string; label: string; job: string; via: string; icon: MonIcon }> = [
  { key: "sales", label: "Sales", job: "otter.orders.sync", via: "Otter", icon: "cart" },
  { key: "labor", label: "Labor", job: "harri-labor-sync", via: "Harri", icon: "clock" },
  { key: "invoices", label: "Invoices", job: "invoices.email.sync", via: "Email", icon: "mail" },
  { key: "food", label: "Food cost", job: "cogs.sweep", via: "Worked out", icon: "plate" },
  { key: "backup", label: "Backup", job: "db.backup", via: "Saved", icon: "shield" },
]

const RENEW_HINT = RENEW_COMMAND

/**
 * The Labor feed carries the Harri sign-in countdown in words (#383): "Harri ·
 * 2:15 AM · sign-in: 25 days left". From a week out it turns amber and says
 * so, whatever the last sync did, since the sync cannot warn before it stops.
 */
function withSignin(feed: Feed, c: SigninCountdown): Feed {
  const left = c.daysLeft === 0 ? "sign-in ran out" : `sign-in: ${c.daysLeft} ${c.daysLeft === 1 ? "day" : "days"} left`
  const line = `${feed.line} · ${left}`
  if (!c.remind || feed.tone === "bad") return { ...feed, line }
  return { ...feed, line, tone: "warn", word: c.daysLeft === 0 ? "Sign-in ran out" : "Sign-in ends soon" }
}

function aiTotals(d: AiData): { last30: number; prev30: number } {
  const today = dayKey(d.now)
  const cut30 = addDays(today, -29)
  const cut60 = addDays(today, -59)
  let last30 = 0
  let prev30 = 0
  for (const r of d.rows) {
    if (r.day >= cut30) last30 += r.usd
    else if (r.day >= cut60) prev30 += r.usd
  }
  return { last30, prev30 }
}

function summaryOf(j: JobsData, p: PeopleData, a: AiData): MonSummary {
  const jobs = jobStates(j)
  const byCode = new Map(jobs.map((x) => [x.code, x]))
  const signin = j.harriRenewedAt ? signinCountdown(j.harriRenewedAt, j.now) : null
  const feeds = FEEDS.map((f): Feed => {
    const s = byCode.get(f.job)
    const feed: Feed = !s
      ? { key: f.key, label: f.label, line: `${f.via} · has not run in 30 days`, icon: f.icon, tone: "bad", word: "Not running" }
      : {
          key: f.key,
          label: f.label,
          line: s.lastOk ? `${f.via} · ${whenText(s.lastOk ?? s.lastAt, j.now)}` : `${f.via} · no good run in 30 days`,
          icon: f.icon,
          tone: s.lastOk ? s.tone : "bad",
          word: s.tone === "good" ? (s.lastOk ? "Fresh" : "No good run yet") : s.word,
        }
    return f.key === "labor" && signin ? withSignin(feed, signin) : feed
  })
  const needs: NeedsGroup[] = []
  if (signin?.remind) {
    needs.push({
      key: "harri-signin",
      what: signin.daysLeft === 0 ? "Harri sign-in: ran out" : `Renew the Harri sign-in: ${signin.daysLeft} ${signin.daysLeft === 1 ? "day" : "days"} left`,
      why: `Labor numbers stop when it runs out. On your computer, in the dashboard folder, run ${RENEW_HINT}.`,
    })
  }
  for (const g of GROUP_ORDER) {
    const hit = jobs.filter((x) => x.group === g && (x.tone === "bad" || x.tone === "warn"))
    if (hit.length === 0) continue
    const first = hit[0]
    needs.push({
      key: g,
      what:
        hit.length === 1
          ? `${first.name}: ${first.word.toLowerCase()}`
          : `${hit.length} jobs that ${JOB_GROUP_TITLES[g].toLowerCase().replace(/^brings/, "bring").replace(/^works/, "work").replace(/^keeps/, "keep")}: ${list(hit.map((x) => x.name))}`,
      why: first.lastOk
        ? `${first.name} last worked ${whenText(first.lastOk, j.now)}. ${first.does}`
        : `${first.name} has not worked in 30 days. ${first.does}`,
    })
  }
  return {
    feeds,
    needs,
    people: {
      opens: p.opens,
      people: p.people,
      top: p.routes.map((r) => ({ name: pageName(r.route), n: r.n })),
    },
    ai: aiTotals(a),
  }
}

/* ── syncs ────────────────────────────────────────────────────────────── */

export interface SyncRow {
  key: string
  name: string
  icon: MonIcon
  tone: Tone
  word: string
  /** "Last ran 6:01 PM · 36 tries in 7 days, none failed" */
  line: string
  does: string
  cells: CellState[]
}

export interface MonSyncs {
  sentence: string
  days: DayLabel[]
  groups: Array<{ key: JobGroup; title: string; rows: SyncRow[] }>
  total: number
}

function syncsOf(d: JobsData): MonSyncs {
  const jobs = jobStates(d)
  const bad = jobs.filter((x) => x.tone === "bad" || x.tone === "warn")
  const flaky = jobs.filter((x) => x.bad7 > 0 && x.tone === "good")
  let sentence: string
  if (jobs.length === 0) sentence = "No automatic job has run in the last 30 days."
  else if (bad.length > 0)
    sentence = `${list(bad.map((x) => x.name))} ${bad.length === 1 ? "needs" : "need"} a look. Everything else worked on its last try.`
  else if (flaky.length > 0)
    sentence =
      `All ${jobs.length} jobs worked on their last try. ` +
      `${list(flaky.map((x) => x.name))} had ${plural(flaky.reduce((t, x) => t + x.bad7, 0), "failed try", "failed tries")} ` +
      `this week and worked again after.`
  else sentence = `All ${jobs.length} jobs worked on their last try, with no failed tries this week.`

  const groups = GROUP_ORDER.map((g) => ({
    key: g,
    title: JOB_GROUP_TITLES[g],
    rows: jobs
      .filter((x) => x.group === g)
      .sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone] || jobRank(a.code) - jobRank(b.code) || b.runs7 - a.runs7)
      .map(
        (x): SyncRow => ({
          key: x.code,
          name: x.name,
          icon: x.icon,
          tone: x.tone,
          word: x.word,
          line:
            `Last ran ${whenText(x.lastAt, d.now)} · ` +
            (x.runs7 === 0
              ? "did not run in the last 7 days"
              : `${plural(x.runs7, "try", "tries")} in 7 days, ${x.bad7 === 0 ? "none failed" : `${x.bad7} failed`}`),
          does: x.does,
          cells: x.cells,
        }),
      ),
  })).filter((g) => g.rows.length > 0)
  return { sentence, days: lastDays(d.now), groups, total: jobs.length }
}

/* ── problems ─────────────────────────────────────────────────────────── */

export interface ProblemRow {
  key: string
  title: string
  icon: MonIcon
  /** "4 times · Nov 28" */
  when: string
  hint: string
  tone: Tone
  word: string
}

export interface MonProblems {
  sentence: string
  total: number
  days: Array<DayLabel & { n: number }>
  rows: ProblemRow[]
}

function problemsOf(e: ErrorsData, j: JobsData): MonProblems {
  const jobs = new Map(jobStates(j).map((x) => [x.code, x]))
  const groups = new Map<string, { cause: ReturnType<typeof causeOf>; n: number; first: Date; last: Date }>()
  for (const r of e.rows) {
    const cause = causeOf(r.source, r.message, r.route)
    const g = groups.get(cause.key)
    if (!g) groups.set(cause.key, { cause, n: 1, first: r.at, last: r.at })
    else {
      g.n += 1
      if (r.at < g.first) g.first = r.at
      if (r.at > g.last) g.last = r.at
    }
  }
  const dayAgo = e.now.getTime() - DAY
  const rows = [...groups.values()]
    .sort((a, b) => b.last.getTime() - a.last.getTime())
    .map((g): ProblemRow => {
      const job = g.cause.job ? jobs.get(g.cause.job) : undefined
      let tone: Tone
      let word: string
      if (job && job.tone === "good") {
        tone = "good"
        word = "Working again"
      } else if (job) {
        tone = job.tone
        word = job.word
      } else if (g.last.getTime() >= dayAgo) {
        tone = "warn"
        word = "Seen in the last day"
      } else {
        tone = "good"
        word = `Not seen since ${dateText(g.last)}`
      }
      const span = dayKey(g.first) === dayKey(g.last) ? dateText(g.last) : `${dateText(g.first)} to ${dateText(g.last)}`
      return {
        key: g.cause.key,
        title: g.cause.title,
        icon: g.cause.icon,
        when: `${g.n === 1 ? "Once" : `${g.n} times`} · ${span}`,
        hint: g.cause.hint,
        tone,
        word,
      }
    })
  const labels = lastDays(e.now)
  const counted = e.perDay ? new Map(e.perDay.map((x) => [x.day, x.n])) : null
  const days = labels.map((l) => ({
    ...l,
    n: counted ? (counted.get(l.key) ?? 0) : e.rows.filter((r) => dayKey(r.at) === l.key).length,
  }))
  const total = counted ? e.perDay!.reduce((t, x) => t + x.n, 0) : e.rows.length
  let sentence: string
  if (total === 0) sentence = "No problems in the last 7 days."
  else {
    const peak = days.reduce((m, x) => (x.n > m.n ? x : m), days[0])
    const recent = rows.filter((r) => r.tone === "warn" || r.tone === "bad").length
    sentence =
      `${plural(total, "problem")} in the last 7 days` +
      (peak.n * 2 > total && peak.n < total ? `, ${peak.n} of them on ${peak.wd} ${peak.d}` : "") +
      ". " +
      (recent === 0
        ? "None has come back in the last day."
        : `${plural(recent, "kind was", "kinds were")} seen in the last day.`)
  }
  return { sentence, total, days, rows }
}

/* ── spending ─────────────────────────────────────────────────────────── */

export interface MonSpending {
  sentence: string
  last30: number
  prev30: number
  weeks: Array<{ key: string; label: string; usd: number; partial: boolean }>
  parts: Array<{ key: string; label: string; detail: string; usd: number }>
  db: string | null
}

function spendingOf(a: AiData): MonSpending {
  const { last30, prev30 } = aiTotals(a)
  const today = dayKey(a.now)
  // Weeks run Monday to Sunday; the newest is this week, so far.
  const todayAt = noonOf(today)
  const monday = addDays(today, -((todayAt.getUTCDay() + 6) % 7))
  const weeks = Array.from({ length: 6 }, (_, i) => {
    const start = addDays(monday, (i - 5) * 7)
    const end = addDays(start, 6)
    const usd = a.rows.filter((r) => r.day >= start && r.day <= end).reduce((t, r) => t + r.usd, 0)
    return { key: start, label: shortFmt.format(noonOf(start)), usd, partial: i === 5 }
  })
  const cut30 = addDays(today, -29)
  const by = new Map<string, { usd: number; calls: number }>()
  for (const r of a.rows) {
    if (r.day < cut30) continue
    const v = by.get(r.feature) ?? { usd: 0, calls: 0 }
    v.usd += r.usd
    v.calls += r.calls
    by.set(r.feature, v)
  }
  const sorted = [...by.entries()].sort((x, y) => y[1].usd - x[1].usd)
  const parts: MonSpending["parts"] = sorted.slice(0, 3).map(([f, v]) => {
    const w = featureWords(f)
    return { key: f, label: w.label, detail: plural(v.calls, w.unit[0], w.unit[1]), usd: v.usd }
  })
  const rest = sorted.slice(3)
  if (rest.length > 0)
    parts.push({ key: "rest", label: "Everything else", detail: "", usd: rest.reduce((t, [, v]) => t + v.usd, 0) })

  let sentence: string
  if (last30 <= 0) sentence = "The AI has not been used in the last 30 days."
  else {
    const top = parts[0]
    const share = top.usd / last30
    sentence =
      `The AI cost ${money(last30, { cents: true })} in the last 30 days` +
      (prev30 > 0 ? `, against ${money(prev30, { cents: true })} in the 30 days before` : "") +
      `. ${top.label} is ${share >= 0.8 ? "almost all" : share >= 0.5 ? "most" : "the biggest part"} of it.`
  }
  return { sentence, last30, prev30, weeks, parts, db: a.dbBytes === null ? null : bytes(a.dbBytes) }
}

/* ── forecasts ────────────────────────────────────────────────────────── */

export interface ForecastRow {
  key: string
  name: string
  stores: string
  line: string
  tone: Tone
  word: string
  icon: MonIcon
}

export interface MonForecasts {
  sentence: string
  /** Null when no forecast has been checked against sales yet. */
  accuracy: { store: string; missPct: number; inside: number; of: number; range: string } | null
  chart: {
    store: string
    points: Array<{ key: string; label: string; pred: number | null; p10: number | null; p90: number | null; actual: number | null }>
  } | null
  rows: ForecastRow[]
}

const TARGETS: Array<{ key: string; name: string; icon: MonIcon }> = [
  { key: "REVENUE", name: "Sales", icon: "cart" },
  { key: "MENU_ITEM", name: "Menu items", icon: "plate" },
  { key: "BUSY_HOURS", name: "Busy hours", icon: "chart" },
]

type RunKind = "updated" | "kept" | "history" | "failed" | "running"

export function runKind(status: string, error: string | null): RunKind {
  if (status === "SUCCEEDED") return "updated"
  if (status === "RUNNING") return "running"
  const e = error ?? ""
  if (/insufficient(_hourly)?_history|not enough history/i.test(e)) return "history"
  if (/gate_rejected|fails gate|not better|promotion decision/i.test(e)) return "kept"
  return "failed"
}

function forecastsOf(d: ForecastData): MonForecasts {
  const storeName = new Map(d.stores.map((s) => [s.id, s.name.replace(/^Chris N Eddys\s*-\s*/i, "")]))
  const rows: ForecastRow[] = []
  let lastUpdate: Date | null = null
  for (const t of TARGETS) {
    const mine = d.runs.filter((r) => r.target === t.key)
    // One verdict per store: its newest run, and whether it has a current model.
    const per = new Map<string, { kind: RunKind; at: Date; hasModel: boolean }>()
    for (const s of d.stores) {
      const runs = mine.filter((r) => r.scope === s.id)
      if (runs.length === 0) continue
      const newest = runs[0]
      const ok = runs.find((r) => r.status === "SUCCEEDED")
      if (ok && (!lastUpdate || ok.startedAt > lastUpdate)) lastUpdate = ok.startedAt
      let kind = runKind(newest.status, newest.error)
      // A run still "running" hours later died without saying so.
      if (kind === "running" && d.now.getTime() - newest.startedAt.getTime() > 6 * 60 * 60 * 1000) kind = "failed"
      per.set(s.id, { kind, at: newest.startedAt, hasModel: !!ok })
    }
    const bucket = new Map<string, string[]>()
    const put = (k: string, id: string) => bucket.set(k, [...(bucket.get(k) ?? []), id])
    for (const [id, v] of per) {
      if (v.kind === "history" && !v.hasModel) put("wait", id)
      else if (v.kind === "failed" || (v.kind === "kept" && !v.hasModel)) put(v.hasModel ? "kept-failed" : "failed", id)
      else put(v.kind === "history" ? "kept-history" : v.kind, id)
    }
    const missing = d.stores.filter((s) => !per.has(s.id)).map((s) => s.id)
    if (missing.length > 0) bucket.set("none", missing)
    const words: Record<string, { line: string; tone: Tone; word: string }> = {
      updated: { line: "Updated with a new model", tone: "good", word: "Up to date" },
      running: { line: "Updating now", tone: "good", word: "Updating" },
      kept: { line: "Kept the current model; the new one was not better", tone: "good", word: "Up to date" },
      "kept-history": { line: "Kept the current model; not enough history for a new one", tone: "good", word: "Up to date" },
      "kept-failed": { line: "The last update failed, so the current model is still in use", tone: "warn", word: "Not updating" },
      failed: { line: "Has not trained in the last 14 days; the last try failed", tone: "bad", word: "Not working" },
      wait: { line: "Not enough history yet. Starts once the store has enough days of sales.", tone: "off", word: "Waiting on history" },
      none: { line: "No forecast has been trained in the last 14 days", tone: "off", word: "Not started" },
    }
    for (const [k, ids] of bucket) {
      const w = words[k]
      const newest = ids.map((id) => per.get(id)?.at).filter((x): x is Date => !!x).sort((a, b) => b.getTime() - a.getTime())[0]
      rows.push({
        key: `${t.key}:${k}`,
        name: t.name,
        stores: ids.length === d.stores.length && d.stores.length > 1 ? `All ${d.stores.length} stores` : list(ids.map((id) => storeName.get(id) ?? "a store")),
        line: k === "updated" && newest ? `Updated ${whenText(newest, d.now)} with a new model` : w.line,
        tone: w.tone,
        word: w.word,
        icon: t.icon,
      })
    }
  }
  rows.sort((a, b) => TONE_RANK[a.tone] - TONE_RANK[b.tone])

  // Accuracy: the store with the most next-day forecasts checked against sales.
  const today = dayKey(d.now)
  const checked = d.stores
    .map((s) => ({ s, pts: d.points.filter((p) => p.storeId === s.id && p.actual !== null && p.pred !== null && p.actual > 0) }))
    .sort((a, b) => b.pts.length - a.pts.length)[0]
  let accuracy: MonForecasts["accuracy"] = null
  let chart: MonForecasts["chart"] = null
  if (checked && checked.pts.length > 0) {
    const pts = checked.pts
    const miss = pts.reduce((t, p) => t + Math.abs((p.actual as number) - (p.pred as number)) / (p.actual as number), 0) / pts.length
    const inside = pts.filter((p) => p.p10 !== null && p.p90 !== null && (p.actual as number) >= p.p10 && (p.actual as number) <= p.p90).length
    const days = pts.map((p) => p.day).sort()
    const name = storeName.get(checked.s.id) ?? checked.s.name
    accuracy = {
      store: name,
      missPct: Math.round(miss * 100),
      inside,
      of: pts.length,
      range: `${dateText(noonOf(days[0]))} to ${dateText(noonOf(days[days.length - 1]))}`,
    }
    const keys = Array.from({ length: 15 }, (_, i) => addDays(today, i - 14))
    chart = {
      store: name,
      points: keys.map((k) => {
        const p = d.points.find((x) => x.storeId === checked.s.id && x.day === k)
        return {
          key: k,
          label: dateText(noonOf(k)),
          pred: p?.pred ?? null,
          p10: p?.p10 ?? null,
          p90: p?.p90 ?? null,
          actual: p?.actual ?? null,
        }
      }),
    }
  }
  const updated: Date | null = lastUpdate
  let sentence = updated ? `Forecasts were last updated ${whenText(updated, d.now)}.` : "No forecast has been updated in the last 14 days."
  if (accuracy)
    sentence += ` ${accuracy.store}'s sales landed inside the forecast range on ${accuracy.inside} of ${accuracy.of} days in the last two weeks.`
  return { sentence, accuracy, chart, rows }
}

/* ── assembly ─────────────────────────────────────────────────────────── */

export interface MonitoringPlainSections {
  head: SectionData<MonHead>
  summary: SectionData<MonSummary>
  syncs: SectionData<MonSyncs>
  problems: SectionData<MonProblems>
  spending: SectionData<MonSpending>
  forecasts: SectionData<MonForecasts>
}

export function getMonitoringPlainSectionPromises(
  input: MonitoringPlainInput,
): StreamedSections<MonitoringPlainSections> {
  const now = input.now ?? new Date()
  const jobs = lazy(() => loadJobs(now))
  const errors = lazy(() => loadErrors(now))
  const ai = lazy(() => loadAi(now))
  const people = lazy(() => loadPeople(input.accountId, now))
  const forecasts = lazy(() => loadForecasts(input.accountId, now))

  const s = <T,>(build: () => Promise<T>) =>
    guardSection(
      lazy(() => classify(build, { retryAction: "retryMonitoring", isEmpty: () => false })),
      "retryMonitoring",
    )

  return {
    head: s(async () => headOf(await jobs)),
    summary: s(async () => {
      const [j, p, a] = await Promise.all([jobs, people, ai])
      return summaryOf(j, p, a)
    }),
    syncs: s(async () => syncsOf(await jobs)),
    problems: s(async () => {
      const [e, j] = await Promise.all([errors, jobs])
      return problemsOf(e, j)
    }),
    spending: s(async () => spendingOf(await ai)),
    forecasts: s(async () => forecastsOf(await forecasts)),
  }
}

export async function getMonitoringPlainSections(input: MonitoringPlainInput): Promise<MonitoringPlainSections> {
  return awaitSections(getMonitoringPlainSectionPromises(input))
}

/** For tests: the pure views over loaded rows. */
export const monitoringPlainViews = { headOf, summaryOf, syncsOf, problemsOf, spendingOf, forecastsOf }
