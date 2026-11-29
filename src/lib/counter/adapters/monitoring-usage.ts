import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { getRedis } from "@/lib/cache/redis"
import { CHAT_DAILY_BUDGET_USD } from "@/lib/chat/spend-cap"
import { openTvChannels } from "@/lib/screens/push"
import { PENDING_KEY } from "@/lib/usage/flush"
import { keyStatus, LIMITS, statusOf, type Limit, type LimitStatus } from "@/lib/usage/limits"
import { storeDay, USAGE_TIME_ZONE } from "@/lib/usage/store-day"

export { storeDay }
import { parsePending } from "@/lib/usage/rollup"
import { SERVICES } from "@/lib/usage/service-list"
import type { SectionData } from "@/lib/counter/section-data"
import { mapReady } from "@/lib/counter/section-data"
import { awaitSections, classify, guardSection, type StreamedSections } from "./types"

/**
 * Usage: how close each service is to its limit, what each part of the app
 * uses, and every outside service the app calls. Developer-only, app-wide
 * (one deployment, one set of limits), so there is no `accountId` here and
 * nothing in it is per store.
 * Design: docs/superpowers/specs/2026-11-27-usage-monitoring-design.md.
 *
 * One load for the widest span, sliced per tab (docs/query-rules.md): five
 * queries and two outside reads, all in parallel, on every page view.
 *
 *   1. usage by store day, source and metric since the start of last month
 *      (`UsageHour` and `UsageDay` in one statement)
 *   2. today's calls by hour and source
 *   3. the newest reading of each service's own total (`ServiceUsage`)
 *   4. key end dates (`ServiceKey`)
 *   5. AI spend today and this month (`AiUsageEvent`) and open connections
 *   +  the counts still waiting in Redis (one command), so today is not two
 *      hours old, and the TV sockets open now (one Pusher call)
 *
 * Which figures are whose: a service's own total wins where it reports one.
 * Everything else is the app's count, which only exists from the day counting
 * began; a month figure that started mid-month says so. Vercel CPU by source
 * cannot be measured (one instance serves several requests at once), so that
 * split is each source's share of time spent in requests and is marked
 * estimated.
 */

/* ── Words ────────────────────────────────────────────────────────────── */

export const SOURCE_ORDER = ["tv", "dashboard", "phone", "crew", "sync", "ask"] as const
type Src = (typeof SOURCE_ORDER)[number]

const SOURCE_NAME: Record<string, string> = {
  tv: "TV screens",
  dashboard: "Dashboard",
  phone: "Phone app",
  crew: "Crew checks",
  sync: "Scheduled syncs",
  ask: "Ask",
  other: "Sign-in and other",
}

const SOURCE_HOW: Record<Src, string> = {
  tv: "Menu boards, on from 10 am to 2 am. Each holds a socket and checks in every 3 minutes; without the socket it checks in more often.",
  dashboard: "Runs when someone opens a page at a desk. Nothing runs in the background.",
  phone: "The same pages opened from a phone.",
  crew: "Store checklists. An open list asks for changes while its screen is on.",
  sync: "Otter, Harri and invoice syncs, the checks reminder, and every job GitHub runs.",
  ask: "Questions typed or spoken into Ask.",
}

const STATUS_WORD: Record<LimitStatus, string> = { ok: "Fine", watch: "Watch", act: "Act now" }
const STATUS_TONE: Record<LimitStatus, "good" | "warn" | "bad"> = { ok: "good", watch: "warn", act: "bad" }
const RANK: Record<LimitStatus, number> = { ok: 0, watch: 1, act: 2 }

const int = (n: number): string => Math.round(n).toLocaleString("en-US")
const usd = (n: number): string => `$${n.toFixed(2)}`
const pctText = (share: number): string => `${Math.round(share * 100)}%`

function bytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${Math.round(n / 1024 ** 2)} MB`
  return `${Math.max(0, Math.round(n / 1024))} KB`
}

function duration(seconds: number): string {
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)} h ${Math.round((seconds % 3600) / 60)} min`
  if (seconds >= 60) return `${Math.round(seconds / 60)} min`
  return `${Math.round(seconds)} s`
}

const amount = (limit: Pick<Limit, "unit">, n: number): string =>
  limit.unit === "bytes" ? bytes(n) : limit.unit === "seconds" ? duration(n) : int(n)

const PERIOD_WORD: Record<Limit["period"], string> = { day: "today", month: "this month", total: "now" }

function clock(at: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: USAGE_TIME_ZONE,
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    day: "numeric",
  }).format(at)
}

const storeHour = (at: Date): number =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: USAGE_TIME_ZONE, hour: "numeric", hourCycle: "h23" }).format(at))

/* ── Load ─────────────────────────────────────────────────────────────── */

type DayRow = { day: string; source: string; metric: string; value: number }
type HourRow = { hour: Date; source: string; value: number }
type ReadingRow = { service: string; metric: string; value: number; ok: boolean; note: string | null; capturedAt: Date }
type KeyRow = { id: string; service: string; label: string; endsAt: Date | null; note: string | null }

interface UsageData {
  now: Date
  days: DayRow[]
  hours: HourRow[]
  readings: ReadingRow[]
  keys: KeyRow[]
  aiToday: number
  aiMonth: number
  connections: number | null
  tvSockets: number | "off" | null
  pendingSeen: boolean
  /** Redis held more waiting flushes than one read takes, so today is short by the oldest of them. */
  pendingCapped?: boolean
}

