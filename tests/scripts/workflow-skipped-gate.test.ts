import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

// GitHub skips a job when any job upstream of it was skipped, however far
// up, unless the job's own `if:` calls a status function (`!cancelled()`,
// `always()`, ...). The `gate` job added to the cron workflows on 2026-11-28
// is skipped on every dispatched run, which is how the ticker starts them.
// The job right behind the gate was given `!cancelled()`; the two jobs behind
// *that* one in otter-sync.yml were not, so the per-store sales sync and the
// proposals job were skipped on every dispatched run and the dashboard had no
// daily sales for two days.
const DIR = path.resolve(__dirname, "../../.github/workflows")
const STATUS_FUNCTION = /(?:cancelled|always|success|failure)\(\)/

type Job = { name: string; needs: string[]; condition: string }

function jobsOf(source: string): Job[] {
  const start = source.search(/^jobs:\s*$/m)
  if (start < 0) return []
  const jobs: Job[] = []
  // A job key is the only thing indented by exactly two spaces under `jobs:`.
  const blocks = source.slice(start).split(/^(?= {2}[A-Za-z0-9_-]+:\s*$)/m).slice(1)
  for (const block of blocks) {
    const name = block.match(/^ {2}([A-Za-z0-9_-]+):/)![1]
    const needsLine = block.match(/^ {4}needs:\s*(.+)$/m)?.[1] ?? ""
    const needs = needsLine.replace(/[[\]\s]/g, "").split(",").filter(Boolean)
    const condition = block.match(/^ {4}if:\s*(.+)$/m)?.[1] ?? ""
    jobs.push({ name, needs, condition })
  }
  return jobs
}

/** Jobs that sit anywhere behind `gate` and would be skipped along with it. */
function skippedWithGate(jobs: Job[]): string[] {
  const byName = new Map(jobs.map((job) => [job.name, job]))
  const behindGate = (job: Job, seen = new Set<string>()): boolean =>
    job.needs.some((need) => {
      if (need === "gate") return true
      if (seen.has(need)) return false
      seen.add(need)
      const upstream = byName.get(need)
      return upstream ? behindGate(upstream, seen) : false
    })
  return jobs
    .filter((job) => job.name !== "gate" && behindGate(job) && !STATUS_FUNCTION.test(job.condition))
    .map((job) => job.name)
}

const gated = readdirSync(DIR)
  .filter((file) => file.endsWith(".yml"))
  .map((file) => ({ file, jobs: jobsOf(readFileSync(path.join(DIR, file), "utf-8")) }))
  .filter(({ jobs }) => jobs.some((job) => job.name === "gate"))

describe("cron workflows with a schedule gate", () => {
  it("finds the gated workflows", () => {
    expect(gated.length).toBeGreaterThan(10)
  })

  it.each(gated)("$file: no job is skipped just because the gate was", ({ jobs }) => {
    expect(skippedWithGate(jobs)).toEqual([])
  })
})
