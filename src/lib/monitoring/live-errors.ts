/**
 * Turns recorded failures into short, publishable descriptions, one per
 * distinct fault. `scripts/file-live-errors.ts` files each as a GitHub issue
 * the agent team picks up.
 *
 * Two facts shape everything here:
 *
 *  1. The repository is PUBLIC. An error message can hold a crew name, a
 *     vendor, an invoice total or a store's checks link, in any spelling. So
 *     no message is ever cleaned up and published: `publicText` says which
 *     known phrase it contains, or that it is withheld. The original stays in
 *     the database, and the issue names the row so an agent can read it there.
 *  2. An issue is read by an agent that can merge code, and strangers can make
 *     the site log an error of their choosing (a broken request, a made-up
 *     browser report). Fixed phrases leave them no words to choose, and keep
 *     them from making one fault look like hundreds.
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

/** Stands in for every message no phrase below recognises. */
export const WITHHELD = "(its message is not one known to be safe to publish; read the full record)"

const NAME = "[A-Za-z_$][\\w$]{0,39}"
const DOTTED = `${NAME}(?:\\.${NAME}){0,4}`

/**
 * What an error may say in public: these phrases, each with at most a name
 * from our own code or schema in it. A pattern that captures must capture only
 * such a name. `null` text means "the match itself".
 *
 * Anchored patterns are ones a message made of someone's input could contain.
 * Order matters: the first match speaks.
 */