/** Waiting flushes read per page view: the newest ones, in one command. */
export const PENDING_READ = 1000

async function loadUsage(now = new Date()): Promise<UsageData> {
  const today = storeDay(now)
  const [y, m] = today.split("-").map(Number)
  const lastMonthStart = new Date(Date.UTC(m === 1 ? y - 1 : y, m === 1 ? 11 : m - 2, 1))
  const monthStart = new Date(Date.UTC(y, m - 1, 1))
  // A day of slack either side: the store's midnight is not UTC's.
  const hoursFrom = new Date(lastMonthStart.getTime() - 86_400_000)
  const todayFrom = new Date(now.getTime() - 36 * 3_600_000)
  const redis = getRedis()

  const [days, hours, readings, keys, ai, conn, pending, tvSockets] = await Promise.all([
    prisma.$queryRaw<DayRow[]>(Prisma.sql`
      SELECT to_char(d, 'YYYY-MM-DD') AS day, source, metric, sum(value)::float8 AS value
      FROM (
        SELECT ("hour" AT TIME ZONE 'UTC' AT TIME ZONE ${USAGE_TIME_ZONE})::date AS d, "source" AS source, "metric" AS metric, "value" AS value
        FROM "UsageHour" WHERE "hour" >= ${hoursFrom}
        UNION ALL
        SELECT "date", "source", "metric", "value" FROM "UsageDay" WHERE "date" >= ${lastMonthStart}
      ) t
      GROUP BY 1, 2, 3
    `),
    prisma.$queryRaw<HourRow[]>(Prisma.sql`
      SELECT "hour" AS hour, "source" AS source, "value"::float8 AS value
      FROM "UsageHour" WHERE "hour" >= ${todayFrom} AND "metric" = 'calls'
    `),
    prisma.$queryRaw<ReadingRow[]>(Prisma.sql`
      SELECT DISTINCT ON ("service", "metric")
        "service" AS service, "metric" AS metric, "value"::float8 AS value, "ok" AS ok, "note" AS note, "capturedAt" AS "capturedAt"
      FROM "ServiceUsage"
      ORDER BY "service", "metric", "capturedAt" DESC
    `),
    prisma.serviceKey.findMany({ select: { id: true, service: true, label: true, endsAt: true, note: true } }),
    prisma.$queryRaw<{ today: number | null; month: number | null }[]>(Prisma.sql`
      SELECT
        sum("estimatedCostUsd") FILTER (WHERE ("occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE ${USAGE_TIME_ZONE})::date = ${today}::date)::float8 AS today,
        sum("estimatedCostUsd")::float8 AS month
      FROM "AiUsageEvent" WHERE "occurredAt" >= ${new Date(monthStart.getTime() - 86_400_000)}
        AND ("occurredAt" AT TIME ZONE 'UTC' AT TIME ZONE ${USAGE_TIME_ZONE})::date >= ${monthStart}::date
    `),
    prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database()
    `).catch(() => null),
    redis ? redis.lrange(PENDING_KEY, -PENDING_READ, -1).catch(() => null) : Promise.resolve(null),
    openTvChannels().catch(() => null),
  ])

  // What the instances have flushed but the roll-up has not yet stored.
  const waiting = pending ? parsePending(pending).rows : []
  const allDays = [...days]
  const allHours = [...hours]
  for (const [hour, source, metric, value] of waiting) {
    const at = new Date(hour)
    allDays.push({ day: storeDay(at), source, metric, value })
    if (metric === "calls") allHours.push({ hour: at, source, value })
  }

  return {
    now,
    days: allDays,
    hours: allHours,
    readings,
    keys,
    aiToday: ai[0]?.today ?? 0,
    aiMonth: ai[0]?.month ?? 0,
    connections: conn?.[0]?.n ?? null,
    tvSockets,
    pendingSeen: pending !== null,
    pendingCapped: pending !== null && pending.length >= PENDING_READ,
  }
}

/* ── Shared sums ──────────────────────────────────────────────────────── */

interface Sums {
  today: string
  yesterday: string
  month: string
  firstDay: string | null
  /** day -> source -> metric -> value */
  byDay: Map<string, Map<string, Map<string, number>>>
  day: (day: string, source: string, metric: string) => number
  monthOf: (source: string | null, metric: string) => number
  dayAll: (day: string, metric: string) => number
  reading: (service: string, metric: string) => ReadingRow | null
  failedRead: (service: string) => ReadingRow | null
}

function sumsOf(d: UsageData): Sums {
  const today = storeDay(d.now)
  const yesterday = storeDay(new Date(d.now.getTime() - 86_400_000))
  const month = today.slice(0, 7)
  const byDay: Sums["byDay"] = new Map()
  let firstDay: string | null = null
  for (const r of d.days) {
    if (!(r.value > 0)) continue
    let sources = byDay.get(r.day)
    if (!sources) byDay.set(r.day, (sources = new Map()))
    let metrics = sources.get(r.source)
    if (!metrics) sources.set(r.source, (metrics = new Map()))
    metrics.set(r.metric, (metrics.get(r.metric) ?? 0) + r.value)
    if (r.day.startsWith(month) && (firstDay === null || r.day < firstDay)) firstDay = r.day
  }
  const day = (dayKey: string, source: string, metric: string) => byDay.get(dayKey)?.get(source)?.get(metric) ?? 0
  const dayAll = (dayKey: string, metric: string) => {
    let n = 0
    for (const metrics of byDay.get(dayKey)?.values() ?? []) n += metrics.get(metric) ?? 0
    return n
  }
  const monthOf = (source: string | null, metric: string) => {
    let n = 0
    for (const [dayKey, sources] of byDay) {
      if (!dayKey.startsWith(month)) continue
      if (source) n += sources.get(source)?.get(metric) ?? 0
      else for (const metrics of sources.values()) n += metrics.get(metric) ?? 0
    }
    return n
  }
  const reading = (service: string, metric: string) =>
    d.readings.find((r) => r.service === service && r.metric === metric && r.ok) ?? null
  const failedRead = (service: string) =>
    d.readings.find((r) => r.service === service && r.metric === "read" && !r.ok) ?? null // newest `read` row only: the load keeps one per service and metric
  return { today, yesterday, month, firstDay, byDay, day, monthOf, dayAll, reading, failedRead }
}

/* ── Limits ───────────────────────────────────────────────────────────── */

export interface UsageMeter {
  key: string
  service: string
  label: string
  /** "3 h 38 min of 4 h" */
  value: string
  /** 0..1, capped for drawing */
  fill: number
  pct: string
  status: LimitStatus
  statusWord: string
  tone: "good" | "warn" | "bad"
  /** Where the number came from, and any caveat. */
  note: string
}

function metersOf(d: UsageData, s: Sums): UsageMeter[] {
  const sinceNote =
    s.firstDay && s.firstDay > `${s.month}-01`
      ? `Counted by the app since ${s.firstDay.slice(5).replace("-", "/")}, so not the whole month.`
      : "Counted by the app."
  const out: UsageMeter[] = []

  const add = (limit: Limit, used: number | null, note: string) => {
    if (used === null) return
    const share = limit.limit > 0 ? used / limit.limit : 0
    const status = statusOf(used, limit.limit)
    const confirm = limit.basis === "guess" ? " Limit to confirm." : limit.basis === "ours" ? " Our own line, not the service's." : ""
    out.push({
      key: `${limit.service}:${limit.metric}:${limit.period}`,
      service: limit.service,
      label: `${limit.label}, ${PERIOD_WORD[limit.period]}`,
      value: `${amount(limit, used)} of ${amount(limit, limit.limit)}`,
      fill: Math.max(0, Math.min(1, share)),
      pct: pctText(share),
      status,
      statusWord: STATUS_WORD[status],
      tone: STATUS_TONE[status],
      note: `${note}${confirm}`.trim(),
    })
  }

  for (const limit of LIMITS) {
    const own = (metric: string) => {
      const r = s.reading(limit.service, metric)
      if (!r) return null
      const caveat = r.note ? ` ${r.note.charAt(0).toUpperCase()}${r.note.slice(1)}.` : ""
      return { used: r.value, note: `${nameOf(limit.service)}'s own figure, read ${clock(r.capturedAt)}.${caveat}` }
    }
    const key = `${limit.service}:${limit.metric}:${limit.period}`
    if (key === "vercel:cpuSeconds:month") {
      const ms = s.monthOf("all", "cpuMs")
      add(limit, ms > 0 ? ms / 1000 : null, `Measured by the app; Vercel does not report it on this plan. ${sinceNote}`)
    } else if (key === "vercel:calls:month") {
      const n = s.monthOf(null, "calls") + s.monthOf(null, "proxyCalls")
      add(limit, n > 0 ? n : null, sinceNote)
    } else if (key === "resend:sent:day" || key === "resend:sent:month") {
      const r = own(limit.period === "day" ? "sentToday" : "sent")
      const counted = r ? null : resendCounted(s)
      if (r) add(limit, r.used, r.note)
      else if (counted && limit.period === "day")
        add(limit, counted.today, `Counted by the app, for the store day (Resend's own day runs on UTC). ${RESEND_COUNT_NOTE}`)
      else if (counted) add(limit, counted.month, `${sinceNote} ${RESEND_COUNT_NOTE}`)
    } else if (key === "upstash:commands:month") {
      const r = own("commands")
      const counted = s.monthOf(null, "redisCommands")
      if (r) add(limit, r.used, r.note)
      else add(limit, counted > 0 ? counted : null, sinceNote)
    } else {
      const r = own(limit.metric)
      if (r) add(limit, r.used, r.note)
    }
  }

  if (CHAT_DAILY_BUDGET_USD > 0) {
    const share = d.aiToday / CHAT_DAILY_BUDGET_USD
    const status = statusOf(d.aiToday, CHAT_DAILY_BUDGET_USD)
    out.push({
      key: "ai:spend:day",
      service: "openai",
      label: "AI spend, today",
      value: `${usd(d.aiToday)} of ${usd(CHAT_DAILY_BUDGET_USD)}`,
      fill: Math.max(0, Math.min(1, share)),
      pct: pctText(share),
      status,
      statusWord: STATUS_WORD[status],
      tone: STATUS_TONE[status],
      note: "Recorded per call. The line is Ask's daily stop; this figure is all AI use.",
    })
  }
  return out.sort((a, b) => RANK[b.status] - RANK[a.status] || b.fill - a.fill)
}

