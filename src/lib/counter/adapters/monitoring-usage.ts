import { prisma } from "@/lib/prisma"
import { Prisma } from "@/generated/prisma/client"
import { getRedis } from "@/lib/cache/redis"
import { CHAT_DAILY_BUDGET_USD } from "@/lib/chat/spend-cap"
import { openTvChannels } from "@/lib/screens/push"
import { PENDING_KEY } from "@/lib/usage/flush"
import { keyStatus, LIMITS, statusOf, type Limit, type LimitStatus } from "@/lib/usage/limits"
import { USAGE_TIME_ZONE } from "@/lib/usage/retention"
import { parsePending } from "@/lib/usage/rollup"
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

/** The outside services the app calls. `out` is the meter's name for it. */
const SERVICES: { id: string; name: string; use: string; billed?: boolean }[] = [
  { id: "vercel", name: "Vercel", use: "Runs the app: every page, sync and TV check-in." },
  { id: "neon", name: "Neon", use: "The database.", billed: true },
  { id: "upstash", name: "Upstash Redis", use: "Saved answers, request limits and TV check-ins." },
  { id: "r2", name: "Cloudflare R2", use: "Check photos, TV pictures, invoice files and nightly backups." },
  { id: "openai", name: "OpenAI", use: "Ask, thread titles, voice notes and ingredient matching.", billed: true },
  { id: "gemini", name: "Google Gemini", use: "Reads invoice PDFs into line items.", billed: true },
  { id: "resend", name: "Resend", use: "Missed-check alerts, invites and price alerts by email." },
  { id: "pusher", name: "Pusher", use: "Tells each TV the moment its pictures change." },
  { id: "github", name: "GitHub Actions", use: "Runs every scheduled sync and the nightly forecast." },
  { id: "microsoft", name: "Microsoft 365", use: "Reads the invoice mailbox." },
  { id: "otter", name: "Otter", use: "Sales, orders, menu items and ratings." },
  { id: "harri", name: "Harri", use: "Labor hours, positions and time-clock alerts." },
  { id: "predicthq", name: "PredictHQ", use: "Local events that feed the sales forecast." },
  { id: "open-meteo", name: "Open-Meteo", use: "Weather for the forecast." },
  { id: "shop", name: "Shop site", use: "Shop orders and refunds." },
]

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

/** The store day (YYYY-MM-DD) an instant falls in. */
export function storeDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: USAGE_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at)
}

const storeHour = (at: Date): number =>
  Number(new Intl.DateTimeFormat("en-US", { timeZone: USAGE_TIME_ZONE, hour: "numeric", hourCycle: "h23" }).format(at))

/* ── Load ─────────────────────────────────────────────────────────────── */

