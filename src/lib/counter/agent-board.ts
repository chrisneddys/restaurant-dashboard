/**
 * The dev team board on Monitoring › Agents: every problem a robot found is a
 * ticket, every ticket sits in one column, and every fix is linked to its
 * ticket, its commits and its checks.
 *
 * Everything here is derived from GitHub, read-only, and is pure: the adapter
 * (`adapters/agents.ts`) fetches, this module decides. Nothing is invented:
 * a ticket is an issue labelled `auto-found` (a bug) or `design-idea` (an
 * idea), and a fix batch is a pull request labelled `auto-fix-batch` or on a
 * `claude/auto-fix-batch-<date>` branch.
 *
 * ## Which column
 *
 *  1. Closed in the last 14 days (and not closed as "not planned"): Shipped.
 *  2. Open with `needs-owner-yes` or `waiting-for-owner`: Blocked on you,
 *     even when part of it is already on a batch (the code half of it
 *     fixed, the live-data half needs a yes).
 *  3. Open `design-idea` that is on no batch: Blocked on you (an idea waits
 *     for the owner to say build it).
 *  4. Open and on a batch (`in-batch`, or named by an open batch's body):
 *     Ready to ship when that batch is open, not a draft, and every check
 *     passed; otherwise In progress.
 *  5. Any other open ticket: Backlog.
 *
 * ## Which robot
 *
 * The robots all write through one GitHub account, so the author says
 * nothing. A line "Found by the page checker" (or night checker, weekly
 * review) in the body wins; then the `frontend` or `design-idea` label means
 * the Page checker, which is the robot that files those; anything else is
 * the Night checker. A ticket on a batch is assigned to the Fixer.
 */

import { AGENTS, type AgentId } from "@/lib/counter/agent-team"

const DAY = 864e5
export const SHIPPED_DAYS = 14

/* ── GitHub shapes, only the fields read ── */

export interface GhLabel { name?: string }
export interface GhIssue {
  number: number
  title: string
  body?: string | null
  state: string
  state_reason?: string | null
  labels?: (GhLabel | string)[]
  created_at: string
  closed_at?: string | null
  pull_request?: unknown
}
export interface GhPull {
  number: number
  title: string
  body?: string | null
  state: string
  draft?: boolean
  merged_at?: string | null
  created_at: string
  head?: { ref?: string; sha?: string }
  labels?: (GhLabel | string)[]
}
export interface GhPullDetail {
  mergeable?: boolean | null
  mergeable_state?: string
  additions?: number
  deletions?: number
  changed_files?: number
  commits?: number
}
export interface GhCommit { sha: string; commit?: { message?: string; author?: { date?: string } | null } }
export interface GhCheckRun { name?: string; status?: string; conclusion?: string | null }
export interface GhTimelineEvent {
  event?: string
  created_at?: string
  submitted_at?: string
  label?: { name?: string }
  body?: string | null
  source?: { issue?: { number?: number; title?: string; pull_request?: unknown } }
  commit_id?: string | null
  sha?: string
  author?: { date?: string }
  message?: string
}

/* ── What the board shows ── */

export type BoardColumnId = "backlog" | "blocked" | "progress" | "ready" | "shipped"
export const BOARD_COLUMNS: { id: BoardColumnId; title: string; sub: string; empty: string }[] = [
  { id: "backlog", title: "Backlog", sub: "Found, nobody on it yet.", empty: "Nothing waiting. The robots found nothing new." },
  { id: "blocked", title: "Blocked on you", sub: "Touches live numbers or needs a decision.", empty: "Nothing needs your decision." },
  { id: "progress", title: "In progress", sub: "Being fixed right now.", empty: "Nobody is mid-fix." },
  { id: "ready", title: "Ready to ship", sub: "Fixed and checked. The fixer ships it on its next run.", empty: "No fix is ready to ship." },
  { id: "shipped", title: "Shipped", sub: `Closed in the last ${SHIPPED_DAYS} days.`, empty: `Nothing closed in the last ${SHIPPED_DAYS} days.` },
]

