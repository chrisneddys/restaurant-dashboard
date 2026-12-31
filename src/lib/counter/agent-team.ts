/**
 * The agent team's status, read and turned into what the Agents page shows.
 *
 * The four scheduled agents (night checker, page checker, fixer, weekly
 * review) write one JSON note at the start and end of every run, into the
 * body of a GitHub issue ("Agent status board", #348). The rules they follow
 * are in issue #346, "Status board". This module only reads that note: it
 * never invents a run, an issue or a number. Until the agents have run, every
 * figure here is a true zero and every list is empty.
 *
 * Releases come from the release branch's own push history on GitHub (see
 * `adapters/agents.ts`), with the note's `releases` as a fallback.
 */

export const AGENT_AREAS = ["frontend", "backend", "queries", "jobs", "live-data", "code"] as const
export type AgentArea = (typeof AGENT_AREAS)[number]

/** Floors of the building, bottom to top, with the words the owner reads. */
export const FLOORS: { id: AgentArea; name: string; what: string }[] = [
  { id: "code", name: "Code and tests", what: "build, checks, CI" },
  { id: "live-data", name: "Live data", what: "numbers in the database" },
  { id: "jobs", name: "Jobs and syncs", what: "Otter, Harri, invoices" },
  { id: "queries", name: "Queries", what: "how figures load" },
  { id: "backend", name: "Server", what: "logins, actions, emails" },
  { id: "frontend", name: "Pages", what: "desk and phone screens" },
]

export type AgentId = "checker" | "page-checker" | "fixer" | "weekly-review"

export interface AgentDef {
  id: AgentId
  name: string
  img: string
  when: string
  /** Where it looks when its run note names no areas. */
  usual: AgentArea[]
  /** Pacific wall-clock schedule: days 0 = Sunday. */
  sched: { days: number[]; h: number; m: number }
}

export const AGENTS: AgentDef[] = [
  { id: "checker", name: "Night checker", img: "/agents/checker.webp", when: "Every night, 3:47 AM", usual: ["jobs", "backend", "live-data", "queries", "code"], sched: { days: [0, 1, 2, 3, 4, 5, 6], h: 3, m: 47 } },
  { id: "page-checker", name: "Page checker", img: "/agents/page.webp", when: "Mon and Thu, 2:17 AM", usual: ["frontend"], sched: { days: [1, 4], h: 2, m: 17 } },
  { id: "fixer", name: "Fixer", img: "/agents/fixer.webp", when: "Every day, 4:41 AM", usual: ["frontend", "backend", "queries", "jobs", "code"], sched: { days: [0, 1, 2, 3, 4, 5, 6], h: 4, m: 41 } },
  { id: "weekly-review", name: "Weekly review", img: "/agents/review.webp", when: "Sunday, 9:23 PM", usual: ["code"], sched: { days: [0], h: 21, m: 23 } },
]

export interface FoundItem { n: number | null; title: string; area: AgentArea | null; severity: "high" | "medium" | "low" | null }
export interface FixedItem { n: number | null; title: string; area: AgentArea | null }
export interface AgentRun {
  agent: string
  start: string | null
  end: string | null
  areas: AgentArea[]
  found: FoundItem[]
  fixed: FixedItem[]
  pr: number | null
  result: string
}
export interface AgentState { state: "running" | "idle" | "failed"; lastStart: string | null; lastEnd: string | null; now: string; areas: AgentArea[] }
export interface AgentStatus {
  updated: string | null
  agents: Partial<Record<AgentId, AgentState>>
  runs: AgentRun[]
  waitingForYes: number
  releases: string[]
}

/* ── Parsing: the note is written by agents, so nothing in it is trusted ── */

const str = (v: unknown): string => (typeof v === "string" ? v.slice(0, 300) : "")
const isoOrNull = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null)
const intOrNull = (v: unknown): number | null => (Number.isInteger(v) && (v as number) > 0 ? (v as number) : null)
const area = (v: unknown): AgentArea | null => (AGENT_AREAS as readonly string[]).includes(v as string) ? (v as AgentArea) : null
const areas = (v: unknown): AgentArea[] => (Array.isArray(v) ? v.map(area).filter((a): a is AgentArea => a !== null) : [])
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {})