type DayRow = { day: string; source: string; metric: string; value: number }
type HourRow = { hour: Date; source: string; value: number }
type ReadingRow = { service: string; metric: string; value: number; ok: boolean; note: string | null; capturedAt: Date }
type KeyRow = { service: string; label: string; endsAt: Date | null; note: string | null }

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
}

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
    prisma.serviceKey.findMany({ select: { service: true, label: true, endsAt: true, note: true } }),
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
    redis ? redis.lrange(PENDING_KEY, 0, 999).catch(() => null) : Promise.resolve(null),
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
    } else if (key === "resend:sent:day") {
      const r = own("sentToday")
      if (r) add(limit, r.used, r.note)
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
  const notConnected = SERVICES.filter((x) => s.failedRead(x.id)?.note === "not connected").map((x) => x.name)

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
    fresh: newest
      ? `Service totals read ${clock(newest)}. App counts are within 5 minutes${d.pendingSeen ? "" : ", less what is still waiting in Redis (it did not answer)"}.`
      : "No service totals read yet.",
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

export interface UsageSummary {
  started: boolean
  /** Four resources, each split by source. */
  resources: { key: string; title: string; total: string; estimated: boolean; rows: UsageBar[] }[]
  limits: UsageMeter[]
  hours: { key: string; label: string; value: number; top: string; partial: boolean; ariaLabel: string }[]
  hoursNote: string
}

const RESOURCES: { key: string; title: string; metric: string; unit: (n: number) => string; estimated: boolean }[] = [
  { key: "cpu", title: "Vercel CPU", metric: "wallMs", unit: () => "", estimated: true },
  { key: "db", title: "Database queries", metric: "dbQueries", unit: (n) => `${int(n)} queries`, estimated: false },
  { key: "redis", title: "Redis commands", metric: "redisCommands", unit: (n) => `${int(n)} commands`, estimated: false },
  { key: "calls", title: "Server calls", metric: "calls", unit: (n) => `${int(n)} calls`, estimated: false },
]

function sharesOf(s: Sums, dayKey: string, metric: string): { total: number; rows: { source: string; value: number; share: number }[] } {
  const rows = [...SOURCE_ORDER, "other"].map((source) => ({ source, value: s.day(dayKey, source, metric) }))
  const total = rows.reduce((n, r) => n + r.value, 0)
  return { total, rows: rows.map((r) => ({ ...r, share: total > 0 ? r.value / total : 0 })) }
}

function summaryOf(d: UsageData): UsageSummary {
  const s = sumsOf(d)
  const cpuMs = s.day(s.today, "all", "cpuMs")
  const resources = RESOURCES.map((res) => {
    const { total, rows } = sharesOf(s, s.today, res.metric)
    return {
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
    }
  })

  const nowHour = storeHour(d.now)
  const byHour = new Array<number>(24).fill(0)
  for (const h of d.hours) {
    if (storeDay(h.hour) === s.today) byHour[storeHour(h.hour)] += h.value
  }
  const label = (h: number) => `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "am" : "pm"}`
  const hours = byHour.map((value, h) => ({
    key: String(h),
    label: h % 6 === 0 || h === 23 ? label(h) : "",
    value,
    top: value > 0 ? int(value) : "",
    partial: h === nowHour,
    ariaLabel: `${label(h)}: ${int(value)} calls`,
  }))

  return {
    started: s.byDay.size > 0,
    resources,
    limits: metersOf(d, s).slice(0, 4),
    hours: hours.slice(0, nowHour + 1),
    hoursNote: "Server calls each hour today, store time. The current hour is still filling.",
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

export interface UsageServices {
  rows: UsageService[]
  /** How many to show before "Show all". */
  first: number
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
        v: failed.note === "not connected" ? "Not connected: its read key is not set" : `Last read failed ${clock(failed.capturedAt)}: ${failed.note ?? "no reason given"}`,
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
      line: top ? `${top.label}: ${top.value} (${top.pct})` : callsToday > 0 ? `${int(callsToday)} calls today, no published limit` : failed?.note === "not connected" ? "Not connected yet" : "Nothing counted yet today",
      meters: mine,
      facts,
    }
  })
  rows.sort((a, b) => (RANK[b.status as LimitStatus] ?? -1) - (RANK[a.status as LimitStatus] ?? -1) || (b.meters[0]?.fill ?? -1) - (a.meters[0]?.fill ?? -1))
  return {
    rows,
    first: 8,
    how: "Every call the app makes to an outside service is counted with the part of the app that caused it. Where a service reports its own usage, that figure is read every two hours while the stores are open and shown instead of the count. A limit goes to Watch at 70% and to Act now at 90%, and a key goes to Watch 60 days before it ends.",
  }
}

/* ── Live ─────────────────────────────────────────────────────────────── */

export interface UsageLive {
  tiles: { key: string; label: string; value: string; sub: string; tone?: "good" | "warn" | "bad" }[]
  note: string
}

function liveOf(d: UsageData): UsageLive {
  const s = sumsOf(d)
  const waiting = d.pendingSeen ? "read" : "Redis did not answer"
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
        sub: `Includes counts still waiting in Redis (${waiting}).`,
      },
    ],
    note: "This page does not refresh itself. Press Refresh to read these again.",
  }
}

/* ── Days ─────────────────────────────────────────────────────────────── */

export interface UsageDays {
  started: boolean
  title: string
  days: { key: string; label: string; value: number; top: string; partial: boolean; ariaLabel: string; rows: UsageBar[]; total: string }[]
  note: string
}

function daysOf(d: UsageData): UsageDays {
  const s = sumsOf(d)
  const monthName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long" }).format(new Date(`${s.month}-01T00:00:00Z`))
  const keys = [...s.byDay.keys()].filter((k) => k.startsWith(s.month)).sort()
  const days = keys.map((key) => {
    const { total, rows } = sharesOf(s, key, "calls")
    const n = Number(key.slice(8))
    return {
      key,
      label: String(n),
      value: total,
      top: total >= 1000 ? `${(total / 1000).toFixed(1)}k` : int(total),
      partial: key === s.today,
      ariaLabel: `${monthName} ${n}: ${int(total)} calls`,
      total: `${int(total)} calls`,
      rows: rows
        .filter((r) => r.value > 0)
        .sort((a, b) => b.value - a.value)
        .map((r) => ({ key: r.source, title: SOURCE_NAME[r.source] ?? r.source, value: int(r.value), fill: r.share, sub: pctText(r.share) })),
    }
  })
  return {
    started: days.length > 0,
    title: `${monthName}, day by day`,
    days,
    note: "Store days. Hours are kept for 35 days, then added up by day.",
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
