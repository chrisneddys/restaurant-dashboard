export type IncidentIssue = {
  number: number
  title: string
  labels?: Array<string | { name?: string | null }>
}

type IncidentIssueBodyInput = {
  workflowName: string
  runUrl: string
  startedAt: string
  exitCode: string | number
  commitSha: string
  logText: string
  maxLogLines?: number
}

const DEFAULT_LOG_TAIL_LINES = 180

export function tailLogLines(logText: string, maxLines = DEFAULT_LOG_TAIL_LINES): string {
  const normalized = logText.replace(/\r\n/g, "\n").replace(/\n$/, "")
  if (!normalized) return ""
  const lines = normalized.split("\n")
  return lines.slice(-Math.max(maxLines, 0)).join("\n")
}

/** Dollar amounts out of a log: the issue it goes into is read outside the company. */
export function withoutAmounts(text: string): string {
  return text.replace(/\$\s?\d[\d,]*(?:\.\d+)?/g, "$(amount)")
}

export function findExistingIncidentIssue(
  issues: IncidentIssue[],
  title: string,
  label: string,
): number | null {
  const match = issues.find((issue) => {
    if (issue.title !== title) return false
    return (issue.labels ?? []).some((candidate) => {
      if (typeof candidate === "string") return candidate === label
      return candidate.name === label
    })
  })
  return match?.number ?? null
}

export function buildIncidentIssueBody(input: IncidentIssueBodyInput): string {
  const logTail = withoutAmounts(tailLogLines(input.logText, input.maxLogLines ?? DEFAULT_LOG_TAIL_LINES))

  return [
    `## ${input.workflowName} failed`,
    "",
    `- Run: ${input.runUrl}`,
    `- Started: ${input.startedAt}`,
    `- Exit code: ${input.exitCode}`,
    `- Commit: ${input.commitSha}`,
    "",
    "### Log tail",
    "```",
    logTail || "(no log output captured)",
    "```",
  ].join("\n")
}
