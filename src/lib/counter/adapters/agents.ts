import type { FigureProps } from "@/components/counter"
import { classify, guardSection, type StreamedSections } from "@/lib/counter/adapters/types"
import { mapReady, type SectionData } from "@/lib/counter/section-data"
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
 * `accountId` is taken for the adapter contract and not used for a query: the
 * agent team works on the codebase, which belongs to no single account, and
 * the page sits behind the DEVELOPER gate in `admin/layout.tsx`.
 */

const REPO = /^[\w.-]+\/[\w.-]+$/.test(process.env.GITHUB_REPOSITORY ?? "")
  ? process.env.GITHUB_REPOSITORY!
  : "chrisneddys/restaurant-dashboard"
/** The "Agent status board" issue the agents write their note into. */
const STATUS_ISSUE = 348
export const AGENTS_REPO_URL = "https://github.com/chrisneddys/restaurant-dashboard"
const FRESH_SECONDS = 60

async function github(path: string): Promise<unknown> {
  const token = process.env.GITHUB_TOKEN
  const res = await fetch(`https://api.github.com/repos/${REPO}${path}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    next: { revalidate: FRESH_SECONDS },
    signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? "GitHub is limiting reads right now" : `GitHub answered ${res.status}`)
  return res.json()
}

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

export interface AgentsSections {
  head: SectionData<AgentsHead>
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

export function getAgentsSectionPromises({ accountId: _accountId }: { accountId: string }): StreamedSections<AgentsSections> {
  const dataP = classify(() => loadAgents(new Date()), { retryAction: "retryAgents" })
  const s = <T,>(f: (d: Data) => T) => guardSection(dataP.then((sd) => mapReady(sd, f)), "retryAgents")
  return {
    head: s(headOf),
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