const nameOf = (service: string): string => SERVICES.find((x) => x.id === service)?.name ?? service

/**
 * Resend's emails as the app counted them, for when Resend's own total cannot
 * be read (its list-emails API wants a full-access key, which is not kept in
 * GitHub). Every call the app makes to Resend's host is `POST /emails` from
 * `sendEmail` in `src/lib/checks/email.ts`, so a call that was not refused
 * (429 or 5xx) is taken as one email. Resend counts each address as an email,
 * and a check report goes to every owner in one call, so this can read low.
 * Null before counting began, and when Resend's own figure is there to use.
 */
function resendCounted(s: Sums): { today: number; month: number } | null {
  if (s.byDay.size === 0) return null
  if (s.reading("resend", "sent") || s.reading("resend", "sentToday")) return null
  const sent = (n: number, refused: number) => Math.max(0, n - refused)
  return {
    today: sent(s.dayAll(s.today, "out:resend"), s.dayAll(s.today, "out:resend:refused")),
    month: sent(s.monthOf(null, "out:resend"), s.monthOf(null, "out:resend:refused")),
  }
}

const RESEND_COUNT_NOTE =
  "Each call to Resend that was not refused is taken as one email. Resend counts one email per address, and a check report to several owners is one call, so this can read low."

/** How complete today's app counts are, in words. */
function pendingWords(d: UsageData): string {
  if (!d.pendingSeen) return "App counts leave out what is still waiting in Redis: it did not answer."
  if (d.pendingCapped)
    return `App counts are short: more than ${int(PENDING_READ)} flushes are waiting for the roll-up and only the newest ${int(PENDING_READ)} are added in here.`
  return "App counts are within 5 minutes."
}