function parseRun(raw: unknown): AgentRun {
  const r = obj(raw)
  const runAreas = areas(r.areas)
  const foundRaw = Array.isArray(r.found) && r.found.length ? r.found : Array.isArray(r.issues) ? r.issues.map((n) => ({ n })) : []
  const found = foundRaw.map((x, i): FoundItem => {
    const o = obj(x)
    const sev = o.severity
    return {
      n: intOrNull(o.n),
      title: str(o.title),
      area: area(o.area) ?? runAreas[i % Math.max(1, runAreas.length)] ?? null,
      severity: sev === "high" || sev === "medium" || sev === "low" ? sev : null,
    }
  })
  const fixedRaw = Array.isArray(r.fixedItems) && r.fixedItems.length ? r.fixedItems : Array.isArray(r.fixed) ? r.fixed : []
  const fixed = fixedRaw.map((x): FixedItem => {
    const o: Record<string, unknown> = typeof x === "object" ? obj(x) : { n: x }
    return { n: intOrNull(o.n), title: str(o.title), area: area(o.area) }
  })
  return { agent: str(r.agent), start: isoOrNull(r.start), end: isoOrNull(r.end), areas: runAreas, found, fixed, pr: intOrNull(r.pr), result: str(r.result) }
}

export function parseAgentStatus(raw: unknown): AgentStatus {
  const d = obj(raw)
  const agentsRaw = obj(d.agents)
  const agents: AgentStatus["agents"] = {}
  for (const a of AGENTS) {
    const s = obj(agentsRaw[a.id])
    if (!Object.keys(s).length) continue
    const st = s.state === "running" || s.state === "failed" ? s.state : "idle"
    agents[a.id] = { state: st, lastStart: isoOrNull(s.lastStart), lastEnd: isoOrNull(s.lastEnd), now: str(s.now), areas: areas(s.areas) }
  }
  const wait = d.waitingForYes
  return {
    updated: isoOrNull(d.updated),
    agents,
    runs: (Array.isArray(d.runs) ? d.runs : []).slice(0, 60).map(parseRun),
    waitingForYes: Number.isInteger(wait) && (wait as number) >= 0 ? (wait as number) : 0,
    releases: (Array.isArray(d.releases) ? d.releases : []).map(isoOrNull).filter((x): x is string => x !== null),
  }
}

/** Pulls the JSON block out of the status issue's body. Throws when it is missing or broken. */
export function statusFromIssueBody(body: string): AgentStatus {
  const between = body.split("<!-- agent-status:start -->")[1]?.split("<!-- agent-status:end -->")[0]
  if (!between) throw new Error("The agents' status note has no status block")
  const json = between.replace(/^\s*```(?:json)?/, "").replace(/```\s*$/, "")
  return parseAgentStatus(JSON.parse(json))
}

/* ── Pacific time ── */

const TZ = "America/Los_Angeles"
const DAY = 864e5

function laParts(t: Date) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
      .formatToParts(t)
      .map((x) => [x.type, x.value]),
  )
  return { off: Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - t.getTime(), y: +p.year, mo: +p.month - 1, d: +p.day }
}

/** A Pacific calendar day, as a number that steps by `DAY`. */
export const laDay = (t: string | number | Date): number => {
  const L = laParts(new Date(t))
  return Date.UTC(L.y, L.mo, L.d)
}

export function nextRun(s: AgentDef["sched"], now: Date): Date | null {
  const L = laParts(now)
  for (let k = 0; k < 9; k++) {
    const wall = Date.UTC(L.y, L.mo, L.d + k, s.h, s.m)
    const t = wall - L.off
    if (s.days.includes(new Date(wall).getUTCDay()) && t > now.getTime()) return new Date(t)
  }
  return null
}

export const whenPacific = (t: string | Date | null): string =>
  t ? new Date(t).toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never"

/* ── What the page shows ── */

export type FloorHealth = "clean" | "open" | "urgent"
export interface FloorView { id: AgentArea; name: string; what: string; health: FloorHealth; open: number }
export interface AgentCard {
  id: AgentId; name: string; img: string; when: string
  state: "running" | "idle" | "failed"; now: string
  last: string; next: string
  /** Seven Pacific days, oldest first: things found or fixed that day. */
  week: number[]
  weekLine: string
  /** Floors it is on now, empty when resting. */
  checking: AgentArea[]
}
export interface FeedLine { at: string; agent: string; img: string; kind: "found" | "fixed" | "note"; text: string; issue: number | null; pr: number | null; urgent: boolean }
export interface TimelineDay { day: number; found: number; fixed: number; release: boolean }

export interface AgentTeamView {
  answer: string
  found30: number
  fixed30: number
  waiting: number
  daysSinceRelease: number | null
  lastRelease: string | null
  floors: FloorView[]
  agents: AgentCard[]
  feed: FeedLine[]
  timeline: TimelineDay[]
  /** When the agents last wrote, for the freshness line. */
  updated: string | null
}

