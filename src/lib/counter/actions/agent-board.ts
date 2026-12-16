"use server"

import { updateTag } from "next/cache"
import { getSession } from "@/lib/auth-scope"
import { AGENTS_GITHUB_TAG, github, githubFresh, githubWrite } from "@/lib/counter/agents-github"
import {
  APPROVAL_COMMENT,
  APPROVED_LABEL,
  HOLD_LABEL,
  activityFromTimeline,
  approvalFor,
  bodyBlocks,
  commentsFromTimeline,
  isBatchPull,
  isTicket,
  labelNames,
  mockLinks,
  type ActivityLine,
  type BodyBlock,
  type GhIssue,
  type GhPull,
  type GhTimelineEvent,
  type MockLink,
  type Robot,
  type TicketComment,
} from "@/lib/counter/agent-board"

/**
 * Developer-only, like the page these serve (`admin/layout.tsx`): a direct
 * role comparison, because `hasOwnerAccess` also lets owners through. A page
 * gate is a layout and does not cover a server action, so each one checks.
 */
async function developer(): Promise<boolean> {
  const session = await getSession()
  return session?.user?.role === "DEVELOPER"
}

const validNumber = (n: number) => Number.isInteger(n) && n > 0 && n <= 1e6
const said = (err: unknown) => (err instanceof Error ? err.message : "GitHub did not answer.")

export interface TicketLive {
  lines: ActivityLine[]
  /** The whole ticket as it reads on GitHub right now. */
  body: BodyBlock[]
  comments: TicketComment[]
  mocks: MockLink[]
}

/**
 * A ticket opened on the dev team board: the whole ticket, its comments and
 * its history, read when the owner opens it. Two GitHub reads (the ticket and
 * its timeline, which carries the comments), cached a minute, read-only.
 */
export async function loadTicketActivity(
  n: number,
  ticket: { opened: string; reporter: Robot },
): Promise<({ ok: true } & TicketLive) | { ok: false; error: string }> {
  if (!(await developer())) return { ok: false, error: "Only a developer can read this." }
  if (!validNumber(n)) return { ok: false, error: "No such ticket." }
  try {
    const [issue, events] = (await Promise.all([github(`/issues/${n}`), github(`/issues/${n}/timeline?per_page=100`)])) as [GhIssue, GhTimelineEvent[]]
    const timeline = Array.isArray(events) ? events : []
    const comments = commentsFromTimeline(timeline)
    const body = issue.body ?? ""
    const mocks = mockLinks([body, ...timeline.filter((e) => e.event === "commented").map((e) => e.body ?? "")].join("\n"))
    return { ok: true, lines: activityFromTimeline(timeline, ticket), body: bodyBlocks(body), comments, mocks }
  } catch (err) {
    return { ok: false, error: said(err) }
  }
}

const NOTE_MAX = 500

const stamp = () =>
  new Date().toLocaleString("en-US", { timeZone: "America/Los_Angeles", dateStyle: "medium", timeStyle: "short" })

/**
 * The owner clicked Approve on a ticket.
 *
 * The ticket is read again first, uncached, and the approval is worked out
 * from its labels as they are now, never from what the page sent: a ticket
 * that stopped waiting (closed, already approved, relabelled) is refused.
 *
 *  - An idea: `auto-found` goes on, which is how the agents' rules have
 *    always recorded "build idea #n".
 *  - A live-data change: `owner-approved` goes on and `needs-owner-yes` comes
 *    off, in that order, so a failure in between leaves it still waiting.
 *
 * Either way a comment says who approved, from where and when, so the yes is
 * on the ticket in words and not only as a label.
 */
export async function approveTicket(n: number, note?: string): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!(await developer())) return { ok: false, error: "Only the owner can approve." }
  if (!validNumber(n)) return { ok: false, error: "No such ticket." }
  try {
    const issue = (await githubFresh(`/issues/${n}`)) as GhIssue
    if (!isTicket(issue)) return { ok: false, error: "That is not a ticket on this board." }
    const approval = approvalFor({ open: issue.state === "open", labels: labelNames(issue.labels) })
    if (!approval) return { ok: false, error: "This ticket is not waiting for a yes any more." }
    // The owner's own words for the fixer (a case weight, a date), quoted so
    // they read as theirs. Plain text, one paragraph, capped.
    const words = typeof note === "string" ? note.replace(/\s+/g, " ").trim().slice(0, NOTE_MAX) : ""
    const quoted = words ? `\n\nThe owner's note: "${words.replace(/"/g, "'")}"` : ""
    if (approval.kind === "idea") {
      await githubWrite("POST", `/issues/${n}/labels`, { labels: ["auto-found"] })
      await githubWrite("POST", `/issues/${n}/comments`, { body: `${APPROVAL_COMMENT}'s dev team board, ${stamp()} PT. Build this idea.${quoted}` })
    } else {
      await githubWrite("POST", `/issues/${n}/labels`, { labels: [APPROVED_LABEL] })
      await githubWrite("POST", `/issues/${n}/comments`, {
        body: `${APPROVAL_COMMENT}'s dev team board, ${stamp()} PT. This is the owner's yes for the change this ticket describes, and nothing wider.${quoted}`,
      })
      await githubWrite("DELETE", `/issues/${n}/labels/needs-owner-yes`)
    }
    updateTag(AGENTS_GITHUB_TAG)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: said(err) }
  }
}

/** The owner released a fix batch that was held from shipping (`hold-ship`). */
export async function releaseBatch(n: number): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!(await developer())) return { ok: false, error: "Only the owner can approve." }
  if (!validNumber(n)) return { ok: false, error: "No such fix batch." }
  try {
    const pull = (await githubFresh(`/pulls/${n}`)) as GhPull
    if (!isBatchPull(pull) || pull.state !== "open") return { ok: false, error: "That is not an open fix batch." }
    if (!labelNames(pull.labels).includes(HOLD_LABEL)) return { ok: false, error: "This fix batch is not held any more." }
    await githubWrite("POST", `/issues/${n}/comments`, { body: `${APPROVAL_COMMENT}'s dev team board, ${stamp()} PT. This fix batch may ship.` })
    await githubWrite("DELETE", `/issues/${n}/labels/${HOLD_LABEL}`)
    updateTag(AGENTS_GITHUB_TAG)
    return { ok: true }
  } catch (err) {
    return { ok: false, error: said(err) }
  }
}