/* ── Head ─────────────────────────────────────────────────────────────── */

export interface UsageHead {
  sentence: string
  big: { label: string; value: string | null; missing?: string; sub?: string }
  status: { tone: "good" | "warn" | "bad" | "wait"; word: string }
  chips: { tone: "good" | "warn" | "bad" | "off"; text: string }[]
  fresh: string
  started: boolean
}

function headOf(d: UsageData): UsageHead {
  const s = sumsOf(d)
  const meters = metersOf(d, s)
  const act = meters.filter((m) => m.status === "act")
  const watch = meters.filter((m) => m.status === "watch")
  const top = meters[0] ?? null
  const started = s.byDay.size > 0
  const resendByApp = resendCounted(s) !== null
  // Resend's limits carry the app's own count then, so it is not "missing" a figure.
  const notConnected = SERVICES.filter(
    (x) => s.failedRead(x.id)?.note === "not connected" && !(x.id === "resend" && resendByApp),
  ).map((x) => x.name)

  let sentence: string
  if (meters.length === 0) {
    sentence = started
      ? "Counting has started, but no limit has a figure against it yet. The first roll-up fills this in."
      : "Counting has not started yet. Figures appear after the first roll-up, within two hours of going live."
  } else if (act.length > 0) {
    sentence = `${act.length === 1 ? "One limit needs" : `${act.length} limits need`} action: ${act[0].label} is at ${act[0].pct}.${watch.length > 0 ? ` ${watch.length} more to watch.` : " Nothing else is past 70%."}`
  } else if (watch.length > 0) {
    sentence = `Nothing needs action. ${watch.length === 1 ? "One limit is" : `${watch.length} limits are`} worth watching: ${watch[0].label} is at ${watch[0].pct}.`
  } else {
    sentence = `Nothing is close to a limit. The closest is ${top!.label} at ${top!.pct}.`
  }
  if (notConnected.length > 0) {
    sentence += ` ${notConnected.length} ${notConnected.length === 1 ? "service is" : "services are"} not connected yet, so ${notConnected.length === 1 ? "its" : "their"} own totals are missing.`
  }
  if (resendByApp) sentence += " Emails are the app's own count of what it sent through Resend."

  const newest = d.readings.reduce<Date | null>((a, r) => (!a || r.capturedAt > a ? r.capturedAt : a), null)
  const status: UsageHead["status"] =
    act.length > 0 ? { tone: "bad", word: "Act now" } : watch.length > 0 ? { tone: "warn", word: "Watch" } : meters.length > 0 ? { tone: "good", word: "Fine" } : { tone: "wait", word: "Waiting for the first figures" }

  return {
    sentence,
    big: top
      ? { label: `Closest limit · ${top.label}`, value: top.pct, sub: top.value }
      : { label: "Closest limit", value: null, missing: "No figures yet" },
    status,
    chips: [
      ...(act.length > 0 ? [{ tone: "bad" as const, text: `${act.length} to act on` }] : []),
      ...(watch.length > 0 ? [{ tone: "warn" as const, text: `${watch.length} to watch` }] : []),
      { tone: "off" as const, text: `${meters.length} of ${LIMITS.length + 1} limits have a figure` },
    ],
    // A long note keeps only its first sentence in view (`Note` folds the
    // rest), so a warning that today's counts are short goes first.
    fresh: ((read: string) => (d.pendingSeen && !d.pendingCapped ? `${read} ${pendingWords(d)}` : `${pendingWords(d)} ${read}`))(
      newest ? `Service totals read ${clock(newest)}.` : "No service totals read yet.",
    ),
    started,
  }
}

/* ── Summary ──────────────────────────────────────────────────────────── */

export interface UsageBar {
  key: string
  title: string
  sub?: string
  value: string
  fill: number
}

export interface UsageHour {
  key: string
  /** "2 pm" under every sixth bar and the last, else "" */
  label: string
  /** The hour has begun (store time); later hours are drawn faint. */
  reached: boolean
  /** The current hour, still filling. */
  partial: boolean
  /** Calls from the six drawn sources. */
  total: number
  segs: { source: string; value: number }[]
  ariaLabel: string
}