const PHRASES: ReadonlyArray<readonly [RegExp, string | null]> = [
  // Parsers quote the text they choked on, so they go first and say nothing of it.
  [/is not valid JSON|in JSON at position|end of JSON input|^Unexpected (?:token|non-whitespace|number|string)/i, "Something that should have been JSON was not"],
  // The browser and React.
  [new RegExp(`^(?:TypeError: )?Cannot (?:read|set) propert(?:y|ies) of (?:null|undefined)(?: \\((?:reading|setting) '${NAME}'\\))?$`), null],
  [new RegExp(`^(?:[A-Z][A-Za-z]{1,19}Error: )?${DOTTED} is not (?:a function|defined|an object|iterable|a constructor)$`), null],
  [new RegExp(`^\\{imported module [\\w./\\[\\]()-]{1,120}\\}\\.${NAME} is not a function$`), null],
  [new RegExp(`^Attempted to call ${NAME}\\(\\) from the server but ${NAME} is on the client`), null],
  [new RegExp(`^Can't find variable: ${NAME}$`), null],
  [/^Minified React error #\d{1,4}/, null],
  [/^Hydration failed|did not match\. Server/, "The page the server sent did not match the one the browser drew"],
  [/^Loading (?:CSS )?chunk \w{1,20} failed/i, "A piece of the page's code would not load"],
  [/^Maximum call stack size exceeded|^Too much recursion/i, "Maximum call stack size exceeded"],
  [/Maximum update depth exceeded/, "Maximum update depth exceeded"],
  [/^(?:[\w' ]{1,40}: )?(?:Load failed|Failed to fetch|NetworkError\b.*|network error)$/i, "The connection dropped while loading"],
  [/stream errored/i, "The connection dropped while the page was being sent"],
  // The database: tables, columns and codes are ours; values never match.
  [/Unique constraint failed/, "A record like that already exists (unique constraint)"],
  [/duplicate key value/, "A record like that already exists (unique constraint)"],
  [/Foreign key constraint/i, "A record it points at does not exist (foreign key)"],
  [/The (?:table|column) `[\w.]{1,80}` does not exist/, null],
  [/(?:relation|column) "[\w.]{1,80}" (?:of relation "\w{1,80}" )?does not exist/, null],
  [/Argument `\w{1,40}` is missing/, null],
  [/Unknown (?:argument|field) `\w{1,40}`/, null],
  [/current transaction is aborted/, "current transaction is aborted"],
  [/Transaction (?:already closed|API error)/, "The database transaction timed out or was already closed"],
  [/canceling statement due to (?:statement timeout|lock timeout)/, null],
  [/deadlock detected/, null],
  [/No record was found|required but not found|No \w+ found/, "A record it needed was not found"],
  // Services.
  [/has been deprecated|model_not_found|model .{1,60} does not exist/, "The AI model it asked for is no longer available"],
  [/Refresh Token has expired/i, "The sign-in to an outside service has expired"],
  [/invalid_api_key|Incorrect API key/i, "An outside service refused our key"],
  [/rate.?limit|too many requests/i, "An outside service said we are asking too often"],
  [/insufficient_quota|exceeded your current quota/i, "An outside service says we are over our allowance"],
  [/\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|EPIPE|EAI_AGAIN|ETIMEDOUT|ENOENT|ENOSPC)\b/, null],
  [/fetch failed/i, "A request to an outside service did not go through"],
  [/timed? ?out|timeout/i, "It ran out of time"],
  [/\baborted\b/i, "It was cut off partway"],
  [/It started and never reported finishing/, null],
]

const HTTP = /(?:\b(?:status|answered|returned|HTTP|code|error|failed)[ :=(]{1,3})([45]\d\d)\b/i

/** What `raw` may say in public, or `WITHHELD`. Built from known phrases, never by editing `raw`. */
export function publicText(raw: string): string {
  const text = raw.slice(0, 8000).trim()
  const call = /Invalid `prisma\.((?:\w{1,40}\.)?\$?\w{1,40})\(\)` invocation/.exec(text)?.[1]
  const http = HTTP.exec(text)?.[1]
  let said: string | null = null
  for (const [pattern, words] of PHRASES) {
    const m = pattern.exec(text)
    if (!m) continue
    said = words ?? m[0].replace(/[`"]/g, "'")
    break
  }
  const parts = [call && `Database call ${call} failed`, said, http && `status ${http}`].filter(Boolean)
  return parts.length ? parts.join(": ") : WITHHELD
}

const LOG_WORDS = new Set(
  (
    "a an and as at background bump by cached call could count create crew date delete deleted did does email error event " +
    "extract failed failing fetch figure finish for from generation get give giving hold image in ingredient invoice is it " +
    "job labor lookup matching message narration no not of on or order pdf persist photo photos previous prior query read " +
    "record refresh refused report request response retry run save saved schedule secret send set some stamp start storage " +
    "store sync task the to token turn unreadable up update upload user value version week with write"
  ).split(" "),
)

/**
 * The fixed words a log line starts with. A template's values come right after
 * them (`Failed to save invoice ${number}`), so this stops at the first word
 * it does not know. That also keeps one fault to one name.
 */
export function publicTag(tag: string): string {
  const scope = /^\[([a-z][\w./-]{0,29}(?: [a-z]{1,12}(?=[ \]])){0,2})/.exec(tag)?.[1]
  const rest = (scope ? tag.slice(tag.indexOf("]") + 1) : tag).trim().split(/\s+/)
  const words: string[] = []
  for (const [i, w] of rest.entries()) {
    const bare = w.replace(/[:;,.]$/, "")
    // `updateProfile error:` leads with the name of the function that failed.
    const ours = LOG_WORDS.has(bare.toLowerCase()) || (i === 0 && !scope && /^[a-z]{2,}[A-Z][A-Za-z]{1,40}$/.test(bare))
    if (!ours) break
    words.push(bare)
    if (bare !== w) break
  }
  return [scope && `[${scope}]`, words.join(" ")].filter(Boolean).join(" ") || "a log line"
}

/**
 * Folders whose child is not an id but words a person typed or a secret (a
 * store's checks code, a vendor, a menu item, an invite). Ids are caught by
 * their shape. `tests/lib/monitoring/live-errors.test.ts` walks `src/app` and
 * fails when a new route of this kind is missing here.
 */
export const WORDY_PARENTS = new Set(["checks", "signup", "vendors", "catalog", "player", "media", "phone", "history"])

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

/**
 * The same phrases with the names taken out: a stranger may pick which fault
 * to claim, not a single word of how it reads.
 */
function unverifiedMessage(message: string): string {
  const said = publicText(message)
  if (said === WITHHELD) return said
  return said
    .replace(/'[^']*'/g, "'…'")
    .replace(/^.*? is not (a function|defined|an object|iterable|a constructor)$/, "… is not $1")
    .replace(/^(Can't find variable): .*/, "$1: …")
    .replace(/^Database call .*/, WITHHELD)
    .replace(/^Attempted to call .*/, WITHHELD)
    .replace(/^Minified React error.*/, "A React error")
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

/**
 * A phone losing signal, a closed tab, or a tab older than the last update:
 * only a pattern is news. Browser reports and page renders only. The same
 * words from a job or a save are a real failure.
 */
const PASSING =
  /Load failed|Failed to fetch|NetworkError|network error|stream errored|connection (?:closed|reset)|\baborted\b|ResizeObserver loop|Loading (?:CSS )?chunk|Unexpected token '<'|Failed to find Server Action/i

/** The database not answering fails every section of every page at once. That is one fault, not forty. */
const DB_DOWN =
  /Can't reach database server|Server has closed the connection|Connection terminated|too many (?:clients|connections)|Timed out fetching a new connection|(?:ECONNREFUSED|ETIMEDOUT|ECONNRESET).*:5432|exceeded the (?:compute time|data transfer) quota/i

const isPassing = (r: FailureRow) => (r.source === "client" || r.source === "render") && PASSING.test(r.message)

const isDbDown = (r: FailureRow) => r.trusted && r.source !== "client" && DB_DOWN.test(r.message)

function needed(r: FailureRow): number {
  // One slow wake-up from sleep clears itself.
  if (isDbDown(r)) return 3
  if (isPassing(r)) return 5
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
      // One bad query takes down several sections, so the error alone names the
      // fault; when it says nothing, the section has to.
      return { what: "Part of a page could not load", where: message === WITHHELD ? sectionOf(r) : "section", message }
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
      const tag = publicTag(meta(r, "tag"))
      return { what: `The app caught a problem and carried on (${tag})`, where: tag, message: publicText(meta(r, "detail") || r.message) }
    }
    case "proxy":
      return { what: "The check every page passes through first failed", where: "proxy", message }
    default:
      return { what: `An error in ${/^[\w.-]{1,30}$/.test(r.source) ? r.source : "the app"}`, where, message }
  }
}

function sectionOf(r: FailureRow): string {
  return /^\w{1,40}$/.test(meta(r, "section")) ? meta(r, "section") : "unnamed"
}

function sectionsOf(rows: readonly FailureRow[]): string {
  const names = [...new Set(rows.map(sectionOf))].sort()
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
      const passing = isPassing(g.first)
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
