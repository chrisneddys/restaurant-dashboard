// Files the live dashboard's errors as GitHub issues for the agent team.
// Run by .github/workflows/live-errors.yml; safe to run twice.
//
// No usage meter here, for the reason in report-workflow-failure.ts: it runs
// as `npx --yes tsx` in a job that never installs packages, so it may import
// only Node built-ins and repo files that do the same.
// tests/scripts/reporter-no-packages.test.ts holds this.
import { execFileSync } from "node:child_process"
import { LIVE_ERROR_LABEL, planIssues, type IssueStep, type LiveErrorIssue } from "../src/lib/monitoring/live-error-issues"
import type { LiveError } from "../src/lib/monitoring/live-errors"

function env(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required`)
  return value
}

const repo = env("GITHUB_REPOSITORY")
const dryRun = process.argv.includes("--dry-run")

function gh(method: string, path: string, body?: unknown): unknown {
  const out = execFileSync(
    "gh",
    ["api", "-X", method, `repos/${repo}/${path}`, ...(body === undefined ? [] : ["--input", "-"])],
    { encoding: "utf-8", input: body === undefined ? undefined : JSON.stringify(body), maxBuffer: 64 * 1024 * 1024 },
  )
  return out.trim() ? JSON.parse(out) : null
}

async function liveErrors(): Promise<LiveError[] | null> {
  const res = await fetch(`${env("APP_URL").replace(/\/$/, "")}/api/cron/monitoring/live-errors`, {
    headers: { Authorization: `Bearer ${env("CRON_SECRET")}` },
    signal: AbortSignal.timeout(75_000),
  })
  // Workflows run from main at once; the route is there only after the next ship.
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`The dashboard answered ${res.status} when asked for its errors`)
  return ((await res.json()) as { errors: LiveError[] }).errors
}

function filedIssues(): LiveErrorIssue[] {
  const out: LiveErrorIssue[] = []
  for (let page = 1; page <= 10; page++) {
    const batch = gh("GET", `issues?labels=${LIVE_ERROR_LABEL}&state=all&per_page=100&page=${page}`) as Array<{
      number: number
      state: "open" | "closed"
      state_reason: string | null
      closed_at: string | null
      body: string | null
      labels: Array<{ name: string }>
      pull_request?: unknown
    }>
    for (const i of batch) {
      if (i.pull_request) continue
      out.push({
        number: i.number,
        state: i.state,
        stateReason: i.state_reason,
        closedAt: i.closed_at,
        body: i.body ?? "",
        labels: i.labels.map((l) => l.name),
      })
    }
    if (batch.length < 100) break
  }
  return out
}

/** When recent production builds started. Vercel records each one as a GitHub deployment. */
function productionBuilds(): string[] {
  const list = gh("GET", "deployments?per_page=100") as Array<{ environment: string; created_at: string }>
  return list.filter((d) => /^Production/.test(d.environment)).map((d) => d.created_at)
}

function carryOut(step: IssueStep): void {
  if (step.do === "create") {
    // GitHub makes a label it has not seen when an issue is opened with it.
    gh("POST", "issues", { title: step.title, body: step.body, labels: step.labels })
    return
  }
  if (step.do === "refresh") {
    gh("PATCH", `issues/${step.number}`, { body: step.body })
    return
  }
  for (const label of step.dropLabels) gh("DELETE", `issues/${step.number}/labels/${encodeURIComponent(label)}`)
  gh("PATCH", `issues/${step.number}`, { state: "open", body: step.body })
  gh("POST", `issues/${step.number}/comments`, { body: step.comment })
}

async function main() {
  const errors = await liveErrors()
  if (errors === null) {
    console.log("The live dashboard does not have this check yet; it starts after the next ship.")
    return
  }
  const steps = planIssues(errors, filedIssues(), productionBuilds())
  console.log(`${errors.length} live error(s), ${steps.length} change(s) to make`)

  for (const step of steps) {
    const name = step.do === "create" ? step.title : `#${step.number}`
    console.log(`${dryRun ? "would " : ""}${step.do}: ${name}`)
    if (dryRun) continue
    try {
      carryOut(step)
    } catch (err) {
      // One issue GitHub refuses must not keep the others from being filed.
      console.error(`${step.do} ${name} failed:`, err instanceof Error ? err.message : err)
      process.exitCode = 1
    }
  }
}

main().catch((err) => {
  console.error("Could not file live errors:", err instanceof Error ? err.message : err)
  process.exit(1)
})