export type Severity = "high" | "medium" | "low" | "idea"
export interface Robot { id: AgentId; name: string; img: string }

export interface SubTask { done: boolean; text: string }
export interface Ticket {
  n: number
  title: string
  kind: "bug" | "idea"
  severity: Severity | null
  column: BoardColumnId
  reporter: Robot
  assignee: Robot | null
  /** Blocked on you, or on a fix batch that is held: the owner's word moves it. */
  waitingOnYou: boolean
  labels: string[]
  opened: string
  closed: string | null
  /** "What is wrong", as plain paragraphs (never HTML or markdown). */
  what: string[]
  subtasks: SubTask[]
  /** Other tickets on the board this one names or is named by. */
  related: number[]
  /** The batch PR this ticket is on, if any. */
  batch: number | null
  /** The batch fixes only part of it ("part of #n"). */
  partial: boolean
  /** Short shas of the batch commits that fix it. */
  commits: string[]
  /** What an Approve click would do, or null when nothing waits on a yes. */
  approval: Approval | null
  /** The owner already said yes from the board. */
  approved: boolean
  /** Mocks and artifacts the ticket links to. */
  mocks: MockLink[]
}

/**
 * The two things a ticket can wait on the owner for, and the GitHub change a
 * yes makes. The agents' own rules (issue #346) read these labels:
 *
 *  - `idea`: a `design-idea` the owner has not asked for. Yes adds
 *    `auto-found`, which is how "build idea #n" has always been recorded.
 *  - `write`: `needs-owner-yes`, a change to live data that deletes or
 *    overwrites. Yes adds `owner-approved` and takes `needs-owner-yes` off.
 */
export interface Approval { kind: "idea" | "write"; button: string; ask: string }
export const APPROVED_LABEL = "owner-approved"
export const HOLD_LABEL = "hold-ship"

export function approvalFor(t: { open: boolean; labels: string[] }): Approval | null {
  if (!t.open) return null
  if (t.labels.includes("needs-owner-yes")) {
    return { kind: "write", button: "Approve", ask: "This changes live data. Approving tells the fixer it may make the change this ticket describes." }
  }
  if (t.labels.includes("design-idea") && !t.labels.includes("auto-found")) {
    return { kind: "idea", button: "Approve, build it", ask: "Approving puts this idea in the fixer's queue to be built." }
  }
  return null
}

export interface MockLink { label: string; url: string }

/** Hosts whose links are shown as a mock to open: Claude artifacts only. */
const MOCK_URL = /https:\/\/claude\.ai\/(?:public\/)?artifacts?\/[A-Za-z0-9_-]+/g

/**
 * Links to mocks in a ticket's text, each once, in order. Only an https
 * claude.ai artifact address is ever returned, so the board never builds a
 * link out of anything else a ticket happens to say.
 */
export function mockLinks(text: string): MockLink[] {
  const out: MockLink[] = []
  for (const m of text.matchAll(MOCK_URL)) {
    const url = m[0]
    if (out.some((l) => l.url === url)) continue
    const named = text.slice(Math.max(0, m.index - 120), m.index).match(/\[([^\]\n]{2,60})\]\($/)
    out.push({ label: named ? plainLine(named[1]) : out.length ? `Mock ${out.length + 1}` : "Mock", url })
  }
  return out
}

/** One readable piece of a ticket's text. Never HTML: the page draws these as text. */
export interface BodyBlock { kind: "h" | "p" | "li" | "code"; text: string }
const BODY_MAX = 12000

