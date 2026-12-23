/**
 * Turns recorded failures into short, publishable descriptions, one per
 * distinct fault. `scripts/file-live-errors.ts` files each as a GitHub issue
 * the agent team picks up.
 *
 * Two facts shape everything here:
 *
 *  1. The repository is PUBLIC. An error message can hold a crew name, a
 *     vendor, an invoice total or a store's checks link. `publicText` works
 *     from an allow-list: words, numbers and quoted values it does not know
 *     are replaced. The untouched text stays in the database, and the issue
 *     names the row so an agent can read it there.
 *  2. An issue is read by an agent that can merge code, and the browser error
 *     endpoint takes reports from signed-out phones. So a signed-out report
 *     contributes no free text at all: only a page from a fixed list and a
 *     message when it is one of the shapes browsers themselves produce.
 *
 * Pure, and imports only Node built-ins.
 */
import { createHash } from "node:crypto"

export type FailureOrigin = "ErrorEvent" | "JobRun" | "ChatTurn"

/** One stored failure, whichever table it came from. */
export interface FailureRow {
  origin: FailureOrigin
  id: string
  at: Date
  /** `ErrorEvent.source`, or "job" / "job-stuck" / "job-partial" / "chat" / "chat-lookup". */
  source: string
  route?: string | null
  message: string
  stack?: string | null
  /** False only for a browser report from someone not signed in. */
  trusted: boolean
  metadata?: Record<string, unknown> | null
}

export type Severity = "high" | "medium" | "low"

export interface LiveError {
  /** Stable id of the fault: the same fault always gives the same key. */
  key: string
  /** Plain words: "The /m/count page would not open". */
  what: string
  message: string
  severity: Severity
  frontend: boolean
  trusted: boolean
  count: number
  firstSeen: string
  lastSeen: string
  /** Where to read the full record, newest first. */
  refs: string[]
  frames: string[]
}

/** How far back each run looks. Longer than any gap between runs. */
export const LIVE_ERROR_WINDOW_MS = 48 * 3600_000

/* ── making text safe to publish ──────────────────────────────────────── */

const KNOWN_WORDS = new Set(
  (
    "A Access Account An Argument Array Bad Body Boolean Browser Bucket Can Cannot Check Chunk Client Column Connection " +
    "Could Cron Data Database Date Element Email Empty Error Expected Expired Failed Failure Fetch Field File Forbidden " +
    "Foreign Function Gateway Graph Hydration Image Internal Invalid Invoice It Job Key Limit Load Loading Maximum Method " +
    "Minified Missing Model Module Mutation Network Neon No Node Not Null Number Object Only Operation Page Permission " +
    "Prisma Promise Property Query Rate React Record Redis Refresh Rejected Rendered Request Response Resend Route Row " +
    "Schema Script Section Server Service Session Something Store String Suspense Symbol Sync Syntax System Table Task " +
    "Text That The There This Timed Timeout Token Too Transaction Type Unable Unauthorized Undefined Unexpected Unhandled " +
    "Unique Unknown Unsupported Upload Value Vercel When While Worker Write Wrong You Harri Otter Next Get Create Update " +
    "Delete Save Saving Read Raw Code Message Runtime Component Components Minute Seconds"
  ).split(" "),
)
const KNOWN_CAPS = new Set(
  ("API CSV DELETE ECONNREFUSED ECONNRESET EAI ENOENT ENOTFOUND EPIPE ETIMEDOUT GET HTTP HTTPS HTML JSON JWT NOT NULL OCR " +
    "PATCH PDF POST PUT SQL TLS SSL URL UTC UUID XML").split(" "),
)
const IDENTIFIER = /^[A-Za-z_$][\w$]*(?:[.[\]()]+[\w$]*)*$/
const GONE = "…"

/** Postgres naming a table or column of ours: names from the schema, never values. */
const MISSING_IN_DB = /^(?:relation|column|table|function|type) "?[\w.]{1,60}"?(?: of relation "\w{1,60}")? does not exist$/

function keepQuoted(inner: string): boolean {
  // A Postgres or Prisma error code.
  if (/^(?:P\d{4}|[0-9A-Z]{5})$/.test(inner) && /\d/.test(inner) && /[A-Z]/.test(inner)) return true
  if (inner.length > 60 || !IDENTIFIER.test(inner) || /\d{3,}/.test(inner)) return false
  // "Maria" is an identifier too. A lone capitalised word has to be a known one.
  return !/^[A-Z][a-z]+$/.test(inner) || KNOWN_WORDS.has(inner)
}

