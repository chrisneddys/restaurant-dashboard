import type { FigureProps } from "@/components/counter"
import { classify, guardSection, type StreamedSections } from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
import { AGENTS_REPO_URL, github } from "@/lib/counter/agents-github"
import {
  BOARD_COLUMNS,
  buildBoard,
  isBatchPull,
  SHIPPED_DAYS,
  type Batch,
  type BatchDetail,
  type BoardColumnId,
  type GhCheckRun,
  type GhCommit,
  type GhIssue,
  type GhPull,
  type GhPullDetail,
  type Ticket,
} from "@/lib/counter/agent-board"
import {
  agentTeamView,
  statusFromIssueBody,
  whenPacific,
  type AgentCard,
  type AgentTeamView,
  type FeedLine,
  type FloorView,
  type TimelineDay,
} from "@/lib/counter/agent-team"

/**
 * Monitoring › Agents — the agent team at work.
 *
 * Reads GitHub only, never the database: the agents' status note lives in the
 * body of issue #348 ("Agent status board"), and releases are the release
 * branch's own pushes. Both are fetched once per minute at most (the fetch
 * cache), so every viewer in that minute shares one pair of GitHub calls.
 *
 * The board (`loadBoard`, rules in `agent-board.ts`) is its own load, so a
 * broken status note never hides the tickets and the other way round. Per
 * view, in parallel: open issues, issues closed in the last 14 days, and
 * recent pull requests; then, for each OPEN fix batch only, its details
 * (conflicts, size), its commits and its head commit's checks. Typically six
 * calls, all inside the same one-minute cache.
 *
 * `accountId` is taken for the adapter contract and not used for a query: the
 * agent team works on the codebase, which belongs to no single account, and
 * the page sits behind the DEVELOPER gate in `admin/layout.tsx`.
 */

/** The "Agent status board" issue the agents write their note into. */
const STATUS_ISSUE = 348

async function loadAgents(now: Date): Promise<AgentTeamView & { readAt: string }> {
  const [issue, activity] = await Promise.all([
    github(`/issues/${STATUS_ISSUE}`) as Promise<{ body?: string | null }>,
    // The release branch's pushes are the real release times. If this read
    // fails, the note's own `releases` list stands in for it.
    (github(`/activity?ref=refs/heads/release&activity_type=push&per_page=100`) as Promise<{ timestamp?: string }[]>).catch(() => null),
  ])
  const status = statusFromIssueBody(issue.body ?? "")
  const pushes = Array.isArray(activity) ? activity.map((a) => a.timestamp).filter((t): t is string => typeof t === "string") : null
  return { ...agentTeamView(status, pushes ?? status.releases, now), readAt: now.toISOString() }
}

type Data = Awaited<ReturnType<typeof loadAgents>>

export interface AgentsHead {
  answer: string
  fresh: string
  cells: FigureProps[]
}
export interface AgentsBuilding { floors: FloorView[]; agents: { id: string; name: string; img: string; checking: string[] }[] }
export interface AgentsTeam { agents: AgentCard[] }
export interface AgentsFeed { lines: FeedLine[]; repo: string; empty: string }
export interface AgentsTimeline { days: TimelineDay[]; meta: string }

export interface AgentsBoard {
  tickets: Ticket[]
  batches: Batch[]
  columns: { id: BoardColumnId; title: string; sub: string; empty: string }[]
  waitingOnYou: number
  repo: string
  fresh: string
}

export interface AgentsSections {
  head: SectionData<AgentsHead>
  board: SectionData<AgentsBoard>
  building: SectionData<AgentsBuilding>
  team: SectionData<AgentsTeam>
  feed: SectionData<AgentsFeed>
  timeline: SectionData<AgentsTimeline>
}

const n = (v: number) => v.toLocaleString("en-US")

function headOf(d: Data): AgentsHead {
  return {
    answer: d.answer,
    fresh: d.updated ? `Agents last wrote ${whenPacific(d.updated)} · checked every minute` : "The agents have not written yet · checked every minute",
    cells: [
      { label: "Found, 30 days", value: n(d.found30), caption: "problems the agents wrote down" },
      { label: "Fixed, 30 days", value: n(d.fixed30), caption: "in fix batches" },
      { label: "Waiting for your yes", value: n(d.waiting), caption: d.waiting ? "see the fixer's email" : "nothing waiting" },
      {
        label: "Since last release",
        value: d.daysSinceRelease === null ? "—" : `${n(d.daysSinceRelease)} ${d.daysSinceRelease === 1 ? "day" : "days"}`,
        caption: d.lastRelease ? whenPacific(d.lastRelease) : "no release found",
      },
    ],
  }
}

const DAY = 864e5

async function loadBoard(now: Date): Promise<AgentsBoard> {
  const since = new Date(now.getTime() - SHIPPED_DAYS * DAY).toISOString()
  const [open, closed, pulls] = (await Promise.all([
    github(`/issues?state=open&per_page=100`),
    github(`/issues?state=closed&since=${encodeURIComponent(since)}&per_page=100`),
    github(`/pulls?state=all&sort=created&direction=desc&per_page=30`),
  ])) as [GhIssue[], GhIssue[], GhPull[]]
  const openBatches = pulls.filter((p) => p.state === "open" && isBatchPull(p))
  const details = new Map<number, BatchDetail>()
  await Promise.all(
    openBatches.map(async (p) => {
      const sha = p.head?.sha
      const [detail, commits, checks] = await Promise.all([
        (github(`/pulls/${p.number}`) as Promise<GhPullDetail>).catch(() => null),
        (github(`/pulls/${p.number}/commits?per_page=100`) as Promise<GhCommit[]>).catch(() => []),
        sha && /^[0-9a-f]{7,40}$/i.test(sha)
          ? (github(`/commits/${sha}/check-runs?per_page=100`) as Promise<{ check_runs?: GhCheckRun[] }>).then((r) => r.check_runs ?? []).catch(() => [])
          : Promise.resolve([]),
      ])
      details.set(p.number, { detail, commits, checks })
    }),
  )
  const v = buildBoard({ issues: [...open, ...closed], pulls, details, now })
  return {
    ...v,
    columns: BOARD_COLUMNS,
    repo: AGENTS_REPO_URL,
    fresh: `Read from GitHub ${whenPacific(now)} · checked every minute`,
  }
}

export function getAgentsSectionPromises({ accountId: _accountId }: { accountId: string }): StreamedSections<AgentsSections> {
  const now = new Date()
  const dataP = classify(() => loadAgents(now), { retryAction: "retryAgents" })
  const s = <T,>(f: (d: Data) => T) => guardSection(dataP.then((sd) => mapReady(sd, f)), "retryAgents")
  return {
    head: s(headOf),
    board: guardSection(classify(() => loadBoard(now), { retryAction: "retryAgents" }), "retryAgents"),
    building: s((d) => ({ floors: d.floors, agents: d.agents.map((a) => ({ id: a.id, name: a.name, img: a.img, checking: a.checking })) })),
    team: s((d) => ({ agents: d.agents })),
    feed: s((d) => ({
      lines: d.feed.slice(0, 40),
      repo: AGENTS_REPO_URL,
      empty: "Quiet so far: no agent has run yet. Lines appear here as they work.",
    })),
    timeline: s((d) => ({ days: d.timeline, meta: "found above the line, fixed below, a mark for each release" })),
  }
}
