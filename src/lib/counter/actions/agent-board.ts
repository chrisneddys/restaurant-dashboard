"use server"

import { getSession } from "@/lib/auth-scope"
import { github } from "@/lib/counter/agents-github"
import { activityFromTimeline, type ActivityLine, type GhTimelineEvent, type Robot } from "@/lib/counter/agent-board"

/**
 * A ticket's activity on the dev team board, read when the owner opens the
 * ticket: one GitHub call (the issue's timeline, cached a minute), read-only.
 *
 * Developer-only, like the page it serves (`admin/layout.tsx`): a direct role
 * comparison, because `hasOwnerAccess` also lets owners through.
 */
export async function loadTicketActivity(
  n: number,
  ticket: { opened: string; reporter: Robot },
): Promise<{ ok: true; lines: ActivityLine[] } | { ok: false; error: string }> {
  const session = await getSession()
  if (session?.user?.role !== "DEVELOPER") return { ok: false, error: "Only a developer can read this." }
  if (!Number.isInteger(n) || n <= 0 || n > 1e6) return { ok: false, error: "No such ticket." }
  try {
    const events = (await github(`/issues/${n}/timeline?per_page=100`)) as GhTimelineEvent[]
    return { ok: true, lines: activityFromTimeline(Array.isArray(events) ? events : [], ticket) }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "GitHub did not answer." }
  }
}