/** A whole ticket body or comment as headings, paragraphs, list items and code, in order. */
export function bodyBlocks(body: string): BodyBlock[] {
  const out: BodyBlock[] = []
  const text = body.replace(/<!--[\s\S]*?-->/g, "").replace(/\r/g, "").slice(0, BODY_MAX)
  const parts = text.split(/```/)
  parts.forEach((part, i) => {
    if (i % 2 === 1) {
      const code = part.replace(/^[a-z0-9-]*\n/i, "").replace(/\n+$/, "")
      if (code.trim()) out.push({ kind: "code", text: code })
      return
    }
    for (const para of part.split(/\n\s*\n/)) {
      let run: string[] = []
      const flush = () => {
        const t = plainLine(run.join(" "))
        if (t && !/^-{3,}$/.test(t)) out.push({ kind: "p", text: t })
        run = []
      }
      for (const line of para.split("\n")) {
        // A rule, or the "Generated by" footer the agents sign with.
        if (/^\s*-{3,}\s*$/.test(line) || /^\s*_?generated by\b/i.test(line)) {
          flush()
          continue
        }
        // A table row reads as its cells in a line; the |---|---| row is dropped.
        if (/^\s*\|.*\|\s*$/.test(line)) {
          flush()
          const cells = line.trim().slice(1, -1).split("|").map((c) => plainLine(c)).filter(Boolean)
          if (cells.length && !cells.every((c) => /^:?-+:?$/.test(c))) out.push({ kind: "li", text: cells.join(", ") })
          continue
        }
        const h = line.match(/^#{1,6}\s+(.+)$/)
        const li = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.+)$/)
        if (h) {
          flush()
          out.push({ kind: "h", text: plainLine(h[1]) })
        } else if (li) {
          flush()
          const t = plainLine(li[2])
          if (t) out.push({ kind: "li", text: li[1] === undefined ? t : `${li[1] === " " ? "To do" : "Done"}: ${t}` })
        } else run.push(line)
      }
      flush()
    }
  })
  return out
}

export interface BatchCommit { sha: string; short: string; line: string; at: string | null; tickets: number[] }
export interface Checks { total: number; passed: number; pending: number; failed: number }
export interface Batch {
  n: number
  title: string
  open: boolean
  merged: boolean
  draft: boolean
  opened: string
  stats: string
  commits: BatchCommit[]
  checks: Checks
  checksWord: string
  checksTone: "good" | "warn" | "bad"
  mergeWord: string
  mergeTone: "good" | "warn" | "bad"
  /** Every ticket the batch names, fixed or in part. */
  tickets: number[]
  /** All checks passed, no conflicts known, not a draft. */
  readyToShip: boolean
  /** Labelled `hold-ship`: it will not ship until the owner releases it. */
  held: boolean
}

export interface BoardView {
  tickets: Ticket[]
  /** Open batches first, newest first. */
  batches: Batch[]
  waitingOnYou: number
}

/* ── Small readers ── */

export const labelNames = (labels: GhIssue["labels"]): string[] =>
  (labels ?? []).map((l) => (typeof l === "string" ? l : (l?.name ?? ""))).filter(Boolean)

const robotById = (id: AgentId): Robot => {
  const a = AGENTS.find((x) => x.id === id)!
  return { id: a.id, name: a.name, img: a.img }
}

export function robotFor(labels: string[], body: string): Robot {
  const said = /found by (?:the )?(night checker|checker|page checker|weekly review|fixer)/i.exec(body)?.[1]?.toLowerCase()
  if (said === "page checker") return robotById("page-checker")
  if (said === "weekly review") return robotById("weekly-review")
  if (said === "fixer") return robotById("fixer")
  if (said) return robotById("checker")
  if (labels.includes("frontend") || labels.includes("design-idea")) return robotById("page-checker")
  return robotById("checker")
}

export function severityOf(labels: string[]): Severity | null {
  for (const s of ["high", "medium", "low"] as const) if (labels.includes(`severity:${s}`)) return s
  return labels.includes("design-idea") ? "idea" : null
}

const LABEL_WORDS: Record<string, string | null> = {
  "auto-found": null,
  "design-idea": "Idea",
  "needs-owner-yes": "Needs your yes",
  "waiting-for-owner": "Waiting on you",
  "in-batch": "On a fix batch",
  frontend: "Pages",
  "auto-fix-batch": "Fix batch",
  "owner-approved": "You approved",
  "hold-ship": "Held, not shipping",
}

/** Labels in plain words; severity is shown on its own, so it is left out. */
export function plainLabels(labels: string[]): string[] {
  const out: string[] = []
  for (const l of labels) {
    if (l.startsWith("severity:")) continue
    const w = l in LABEL_WORDS ? LABEL_WORDS[l] : l.replace(/[-_:]+/g, " ").replace(/^./, (c) => c.toUpperCase())
    if (w && !out.includes(w)) out.push(w)
  }
  return out
}

/**
 * `#n` references in a text, in order, without repeats. A reference written
 * as "PR #n" or "pull #n" names a pull request, not a ticket, and is skipped.
 */
export function issueRefs(text: string, self?: number): number[] {
  const out: number[] = []
  for (const m of text.matchAll(/(?<![\w/&])(PR\s*|pull\s*)?#(\d{1,6})\b/gi)) {
    if (m[1]) continue
    const n = Number(m[2])
    if (n !== self && !out.includes(n)) out.push(n)
  }
  return out
}

/** What a batch body says it fixes, in full or in part. */
export function batchRefs(body: string): { fixes: number[]; parts: number[] } {
  const fixes: number[] = []
  const parts: number[] = []
  for (const m of body.matchAll(/\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+#(\d+)/gi)) if (!fixes.includes(+m[1])) fixes.push(+m[1])
  for (const m of body.matchAll(/\bpart of\s+#(\d+)/gi)) if (!parts.includes(+m[1]) && !fixes.includes(+m[1])) parts.push(+m[1])
  return { fixes, parts }
}

/** GitHub task-list lines (`- [ ] …`, `- [x] …`), as plain text. */
export function taskList(body: string): SubTask[] {
  const out: SubTask[] = []
  for (const m of body.matchAll(/^[ \t]*[-*+][ \t]+\[([ xX])\][ \t]+(.+)$/gm)) {
    const text = plainLine(m[2])
    if (text) out.push({ done: m[1] !== " ", text })
  }
  return out
}

/** One line of markdown, as the words a person would read. Never HTML. */
export function plainLine(s: string): string {
  return s
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "(link)")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|\W)[*_]([^*_\s][^*_]*?)[*_](?=\W|$)/g, "$1$2")
    .replace(/^#{1,6}\s+/, "")
    .replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e] ?? "")
    .replace(/\s+/g, " ")
    .trim()
}

const WHAT_MAX = 700

/**
 * The "What is wrong" part of an issue body (or "Idea", or the first words
 * when there is no heading), as at most four plain paragraphs and about 700
 * characters. A list item is its own paragraph.
 */
export function whatIsWrong(body: string): string[] {
  const clean = body.replace(/<!--[\s\S]*?-->/g, "").replace(/```[\s\S]*?```/g, "").replace(/\r/g, "")
  const blocks = clean.split(/^(?=#{1,6}\s)/m)
  const pick =
    blocks.find((b) => /^#{1,6}\s+what is wrong/i.test(b)) ??
    blocks.find((b) => /^#{1,6}\s+(idea|problem|summary)/i.test(b)) ??
    blocks.find((b) => !/^#{1,6}\s/.test(b) && b.trim()) ??
    blocks[0] ??
    ""
  const lines = pick
    .replace(/^#{1,6}\s+.*$/m, "")
    .split(/\n\s*\n|\n(?=\s*[-*+]\s)/)
    .map((p) => plainLine(p.replace(/^\s*[-*+]\s+(\[[ xX]\]\s+)?/, "")))
    .filter((p) => p && !/^-{3,}$/.test(p) && !/^generated by/i.test(p))
  const out: string[] = []
  let left = WHAT_MAX
  for (const p of lines.slice(0, 4)) {
    if (left <= 0) break
    out.push(p.length > left ? `${p.slice(0, left).replace(/\s+\S*$/, "")}…` : p)
    left -= p.length
  }
  return out
}

/* ── Checks and conflicts ── */

const PASSED = new Set(["success", "neutral", "skipped"])

export function checksOf(runs: GhCheckRun[]): Checks {
  // The e2e browser tests are report-only (CLAUDE.md, "CI and build speed"):
  // nobody waits for them to merge, so they must not hold a batch back here.
  const gate = runs.filter((r) => !/e2e/i.test(r.name ?? ""))
  const c: Checks = { total: gate.length, passed: 0, pending: 0, failed: 0 }
  for (const r of gate) {
    if (r.status !== "completed") c.pending++
    else if (PASSED.has(r.conclusion ?? "")) c.passed++
    else c.failed++
  }
  return c
}

export function checksWords(c: Checks): { word: string; tone: Batch["checksTone"] } {
  if (!c.total) return { word: "No checks yet", tone: "warn" }
  if (c.failed) return { word: `${c.failed} of ${c.total} checks failed`, tone: "bad" }
  if (c.pending) return { word: `${c.passed} of ${c.total} checks passed, ${c.pending} still running`, tone: "warn" }
  return { word: `${c.passed} of ${c.total} checks passed`, tone: "good" }
}

export function mergeWords(d: GhPullDetail | null): { word: string; tone: Batch["mergeTone"] } {
  if (!d || d.mergeable == null) return { word: "Conflicts not checked yet", tone: "warn" }
  if (d.mergeable === false || d.mergeable_state === "dirty") return { word: "Has conflicts", tone: "bad" }
  return { word: "No conflicts", tone: "good" }
}

/* ── Commits to tickets ── */

const STOP = new Set(
  "the and for with from that this into than then they them their there when what which while also only just more less over under after before about every each have has had not now new its it's are was were will can our your you one two three four five".split(" "),
)
const words = (s: string): Set<string> =>
  new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9 ]+/g, " ")
      .split(/\s+/)
      .filter((w) => w.length >= 4 && !STOP.has(w))
      .map((w) => w.replace(/(es|s)$/, "")),
  )

/**
 * Which tickets each commit fixes. A commit that names `#n` says so itself.
 * One that names none is matched to the batch ticket whose title (and the
 * batch body's line about it) shares the most words with its first line, and
 * only when it shares at least three and no other ticket ties it: a commit
 * that matches nothing clearly is left unlinked rather than guessed.
 */
export function commitTickets(message: string, candidates: { n: number; text: string }[]): number[] {
  const named = issueRefs(message).filter((n) => candidates.some((c) => c.n === n))
  if (named.length) return named
  const mine = words(message.split("\n")[0] ?? "")
  let best: number | null = null
  let bestScore = 0
  let tie = false
  for (const c of candidates) {
    const theirs = words(c.text)
    let score = 0
    for (const w of mine) if (theirs.has(w)) score++
    if (score > bestScore) {
      best = c.n
      bestScore = score
      tie = false
    } else if (score === bestScore && score > 0) tie = true
  }
  return best !== null && bestScore >= 3 && !tie ? [best] : []
}

/** The batch body's own line about ticket n (the "fixes" line that names it). */
function bodyLineFor(body: string, n: number): string {
  return body.split("\n").find((l) => new RegExp(`#${n}\\b`).test(l)) ?? ""
}

/* ── The board ── */

export const isBatchPull = (p: GhPull): boolean =>
  labelNames(p.labels).includes("auto-fix-batch") || /^claude\/auto-fix-batch-/.test(p.head?.ref ?? "")

export const isTicket = (i: GhIssue): boolean => {
  if (i.pull_request) return false
  const l = labelNames(i.labels)
  return l.includes("auto-found") || l.includes("design-idea")
}

export interface BatchDetail { detail: GhPullDetail | null; commits: GhCommit[]; checks: GhCheckRun[] }

export function columnFor(
  t: { open: boolean; labels: string[]; closedAt: string | null; stateReason?: string | null },
  batch: Pick<Batch, "open" | "readyToShip"> | null,
  now: Date,
): BoardColumnId | null {
  if (!t.open) {
    if (t.stateReason === "not_planned") return null
    if (!t.closedAt || now.getTime() - Date.parse(t.closedAt) > SHIPPED_DAYS * DAY) return null
    return "shipped"
  }
  if (t.labels.includes("needs-owner-yes") || t.labels.includes("waiting-for-owner")) return "blocked"
  const onBatch = t.labels.includes("in-batch") || !!batch?.open
  // An idea the owner said yes to carries `auto-found`: it is ordinary work now.
  if (t.labels.includes("design-idea") && !t.labels.includes("auto-found") && !onBatch) return "blocked"
  // Labelled in-batch but on no open batch: its batch merged and the ticket
  // stayed open (a part fix), so nobody is working on it. Back to the backlog.
  if (onBatch && !batch?.open) return "backlog"
  if (onBatch) return batch?.readyToShip ? "ready" : "progress"
  return "backlog"
}

export function buildBoard(input: {
  issues: GhIssue[]
  pulls: GhPull[]
  details: Map<number, BatchDetail>
  now: Date
}): BoardView {
  const { now } = input
  const issues = input.issues.filter(isTicket)
  const known = new Set(issues.map((i) => i.number))
  const pulls = input.pulls.filter(isBatchPull).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))

  // Batches, each with the tickets its body names.
  const batches: Batch[] = pulls.map((p) => {
    const body = p.body ?? ""
    const refs = batchRefs(body)
    const named = [...refs.fixes, ...refs.parts, ...issueRefs(body).filter((n) => known.has(n))]
    const tickets = named.filter((n, i) => named.indexOf(n) === i && known.has(n))
    const d = input.details.get(p.number) ?? null
    const checks = checksOf(d?.checks ?? [])
    const cw = checksWords(checks)
    const mw = mergeWords(d?.detail ?? null)
    const candidates = tickets.map((n) => ({ n, text: `${issues.find((i) => i.number === n)?.title ?? ""} ${bodyLineFor(body, n)}` }))
    const commits = (d?.commits ?? []).map((c): BatchCommit => {
      const msg = c.commit?.message ?? ""
      return { sha: c.sha, short: c.sha.slice(0, 7), line: plainLine(msg.split("\n")[0] ?? ""), at: c.commit?.author?.date ?? null, tickets: commitTickets(msg, candidates) }
    })
    const det = d?.detail
    const statBits = [
      det?.commits != null ? `${det.commits} commit${det.commits === 1 ? "" : "s"}` : commits.length ? `${commits.length} commit${commits.length === 1 ? "" : "s"}` : null,
      det?.changed_files != null ? `${det.changed_files} file${det.changed_files === 1 ? "" : "s"}` : null,
      det?.additions != null && det?.deletions != null ? `+${det.additions} −${det.deletions}` : null,
    ].filter(Boolean)
    const open = p.state === "open"
    return {
      n: p.number,
      title: p.title,
      open,
      merged: !!p.merged_at,
      draft: !!p.draft,
      opened: p.created_at,
      stats: statBits.join(", "),
      commits,
      checks,
      checksWord: cw.word,
      checksTone: cw.tone,
      mergeWord: mw.word,
      mergeTone: mw.tone,
      tickets,
      readyToShip: open && !p.draft && cw.tone === "good" && mw.tone !== "bad",
      held: open && labelNames(p.labels).includes(HOLD_LABEL),
    }
  })
  batches.sort((a, b) => Number(b.open) - Number(a.open) || Date.parse(b.opened) - Date.parse(a.opened))

  const batchOf = (n: number): Batch | null => batches.find((b) => b.open && b.tickets.includes(n)) ?? batches.find((b) => b.tickets.includes(n)) ?? null

  // Who names whom, both ways, among tickets on the board.
  const refsOf = new Map(issues.map((i) => [i.number, issueRefs(`${i.title}\n${i.body ?? ""}`, i.number).filter((n) => known.has(n))]))

  const tickets: Ticket[] = []
  for (const i of issues) {
    const labels = labelNames(i.labels)
    const body = i.body ?? ""
    const batch = batchOf(i.number)
    const column = columnFor({ open: i.state === "open", labels, closedAt: i.closed_at ?? null, stateReason: i.state_reason }, batch, now)
    if (!column) continue
    const pr = pulls.find((p) => p.number === batch?.n)
    const partial = !!pr && batchRefs(pr.body ?? "").parts.includes(i.number)
    const related = [...(refsOf.get(i.number) ?? [])]
    for (const [m, refs] of refsOf) if (m !== i.number && refs.includes(i.number) && !related.includes(m)) related.push(m)
    const onBatch = !!batch && (column === "ready" || column === "progress" || labels.includes("in-batch") || column === "shipped")
    tickets.push({
      n: i.number,
      title: plainLine(i.title),
      kind: labels.includes("design-idea") && !labels.includes("auto-found") ? "idea" : "bug",
      severity: severityOf(labels),
      column,
      reporter: robotFor(labels, body),
      assignee: onBatch ? robotById("fixer") : null,
      // A ready batch ships by itself (owner 2026-12-16); only a held one waits.
      waitingOnYou: column === "blocked" || (column === "ready" && !!batch?.held),
      labels: plainLabels(labels),
      opened: i.created_at,
      closed: i.closed_at ?? null,
      what: whatIsWrong(body),
      subtasks: taskList(body),
      related,
      batch: onBatch ? batch!.n : null,
      partial,
      commits: onBatch ? batch!.commits.filter((c) => c.tickets.includes(i.number)).map((c) => c.short) : [],
      approval: approvalFor({ open: i.state === "open", labels }),
      approved: labels.includes(APPROVED_LABEL),
      mocks: mockLinks(body),
    })
  }
  // Highest severity first, then newest: the order a team triages in.
  const rank: Record<string, number> = { high: 0, medium: 1, low: 2, idea: 3 }
  tickets.sort((a, b) =>
    a.column === "shipped" && b.column === "shipped"
      ? Date.parse(b.closed ?? b.opened) - Date.parse(a.closed ?? a.opened)
      : (rank[a.severity ?? "low"] ?? 4) - (rank[b.severity ?? "low"] ?? 4) || Date.parse(b.opened) - Date.parse(a.opened),
  )
  // A batch that names no open or shipped ticket and is closed is old news.
  const shown = batches.filter((b) => b.open || b.tickets.some((n) => tickets.some((t) => t.n === n)))
  return { tickets, batches: shown, waitingOnYou: tickets.filter((t) => t.waitingOnYou).length }
}

/* ── A ticket's activity, from its GitHub timeline ── */

export interface ActivityLine { at: string; who: string; text: string }

const LABEL_ACTIVITY: Record<string, { who: AgentId | null; text: string }> = {
  "auto-found": { who: null, text: "Marked as a problem the robots found." },
  "needs-owner-yes": { who: null, text: "Marked as waiting for your yes." },
  "waiting-for-owner": { who: null, text: "Marked as waiting on you." },
  "in-batch": { who: "fixer", text: "Put the fix on a fix batch." },
  "design-idea": { who: null, text: "Marked as an idea." },
  "owner-approved": { who: null, text: "You approved it from the board." },
}

/**
 * The ticket's timeline in plain words. Robot comments start with the
 * robot's name ("Fixer (2026-12-12): …"), which is how a comment is
 * credited; the rest is credited to nobody rather than guessed.
 */
export function activityFromTimeline(events: GhTimelineEvent[], t: { opened: string; reporter: Robot }): ActivityLine[] {
  const out: ActivityLine[] = [{ at: t.opened, who: t.reporter.name, text: "Opened the ticket." }]
  let severitySaid = false
  for (const e of events) {
    const at = e.created_at ?? e.submitted_at ?? e.author?.date ?? null
    if (!at) continue
    switch (e.event) {
      case "labeled": {
        const name = e.label?.name ?? ""
        if (name.startsWith("severity:")) {
          if (!severitySaid) out.push({ at, who: "", text: `Severity set to ${name.slice(9)}.` })
          severitySaid = true
          break
        }
        const known = LABEL_ACTIVITY[name]
        if (name === "auto-found") break
        out.push({ at, who: known?.who ? robotById(known.who).name : "", text: known?.text ?? `Labelled “${plainLabels([name])[0] ?? name}”.` })
        break
      }
      case "commented": {
        const body = plainLine(e.body ?? "")
        const by = AGENTS.find((a) => body.toLowerCase().startsWith(a.name.toLowerCase()) || (a.id === "checker" && /^checker\b/i.test(body)))
        const text = body.replace(/^[\w ]+\(\d{4}-\d{2}-\d{2}\):\s*/, "")
        out.push({ at, who: by?.name ?? "", text: `Commented: ${text.length > 160 ? `${text.slice(0, 160).replace(/\s+\S*$/, "")}…` : text}` })
        break
      }
      case "cross-referenced": {
        const s = e.source?.issue
        if (s?.number) out.push({ at, who: "", text: `${s.pull_request ? "Named in pull request" : "Named in ticket"} #${s.number}${s.title ? `, “${plainLine(s.title)}”` : ""}.` })
        break
      }
      case "referenced":
        if (e.commit_id) out.push({ at, who: "", text: `Named in commit ${e.commit_id.slice(0, 7)}.` })
        break
      case "closed":
        out.push({ at, who: "", text: "Closed." })
        break
      case "reopened":
        out.push({ at, who: "", text: "Opened again." })
        break
      case "renamed":
        out.push({ at, who: "", text: "Title changed." })
        break
    }
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

/** One comment on a ticket, whole, as readable pieces. */
export interface TicketComment { at: string; who: string; blocks: BodyBlock[]; mocks: MockLink[] }

/** Every comment in a ticket's timeline, oldest first, credited the way the activity is. */
export function commentsFromTimeline(events: GhTimelineEvent[]): TicketComment[] {
  const out: TicketComment[] = []
  for (const e of events) {
    if (e.event !== "commented" || !e.created_at) continue
    const body = e.body ?? ""
    const first = plainLine(body.split("\n")[0] ?? "")
    const by = AGENTS.find((a) => first.toLowerCase().startsWith(a.name.toLowerCase()) || (a.id === "checker" && /^checker\b/i.test(first)))
    const blocks = bodyBlocks(body).filter((b) => !/^generated by/i.test(b.text))
    if (blocks.length) out.push({ at: e.created_at, who: by?.name ?? (/^approved by the owner/i.test(first) ? "You" : ""), blocks, mocks: mockLinks(body) })
  }
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}

/** The first words of the comment the board leaves when the owner approves. The agents' rules quote it. */
export const APPROVAL_COMMENT = "Approved by the owner from the dashboard"

/** What the board already knows about a ticket, for when the timeline can't be read. */
export function activityFromBoard(t: Ticket, batch: Batch | null): ActivityLine[] {
  const out: ActivityLine[] = [{ at: t.opened, who: t.reporter.name, text: "Opened the ticket." }]
  if (batch) {
    for (const c of batch.commits) if (c.at && t.commits.includes(c.short)) out.push({ at: c.at, who: "Fixer", text: `Commit ${c.short}: ${c.line}` })
    out.push({ at: batch.opened, who: "Fixer", text: `On fix batch #${batch.n}. ${batch.checksWord}.` })
  }
  if (t.closed) out.push({ at: t.closed, who: "", text: "Closed." })
  return out.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
}