export interface UsageSummary {
  started: boolean
  /** Four resources, each split by source. */
  resources: { key: string; title: string; total: string; estimated: boolean; rows: UsageBar[] }[]
  /** The six sources, in drawing order, with today's calls under each name. */
  sources: { key: string; name: string; calls: string }[]
  /** What the drawing shows, with nothing picked. */
  flowNote: string
  /** What one source used, in words, for when its chip is picked. */
  picked: Record<string, string>
  limits: UsageMeter[]
  /** All 24 hours of today, store time. */
  hours: UsageHour[]
  hoursNote: string
}

/**
 * The four things a request spends. `dbQueries` counts Prisma operations (one
 * model call or one raw query), not SQL statements, so the page calls them
 * database requests and says one can run several statements.
 */
const RESOURCES: { key: string; title: string; metric: string; unit: (n: number) => string; estimated: boolean }[] = [
  { key: "cpu", title: "Vercel CPU", metric: "wallMs", unit: () => "", estimated: true },
  { key: "db", title: "Database requests", metric: "dbQueries", unit: (n) => `${int(n)} ${n === 1 ? "request" : "requests"}`, estimated: false },
  { key: "redis", title: "Redis commands", metric: "redisCommands", unit: (n) => `${int(n)} ${n === 1 ? "command" : "commands"}`, estimated: false },
  { key: "calls", title: "Server calls", metric: "calls", unit: (n) => `${int(n)} ${n === 1 ? "call" : "calls"}`, estimated: false },
]

function sharesOf(s: Sums, dayKey: string, metric: string): { total: number; rows: { source: string; value: number; share: number }[] } {
  const rows = [...SOURCE_ORDER, "other"].map((source) => ({ source, value: s.day(dayKey, source, metric) }))
  const total = rows.reduce((n, r) => n + r.value, 0)
  return { total, rows: rows.map((r) => ({ ...r, share: total > 0 ? r.value / total : 0 })) }
}