/** The line that says what went wrong. Prisma's first line only names the call; its last says why. */
function tellingLine(raw: string): string {
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  if (lines.length === 0) return ""
  const at = lines.findIndex((l) => l.includes("Invalid `prisma."))
  return at >= 0 && at < lines.length - 1 ? `${lines[at]} ${lines[lines.length - 1]}` : lines[0]!
}

/** `raw`, with everything that could name a person, a vendor, an amount or a secret taken out. */
export function publicText(raw: string, max = 200): string {
  const text = tellingLine(raw.slice(0, 8000))
    .replace(/\u001b\[[0-9;]*m|[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e]/g, "")
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[url]")
    .replace(/[^\s@<>"'(]+@[^\s@<>"')]+/g, "[email]")
    .replace(/`([^`]*)`/g, (whole, inner: string) => (MISSING_IN_DB.test(inner) ? inner.replace(/"/g, "'") : whole))
    .replace(/"[^"]*"|“[^”]*”/g, `"${GONE}"`)
    .replace(/(^|[\s([{=:,])(['`])([^'`]*)\2/g, (_, before: string, _q, inner: string) =>
      `${before}'${keepQuoted(inner) ? inner : GONE}'`)
    // An unclosed quote: everything after it was going to be the value.
    .replace(/(^|\s)["“][^"”…]*$/, `$1"${GONE}"`)
    .replace(/\b(?=[\w+/=-]*\d)[\w+/=-]{12,}|\b[\w+/=-]{40,}/g, "[id]")
    .replace(/\$\s?\d[\d,.]*/g, "$#")
    .replace(/(React error #\d+)|(?<![\w#])\+?\d[\d,.:/-]*(?!\w)/g, (m, react?: string) =>
      react ?? (/^[45]\d\d$/.test(m) ? m : "#"))
    .replace(/(?<![\w.$])[A-Z][a-z]+(?![\w$])/g, (w) => (KNOWN_WORDS.has(w) ? w : GONE))
    .replace(/(?<![\w.$])[A-Z]{3,}(?![\w$])/g, (w) => (KNOWN_CAPS.has(w) ? w : GONE))
    .replace(/[<>`@|]/g, "")
    .replace(/…(?:\s+…)+/g, GONE)
    .replace(/\s+/g, " ")
    .trim()
  return text.length > max ? `${text.slice(0, max - 1)}${GONE}` : text || "(no message)"
}

/**
 * Folders whose child is not an id but words a person typed or a secret (a
 * store's checks code, a vendor, a menu item, an invite). Ids are caught by
 * their shape. `tests/lib/monitoring/live-errors.test.ts` walks `src/app` and
 * fails when a new route of this kind is missing here.
 */
export const WORDY_PARENTS = new Set(["checks", "signup", "vendors", "catalog", "player", "media", "phone"])

/** A page address with every changing part removed. */
export function publicRoute(path: string): string {
  const parts = path.split(/[?#]/)[0]!.split("/").filter((p) => p && !/^\(.*\)$/.test(p))
  if (parts.at(-1) === "page" || parts.at(-1) === "route") parts.pop()
  const out = parts.map((p, i) => {
    if (/^\[[\w.]+\]$/.test(p)) return p
    if (WORDY_PARENTS.has(parts[i - 1] ?? "") && p !== "phone") return "[id]"
    return /^[a-z][a-z-]{0,29}$/.test(p) ? p : "[id]"
  })
  return `/${out.join("/")}`
}

/** What a signed-out phone may say about where it was. Anything else is not repeated. */
function unverifiedRoute(path: string): string {
  if (/^\/checks\//.test(path)) return "/checks/[code]"
  if (/^\/signup(\/|$)/.test(path)) return "/signup"
  if (path === "/login" || path === "/m/login") return path
  return "a page not recognised"
}

const NAME = "[\\w$.]{1,40}"
/** Messages browsers write themselves. Nothing here can carry a sentence. */
const BROWSER_SHAPES = [
  new RegExp(`^(?:[A-Za-z]{1,20}Error: )?Cannot (?:read|set) propert(?:y|ies) of (?:null|undefined)(?: \\((?:reading|setting) '${NAME}'\\))?$`),
  new RegExp(`^(?:[A-Za-z]{1,20}Error: )?${NAME} is not (?:a function|defined|an object|iterable|a constructor)$`),
  new RegExp(`^Can't find variable: ${NAME}$`),
  /^(?:Load failed|Failed to fetch|NetworkError when attempting to fetch resource\.?|network error)$/i,
  /^Minified React error #\d{1,4}/,
  /^Loading (?:CSS )?chunk \w{1,20} failed/i,
  /^Maximum call stack size exceeded\.?$/,
]

function unverifiedMessage(message: string): string {
  // The route boundary puts the page's own title in front: "This page: Load failed".
  const bare = message.replace(/^[\w' ]{1,40}: (?=Load failed$|Failed to fetch$)/, "").trim()
  for (const shape of BROWSER_SHAPES) {
    const m = shape.exec(bare)
    if (m) return m[0]
  }
  return "(the phone was not signed in, so its message is not repeated here)"
}

/** Function and file names only, from our own code. */
export function publicFrames(stack: string | null | undefined, max = 5): string[] {
  if (!stack) return []
  const out: string[] = []
  for (const line of stack.split("\n")) {
    if (out.length >= max) break
    if (/node_modules|node:|chrome-extension|\[native code\]/.test(line)) continue
    const m = /^\s*(?:at\s+)?(?:(?:async\s+)?([\w$.<>]{1,60})\s*[@(]\s*)?\S*?([\w.~-]{1,60}\.(?:m?js|tsx?))(?:\?[^:)\s]*)?:(\d{1,7})(?::(\d{1,7}))?\)?\s*$/.exec(line)
    if (m) out.push(`${m[1] ? `${m[1].replace(/[<>]/g, "")} ` : ""}${m[2]}:${m[3]}${m[4] ? `:${m[4]}` : ""}`)
  }
  return out
}

/* ── what is worth an issue ───────────────────────────────────────────── */

/** Failures that already have their own alert, or that the owner said to leave. */
function alreadyHandled(r: FailureRow): boolean {
  // Late and failing jobs open `cron-failure` incidents from their workflow.
  if (r.source.startsWith("cron.")) return true
  // Wrong crew PINs go to Needs you; nothing is broken.
  if (/wrong crew PINs/.test(r.message)) return true
  // The price-alert mailbox has no send permission. Skipped by the owner 2026-11-17.
  return /Graph sendMail failed \(403\)|Price-alert email NOT sent/.test(r.message)
}

/** A phone losing signal, a closed tab, or a tab older than the last update. Only a pattern is news. */
const PASSING =
  /Load failed|Failed to fetch|NetworkError|network error|stream errored|connection (?:closed|reset)|\baborted\b|ResizeObserver loop|Loading (?:CSS )?chunk|Unexpected token '<'|Failed to find Server Action/i

/** The database not answering fails every section of every page at once. That is one fault, not forty. */
const DB_DOWN =
  /Can't reach database server|Server has closed the connection|Connection terminated|too many (?:clients|connections)|Timed out fetching a new connection|(?:ECONNREFUSED|ETIMEDOUT|ECONNRESET).*:5432|exceeded the (?:compute time|data transfer) quota/i

const isDbDown = (r: FailureRow) => r.trusted && r.source !== "client" && DB_DOWN.test(r.message)

function needed(r: FailureRow): number {
  // One slow wake-up from sleep clears itself.
  if (isDbDown(r)) return 3
  if (PASSING.test(r.message)) return 5
  // The chat retries a refused lookup by itself; three is a lookup it cannot get right.
  if (r.source === "chat-lookup") return 3
  if (r.source === "job-partial") return 2
  return 1
}

const SEVERITY: Record<string, Severity> = {
  render: "high",
  api: "high",
  "server-action": "high",
  uncaught: "high",
  proxy: "high",
  job: "high",
  "job-stuck": "high",
  chat: "high",
  section: "medium",
  client: "medium",
  log: "medium",
  "job-partial": "medium",
}

function meta(r: FailureRow, key: string): string {
  const v = r.metadata?.[key]
  return typeof v === "string" ? v : ""
}

interface Described {
  what: string
  /** The part of the key that says where. */
  where: string
  message: string
}

function describe(r: FailureRow): Described {
  if (!r.trusted) {
    const where = unverifiedRoute(r.route ?? "")
    return { what: `An error on a phone at ${where}`, where, message: unverifiedMessage(r.message) }
  }
  if (isDbDown(r)) {
    return { what: "The dashboard could not reach its database", where: "database", message: "The database did not answer" }
  }
  const message = publicText(r.message)
  const route = publicRoute(meta(r, "routePath") || r.route || "")
  // The desk and phone copies of one page share their code, so they are one fault.
  const where = route.replace(/^\/(?:m|dashboard)(?=\/|$)/, "") || "/"
  const name = /^[\w.-]{1,60}$/.test(meta(r, "name")) ? meta(r, "name") : "unknown"
  switch (r.source) {
    case "render":
      return { what: `The ${route} page would not open`, where, message }
    case "client":
      return meta(r, "kind") === "route" || meta(r, "kind") === "global"
        ? { what: `The ${route} page broke in the browser`, where, message }
        : { what: `An error in the browser on ${route}`, where, message }
    case "section": {
      // Keyed by the error alone: one bad query usually takes down several sections.
      return { what: "Part of a page could not load", where: "section", message }
    }
    case "api":
      return { what: `A request to ${route} failed`, where: route, message }
    case "server-action":
      return { what: `Saving or loading on ${route} failed`, where, message }
    case "job":
      return { what: `The job ${name} failed`, where: name, message }
    case "job-partial":
      return { what: `The job ${name} finished only part of its work`, where: name, message }
    case "job-stuck":
      return { what: `The job ${name} was cut off before it finished`, where: name, message }
    case "chat":
      return { what: "Ask could not finish an answer", where: "ask", message }
    case "chat-lookup":
      return { what: `Ask's ${name} lookup keeps failing`, where: name, message }
    case "log": {
      const tag = publicText(meta(r, "tag") || "log", 80).replace(/[\s:]+$/, "")
      const detail = meta(r, "detail")
      return {
        what: `The app caught a problem and carried on (${tag})`,
        where: tag,
        message: detail ? publicText(detail) : message,
      }
    }
    default:
      return { what: `An error in ${/^[\w.-]{1,30}$/.test(r.source) ? r.source : "the app"}`, where, message }
  }
}

function sectionsOf(rows: readonly FailureRow[]): string {
  const names = [...new Set(rows.map((r) => publicText(meta(r, "section") || "unknown", 40)))].sort()
  return names.length > 3 ? `${names.slice(0, 3).join(", ")} and ${names.length - 3} more` : names.join(", ")
}

const isDefined = <T>(x: T | null | undefined): x is T => x != null

/**
 * One entry per distinct fault, worst and newest first, leaving out what has
 * not happened often enough to act on.
 */
export function groupLiveErrors(rows: readonly FailureRow[]): LiveError[] {
  // One fault can leave several records. The browser repeats a server failure
  // with only its reference number; a caught error is logged and also stored
  // on the job or chat turn it stopped. Keep the record that says most.
  const serverDigests = new Set(
    rows.filter((r) => r.source !== "client" && r.source !== "log").map((r) => meta(r, "digest")).filter(Boolean),
  )
  const told = new Set(
    rows.filter((r) => r.source !== "log" && r.source !== "client").map((r) => r.message.slice(0, 4000).trim()),
  )
  const kept = rows.filter((r) => {
    if (alreadyHandled(r)) return false
    if (r.source === "client" && serverDigests.has(meta(r, "digest"))) return false
    return !(r.source === "log" && told.has(meta(r, "detail").trim()))
  })

  const groups = new Map<string, { first: FailureRow; d: Described; rows: FailureRow[] }>()
  for (const r of kept) {
    const d = describe(r)
    const key = createHash("sha256")
      .update([!r.trusted ? "unverified" : isDbDown(r) ? "database" : r.source, d.where, d.message].join("|").toLowerCase())
      .digest("hex")
      .slice(0, 12)
    const g = groups.get(key)
    if (g) g.rows.push(r)
    else groups.set(key, { first: r, d, rows: [r] })
  }

  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 }
  return [...groups.entries()]
    .filter(([, g]) => g.rows.length >= needed(g.first))
    .map(([key, g]): LiveError => {
      const newest = [...g.rows].sort((a, b) => b.at.getTime() - a.at.getTime())
      const passing = PASSING.test(g.first.message)
      return {
        key,
        what: g.first.source === "section" && !isDbDown(g.first) ? `${g.d.what} (${sectionsOf(g.rows)})` : g.d.what,
        message: g.d.message,
        severity: isDbDown(g.first) ? "high" : !g.first.trusted || passing ? "low" : (SEVERITY[g.first.source] ?? "medium"),
        frontend: g.first.source === "client",
        trusted: g.first.trusted,
        count: g.rows.length,
        firstSeen: newest.at(-1)!.at.toISOString(),
        lastSeen: newest[0]!.at.toISOString(),
        refs: newest.slice(0, 3).map((r) => `${r.origin} ${r.id}`),
        frames: g.first.trusted ? publicFrames(newest.map((r) => r.stack).find(isDefined)) : [],
      }
    })
    .sort((a, b) => rank[a.severity] - rank[b.severity] || b.lastSeen.localeCompare(a.lastSeen))
}