export function agentTeamView(status: AgentStatus, releases: string[], now: Date): AgentTeamView {
  const since = now.getTime() - 30 * DAY
  const found: (FoundItem & { at: string; agent: string })[] = []
  const fixed: (FixedItem & { at: string; agent: string; pr: number | null })[] = []
  for (const r of status.runs) {
    const at = r.end ?? r.start
    if (!at) continue
    for (const f of r.found) found.push({ ...f, at, agent: r.agent })
    for (const f of r.fixed) fixed.push({ ...f, at, agent: r.agent, pr: r.pr })
  }
  const done = new Set(fixed.map((f) => f.n).filter((n) => n !== null))

  const floors = FLOORS.map((f): FloorView => {
    const open = found.filter((x) => x.area === f.id && !(x.n !== null && done.has(x.n)))
    return { ...f, open: open.length, health: open.some((x) => x.severity === "high") ? "urgent" : open.length ? "open" : "clean" }
  })

  const today = laDay(now)
  const week = Array.from({ length: 7 }, (_, i) => today - (6 - i) * DAY)
  const agents = AGENTS.map((a): AgentCard => {
    const s = status.agents[a.id]
    const counts = week.map((d) => found.filter((x) => x.agent === a.id && laDay(x.at) === d).length + fixed.filter((x) => x.agent === a.id && laDay(x.at) === d).length)
    const total = counts.reduce((p, c) => p + c, 0)
    const ran = status.runs.some((r) => r.agent === a.id && (r.end ?? r.start) && laDay((r.end ?? r.start)!) >= week[0])
    const state = s?.state ?? "idle"
    const nr = nextRun(a.sched, now)
    return {
      id: a.id, name: a.name, img: a.img, when: a.when, state,
      now: s?.now || "No status yet.",
      last: whenPacific(s?.lastEnd ?? s?.lastStart ?? null),
      next: nr ? whenPacific(nr) : "—",
      week: counts,
      weekLine: total ? `This week: ${total} found or fixed` : ran ? "This week: ran, nothing to report" : "This week: no runs yet",
      checking: state === "running" ? (s?.areas.length ? s.areas : a.usual) : [],
    }
  })

  const byId = (id: string) => AGENTS.find((a) => a.id === id)
  const feed: FeedLine[] = []
  for (const f of found) feed.push({ at: f.at, agent: byId(f.agent)?.name ?? "A robot", img: byId(f.agent)?.img ?? "", kind: "found", text: f.title || (f.n ? `problem #${f.n}` : "a problem"), issue: f.n, pr: null, urgent: f.severity === "high" })
  for (const f of fixed) feed.push({ at: f.at, agent: byId(f.agent)?.name ?? "A robot", img: byId(f.agent)?.img ?? "", kind: "fixed", text: f.title || (f.n ? `problem #${f.n}` : "a problem"), issue: f.n, pr: f.pr, urgent: false })
  for (const r of status.runs) {
    const at = r.end ?? r.start
    if (r.result && at) feed.push({ at, agent: byId(r.agent)?.name ?? "A robot", img: byId(r.agent)?.img ?? "", kind: "note", text: r.result, issue: null, pr: r.pr, urgent: false })
  }
  feed.sort((p, q) => Date.parse(q.at) - Date.parse(p.at))

  const rel = [...releases].sort((p, q) => Date.parse(q) - Date.parse(p))
  const relDays = new Set(rel.map(laDay))
  const timeline = Array.from({ length: 30 }, (_, i): TimelineDay => {
    const day = today - (29 - i) * DAY
    return { day, found: found.filter((x) => laDay(x.at) === day).length, fixed: fixed.filter((x) => laDay(x.at) === day).length, release: relDays.has(day) }
  })

  const running = agents.filter((a) => a.state === "running")
  const found30 = found.filter((x) => Date.parse(x.at) > since).length
  const fixed30 = fixed.filter((x) => Date.parse(x.at) > since).length
  const urgent = floors.filter((f) => f.health === "urgent").length
  const answer = running.length
    ? `${running.map((a) => a.name).join(" and ")} ${running.length > 1 ? "are" : "is"} working now.`
    : !status.runs.length
      ? "No agent has run yet, so there is nothing to count."
      : urgent
        ? `${urgent} part${urgent > 1 ? "s" : ""} of the dashboard ${urgent > 1 ? "have" : "has"} an urgent problem open.`
        : `All quiet: ${found30} found and ${fixed30} fixed in the last 30 days.`

  return {
    answer,
    found30,
    fixed30,
    waiting: status.waitingForYes,
    daysSinceRelease: rel.length ? Math.round((today - laDay(rel[0])) / DAY) : null,
    lastRelease: rel[0] ?? null,
    floors,
    agents,
    feed,
    timeline,
    updated: status.updated,
  }
}