const hourName = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "am" : "pm"}`

function summaryOf(d: UsageData): UsageSummary {
  const s = sumsOf(d)
  const cpuMs = s.day(s.today, "all", "cpuMs")
  const shares = RESOURCES.map((res) => ({ res, ...sharesOf(s, s.today, res.metric) }))
  const resources = shares.map(({ res, total, rows }) => ({
    key: res.key,
    title: res.title,
    estimated: res.estimated,
    total: res.key === "cpu" ? (cpuMs > 0 ? `${duration(cpuMs / 1000)} today` : "No figure yet") : total > 0 ? `${res.unit(total)} today` : "None yet today",
    rows: rows
      .filter((r) => r.value > 0)
      .sort((a, b) => b.value - a.value)
      .map((r) => ({
        key: r.source,
        title: SOURCE_NAME[r.source] ?? r.source,
        value: pctText(r.share),
        fill: r.share,
        sub: res.key === "cpu" ? (cpuMs > 0 ? `about ${duration((cpuMs / 1000) * r.share)}` : undefined) : res.unit(r.value),
      })),
  }))

  const sources = SOURCE_ORDER.map((key) => {
    const n = s.day(s.today, key, "calls")
    return { key, name: SOURCE_NAME[key], calls: n > 0 ? `${int(n)} ${n === 1 ? "call" : "calls"}` : "None today" }
  })
  const totalOf = (key: string) => shares.find((x) => x.res.key === key)!.total
  const shareOf = (key: string, source: string) => shares.find((x) => x.res.key === key)!.rows.find((r) => r.source === source)!
  const picked = Object.fromEntries(
    SOURCE_ORDER.map((source) => {
      const part = (key: string, what: string) =>
        totalOf(key) > 0 ? `${pctText(shareOf(key, source).share)} of ${what}` : `none of ${what} (none counted yet)`
      const verb = source === "tv" || source === "sync" ? "use" : "uses"
      return [
        source,
        `Today ${SOURCE_NAME[source]} ${verb} ${part("cpu", "Vercel CPU (estimated)")}, ${part("db", "database requests")}, ${part("redis", "Redis commands")} and ${part("calls", "server calls")}.`,
      ]
    }),
  )
  const other = shareOf("calls", "other")
  const flowNote = [
    "Each band is as thick as the source's share of what it flows into.",
    other.value > 0 ? `Sign-in and other pages, ${pctText(other.share)} of server calls, are the gap at the foot of each.` : "",
    "Vercel CPU's split is estimated from time spent in requests. A database request is one call through Prisma, and one can run several SQL statements.",
  ]
    .filter(Boolean)
    .join(" ")

  const nowHour = storeHour(d.now)
  const byHour = Array.from({ length: 24 }, () => new Map<string, number>())
  for (const h of d.hours) {
    if (storeDay(h.hour) !== s.today) continue
    const m = byHour[storeHour(h.hour)]
    m.set(h.source, (m.get(h.source) ?? 0) + h.value)
  }
  let otherCalls = 0
  const drawn = new Set<string>(SOURCE_ORDER)
  const hours = byHour.map((m, h): UsageHour => {
    const segs = SOURCE_ORDER.map((source) => ({ source, value: m.get(source) ?? 0 }))
    const total = segs.reduce((n, x) => n + x.value, 0)
    for (const [source, v] of m) if (!drawn.has(source)) otherCalls += v
    const reached = h <= nowHour
    const parts = segs.filter((x) => x.value > 0).map((x) => `${SOURCE_NAME[x.source]} ${int(x.value)}`)
    return {
      key: String(h),
      label: h % 6 === 0 || h === 23 ? hourName(h) : "",
      reached,
      partial: h === nowHour,
      total,
      segs,
      ariaLabel: !reached
        ? `${hourName(h)}: not yet`
        : `${hourName(h)}${h === nowHour ? ", so far" : ""}: ${int(total)} calls${parts.length > 0 ? ` (${parts.join(", ")})` : ""}`,
    }
  })

  return {
    started: s.byDay.size > 0,
    resources,
    sources,
    flowNote,
    picked,
    limits: metersOf(d, s).slice(0, 4),
    hours,
    hoursNote: [
      "Server calls each hour today, store time. The current hour is still filling; hours not yet reached are faint.",
      otherCalls > 0 ? `Sign-in and other pages, ${int(otherCalls)} calls, are left out of the bars.` : "",
    ]
      .filter(Boolean)
      .join(" "),
  }
}

/* ── Sources ──────────────────────────────────────────────────────────── */

export interface UsageSourceCard {
  key: string
  name: string
  how: string
  calls: string
  vs: string
  bars: UsageBar[]
}

export interface UsageSources {
  started: boolean
  cards: UsageSourceCard[]
  note: string
}

function sourcesOf(d: UsageData): UsageSources {
  const s = sumsOf(d)
  const shares = Object.fromEntries(RESOURCES.map((r) => [r.key, sharesOf(s, s.today, r.metric)]))
  const hadYesterday = s.byDay.has(s.yesterday)
  const cards = SOURCE_ORDER.map((source): UsageSourceCard => {
    const today = s.day(s.today, source, "calls")
    const before = s.day(s.yesterday, source, "calls")
    return {
      key: source,
      name: SOURCE_NAME[source],
      how: SOURCE_HOW[source],
      calls: int(today),
      vs: !hadYesterday ? "No count for yesterday" : before > 0 ? `${int(before)} all of yesterday` : "None yesterday",
      bars: RESOURCES.filter((r) => r.key !== "calls").map((r) => {
        const row = shares[r.key].rows.find((x) => x.source === source)
        return {
          key: r.key,
          title: r.estimated ? `${r.title} (estimated)` : r.title,
          value: pctText(row?.share ?? 0),
          fill: row?.share ?? 0,
        }
      }),
    }
  })
  return {
    started: s.byDay.size > 0,
    cards,
    note: "Each bar is this source's share of today's total. Vercel CPU cannot be measured per source, because one server instance serves several requests at once, so that share is the source's share of time spent in requests.",
  }
}

/* ── Services ─────────────────────────────────────────────────────────── */

export interface UsageService {
  key: string
  name: string
  use: string
  status: LimitStatus | "off"
  statusWord: string
  tone: "good" | "warn" | "bad" | "off"
  /** One line under the name. */
  line: string
  meters: UsageMeter[]
  facts: { k: string; v: string }[]
}

export interface UsageKey {
  id: string
  service: string
  serviceName: string
  label: string
  /** "2027-01-12", or "" with no end date: the value a date field takes. */
  endsAt: string
  note: string
  /** "Ends 2027-01-12, in 45 days" */
  when: string
  status: LimitStatus
  statusWord: string
  tone: "good" | "warn" | "bad"
}

export interface UsageCpuCheck {
  /** The app's own measure this month, labelled on the page "measured by the app". */
  app: string
  /** Vercel's dashboard figure as typed, with when; null before anyone has. */
  vercel: string | null
  /** The gap between them, in words. */
  gap: string
}

export interface UsageServices {
  rows: UsageService[]
  /** How many to show before "Show all". */
  first: number
  /** Every key end date, soonest first. */
  keys: UsageKey[]
  keysFirst: number
  serviceOptions: { id: string; name: string }[]
  cpuCheck: UsageCpuCheck
  how: string
}

function servicesOf(d: UsageData): UsageServices {
  const s = sumsOf(d)
  const meters = metersOf(d, s)
  const rows = SERVICES.map((svc): UsageService => {
    const mine = meters.filter((m) => m.service === svc.id)
    const callsToday = s.dayAll(s.today, `out:${svc.id}`)
    const refused = s.dayAll(s.today, `out:${svc.id}:refused`)
    const failed = s.failedRead(svc.id)
    const byApp = svc.id === "resend" && resendCounted(s) !== null
    const keys = d.keys.filter((k) => k.service === svc.id)
    const keyWorst = keys.reduce<LimitStatus>((w, k) => (RANK[keyStatus(k.endsAt, d.now)] > RANK[w] ? keyStatus(k.endsAt, d.now) : w), "ok")
    const worst = mine.reduce<LimitStatus>((w, m) => (RANK[m.status] > RANK[w] ? m.status : w), keyWorst)

    const facts: { k: string; v: string }[] = []
    if (svc.id !== "vercel" && svc.id !== "neon") {
      facts.push({ k: "Calls from the app today", v: int(callsToday) })
      facts.push({ k: "Refused today (429 or 5xx)", v: int(refused) })
    }
    if (svc.id === "openai" || svc.id === "gemini") {
      facts.push({ k: "All AI spend this month", v: usd(d.aiMonth) })
    }
    if (svc.id === "pusher" && typeof d.tvSockets === "number") {
      facts.push({ k: "TV sockets open now", v: int(d.tvSockets) })
    }
    if (failed) {
      facts.push({
        k: "Its own total",
        v:
          failed.note === "not connected"
            ? byApp
              ? "Not read from Resend; the emails figures are the app's own count"
              : "Not connected: its read key is not set"
            : `Last read failed ${clock(failed.capturedAt)}: ${failed.note ?? "no reason given"}`,
      })
    }
    for (const k of keys) {
      facts.push({
        k: `Key · ${k.label}`,
        v: k.endsAt ? `ends ${k.endsAt.toISOString().slice(0, 10)}${k.note ? ` · ${k.note}` : ""}` : (k.note ?? "no end date"),
      })
    }

    const hasAnything = mine.length > 0 || callsToday > 0 || keys.length > 0
    const top = mine[0]
    return {
      key: svc.id,
      name: svc.name,
      use: svc.use,
      status: hasAnything ? worst : "off",
      statusWord: hasAnything ? STATUS_WORD[worst] : "No figures yet",
      tone: hasAnything ? STATUS_TONE[worst] : "off",
      line: top ? `${top.label}: ${top.value} (${top.pct})` : callsToday > 0 ? `${int(callsToday)} ${callsToday === 1 ? "call" : "calls"} today, no published limit` : failed?.note === "not connected" ? "Not connected yet" : "Nothing counted yet today",
      meters: mine,
      facts,
    }
  })
  rows.sort((a, b) => (RANK[b.status as LimitStatus] ?? -1) - (RANK[a.status as LimitStatus] ?? -1) || (b.meters[0]?.fill ?? -1) - (a.meters[0]?.fill ?? -1))
  const keys = [...d.keys]
    .sort((a, b) => (a.endsAt?.getTime() ?? Infinity) - (b.endsAt?.getTime() ?? Infinity) || a.label.localeCompare(b.label))
    .map((k): UsageKey => {
      const status = keyStatus(k.endsAt, d.now)
      const left = k.endsAt ? Math.ceil((k.endsAt.getTime() - d.now.getTime()) / 86_400_000) : null
      return {
        id: k.id,
        service: k.service,
        serviceName: nameOf(k.service),
        label: k.label,
        endsAt: k.endsAt ? k.endsAt.toISOString().slice(0, 10) : "",
        note: k.note ?? "",
        when:
          left === null
            ? "No end date"
            : left < 0
              ? `Ended ${k.endsAt!.toISOString().slice(0, 10)}`
              : left === 0
                ? "Ends today"
                : `Ends ${k.endsAt!.toISOString().slice(0, 10)}, in ${int(left)} ${left === 1 ? "day" : "days"}`,
        status,
        statusWord: status === "ok" ? "Fine" : status === "watch" ? "Watch" : "Act now",
        tone: STATUS_TONE[status],
      }
    })
  return {
    rows,
    first: 8,
    keys,
    keysFirst: 6,
    serviceOptions: SERVICES.map((x) => ({ id: x.id, name: x.name })),
    cpuCheck: cpuCheckOf(d, s),
    how: "Every call the app makes to an outside service is counted with the part of the app that caused it. Where a service reports its own usage, that figure is read every two hours while the stores are open and shown instead of the count. A limit goes to Watch at 70% and to Act now at 90%, and a key goes to Watch 60 days before it ends.",
  }
}

/**
 * The app's own CPU measure beside the figure a developer typed in from
 * Vercel's dashboard. The app's figure is compared through the end of the
 * store day the dashboard figure was typed, so both cover the same days.
 */
function cpuCheckOf(d: UsageData, s: Sums): UsageCpuCheck {
  const appSeconds = s.monthOf("all", "cpuMs") / 1000
  const app = appSeconds > 0 ? `${duration(appSeconds)} this month` : "Nothing measured yet this month"
  const typed = d.readings.find((r) => r.service === "vercel" && r.metric === "cpuDashboard" && r.ok) ?? null
  const late = s.firstDay && s.firstDay > `${s.month}-01`
  const since = late
    ? ` The app began counting on ${Number(s.firstDay!.slice(5, 7))}/${Number(s.firstDay!.slice(8))}, so it reads lower than Vercel until it has counted a whole month.`
    : ""
  if (!typed) {
    return { app, vercel: null, gap: `No figure from Vercel's dashboard yet. Type it in to see how far the app's measure is from Vercel's own.${since}` }
  }
  const typedDay = storeDay(typed.capturedAt)
  const vercel = `${duration(typed.value)}, typed in ${clock(typed.capturedAt)}`
  if (!typedDay.startsWith(s.month)) {
    return { app, vercel, gap: "That figure is from an earlier month. Type this month's to compare." }
  }
  let ms = 0
  for (const [dayKey, sources] of s.byDay) {
    if (dayKey.startsWith(s.month) && dayKey <= typedDay) ms += sources.get("all")?.get("cpuMs") ?? 0
  }
  const measured = ms / 1000
  if (!(typed.value > 0) || measured <= 0) {
    return { app, vercel, gap: `The app had measured nothing by the end of that day, so there is nothing to compare yet.${since}` }
  }
  const diff = measured - typed.value
  const share = Math.abs(diff) / typed.value
  const gap =
    share < 0.02
      ? `By the end of that day the app had measured ${duration(measured)}: within 2% of Vercel's figure.`
      : `By the end of that day the app had measured ${duration(measured)}, ${pctText(share)} ${diff < 0 ? "less" : "more"} than Vercel's figure (${duration(Math.abs(diff))} ${diff < 0 ? "short" : "over"}).`
  return { app, vercel, gap: `${gap}${diff < 0 ? since : ""}` }
}
/* ── Live ─────────────────────────────────────────────────────────────── */

export interface UsageLive {
  tiles: { key: string; label: string; value: string; sub: string; tone?: "good" | "warn" | "bad" }[]
  note: string
}

function liveOf(d: UsageData): UsageLive {
  const s = sumsOf(d)
  return {
    tiles: [
      {
        key: "conn",
        label: "Database connections open",
        value: d.connections === null ? "Not readable" : int(d.connections),
        sub: "Counted by the database as this page loaded, this page's own included.",
      },
      {
        key: "tv",
        label: "TVs with a socket open",
        value: d.tvSockets === "off" ? "Push is off" : d.tvSockets === null ? "Pusher did not answer" : int(d.tvSockets),
        sub: "Read from Pusher. A TV without a socket checks in more often.",
      },
      {
        key: "calls",
        label: "Server calls so far today",
        value: int(s.dayAll(s.today, "calls")),
        sub: `Includes the counts still waiting in Redis. ${pendingWords(d)}`,
      },
    ],
    note: "This page does not refresh itself. Press Refresh to read these again.",
  }
}

/* ── Days ─────────────────────────────────────────────────────────────── */

export interface UsageDay {
  key: string
  /** Day of the month, "5" */
  n: string
  /** counted: has app counts. none: before counting began, or nothing came in. future: not yet. */
  state: "counted" | "none" | "future"
  /** 0 for none and future; 1 (quiet) to 4 (busiest of the month) for a counted day. */
  level: 0 | 1 | 2 | 3 | 4
  partial: boolean
  /** "Friday, November 28" */
  title: string
  /** "November 28, so far: 9,200 calls" */
  ariaLabel: string
  total: string
  value: number
  rows: (UsageBar & { source: string })[]
}

export interface UsageDays {
  started: boolean
  title: string
  /** Blank cells before the 1st, Sunday first. */
  lead: number
  weekdays: string[]
  days: UsageDay[]
  /** The day opened when nothing is picked: today, or the last counted day. */
  initial: string | null
  note: string
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

function daysOf(d: UsageData): UsageDays {
  const s = sumsOf(d)
  const [y, m] = s.month.split("-").map(Number)
  const first = new Date(Date.UTC(y, m - 1, 1))
  const inMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const monthName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long" }).format(first)
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", weekday: "long" })
  const totals = Array.from({ length: inMonth }, (_, i) => {
    const key = `${s.month}-${String(i + 1).padStart(2, "0")}`
    return { key, ...sharesOf(s, key, "calls") }
  })
  const max = Math.max(0, ...totals.map((t) => t.total))
  const days = totals.map(({ key, total, rows }, i): UsageDay => {
    const n = i + 1
    const future = key > s.today
    const counted = !future && total > 0
    const partial = key === s.today
    const title = `${weekday.format(new Date(Date.UTC(y, m - 1, n)))}, ${monthName} ${n}`
    return {
      key,
      n: String(n),
      state: future ? "future" : counted ? "counted" : "none",
      level: counted && max > 0 ? (Math.max(1, Math.ceil((total / max) * 4)) as 1 | 2 | 3 | 4) : 0,
      partial,
      title,
      ariaLabel: future
        ? `${monthName} ${n}: not yet`
        : counted
          ? `${monthName} ${n}${partial ? ", so far" : ""}: ${int(total)} calls`
          : `${monthName} ${n}: no count${s.firstDay === null || key < s.firstDay ? ", counting had not begun" : ""}`,
      total: counted ? `${int(total)} calls` : "No count",
      value: total,
      rows: rows
        .filter((r) => r.value > 0)
        .sort((a, b) => b.value - a.value)
        .map((r) => ({ key: r.source, source: r.source, title: SOURCE_NAME[r.source] ?? r.source, value: int(r.value), fill: r.share, sub: pctText(r.share) })),
    }
  })
  const counted = days.filter((x) => x.state === "counted")
  return {
    started: counted.length > 0,
    title: `${monthName}, day by day`,
    lead: first.getUTCDay(),
    weekdays: WEEKDAYS,
    days,
    initial: days.find((x) => x.partial && x.state === "counted")?.key ?? counted.at(-1)?.key ?? null,
    note: `Store days. A day with no count is one before counting began on ${s.firstDay ? `${monthName} ${Number(s.firstDay.slice(8))}` : "the first roll-up"}, not a quiet one. Hours are kept for 35 days, then added up by day.`,
  }
}

/* ── Sections ─────────────────────────────────────────────────────────── */

export interface UsageSections {
  head: SectionData<UsageHead>
  summary: SectionData<UsageSummary>
  sources: SectionData<UsageSources>
  services: SectionData<UsageServices>
  live: SectionData<UsageLive>
  days: SectionData<UsageDays>
}

export function getUsageSectionPromises(): StreamedSections<UsageSections> {
  const dataP = classify(() => loadUsage(), {
    retryAction: "retryUsage",
    // An empty database is a state this page describes in words ("counting
    // has not started"), not the generic empty panel.
    isEmpty: () => false,
    emptyReason: "no_match",
  })
  const s = <T,>(f: (d: UsageData) => T) => guardSection(dataP.then((sd) => mapReady(sd, f)), "retryUsage")
  return {
    head: s(headOf),
    summary: s(summaryOf),
    sources: s(sourcesOf),
    services: s(servicesOf),
    live: s(liveOf),
    days: s(daysOf),
  }
}

export async function getUsageSections(): Promise<UsageSections> {
  return awaitSections(getUsageSectionPromises())
}

/** For tests: the pure views over a loaded snapshot. */
export const usageViews = { headOf, summaryOf, sourcesOf, servicesOf, liveOf, daysOf, loadUsage }
export type { UsageData }
